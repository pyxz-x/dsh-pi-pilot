/**
 * 服务进程监管：启动/等待/重启/关闭工作室后端。
 *
 * 刻意与 Electron 解耦，放纯 Node 模块里 —— 这样这段"最容易出错的逻辑"
 * 可以在没有图形界面的环境里被真实验证（见 scripts/test-supervisor.mjs）。
 */
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/**
 * 解析后端入口的真实磁盘路径。
 *
 * 打包后代码在 app.asar 里，但子进程读不了 asar（它不是 Electron 主进程）。
 * 所以 build.asarUnpack 里把 server/ 与 web/ 解包出来，这里把路径映射到
 * app.asar.unpacked —— 不改文件名、不改接口。
 */
function resolveServerEntry() {
	const entry = path.join(__dirname, "..", "server", "index.mjs");
	const marker = `app.asar${path.sep}`;
	return entry.includes(marker) ? entry.replace(marker, `app.asar.unpacked${path.sep}`) : entry;
}

const SERVER_ENTRY = resolveServerEntry();

/**
 * 拉起后端子进程的命令。
 *
 * 坑：在 Electron 里 process.execPath 是 Electron 二进制本身，不是 Node。
 * 直接用它跑 server/index.mjs，Electron 会把这个脚本当成应用入口去建窗口，
 * 无图形环境直接崩（实测表现为子进程 SIGSEGV，整个应用不可用）。
 * 修法：带 ELECTRON_RUN_AS_NODE=1，让同一个二进制以纯 Node 模式运行脚本。
 */
function spawnCommand() {
	const inElectron = Boolean(process.versions.electron);
	return { command: process.execPath, env: inElectron ? { ELECTRON_RUN_AS_NODE: "1" } : {} };
}

export class ServerSupervisor {
	/**
	 * @param {object} o
	 * @param {number} [o.port] 期望端口（被占用时后端会自动 +1 并在 ready 消息里告知真实端口）
	 * @param {(msg:object)=>void} [o.onLog]
	 * @param {(port:number)=>void} [o.onReady]
	 */
	constructor({ port = 7801, onLog, onReady } = {}) {
		this.port = port;
		this.onLog = onLog ?? (() => {});
		this.onReady = onReady ?? (() => {});
		this.child = null;
		this.url = null;
		this.exitInfo = null;
		this._readyResolvers = [];
	}

	get running() {
		return Boolean(this.child && this.child.exitCode === null && !this.child.killed);
	}

	/** 启动并等待 ready；返回 { port, url } */
	start({ timeoutMs = 60000 } = {}) {
		if (this.running) return Promise.resolve({ port: this.port, url: this.url });

		return new Promise((resolve, reject) => {
			const { command, env: extraEnv } = spawnCommand();
			const child = spawn(command, [SERVER_ENTRY], {
				env: { ...process.env, ...extraEnv, DSH_STUDIO_PORT: String(this.port), DSH_STUDIO_SUPERVISED: "1" },
				stdio: ["ignore", "pipe", "pipe", "ipc"],
			});
			this.child = child;
			this.exitInfo = null;

			let settled = false;
			const timer = setTimeout(() => {
				if (settled) return;
				settled = true;
				reject(new Error(`后端在 ${timeoutMs}ms 内没有就绪（最后输出：${this._tail ?? "(无)"}）`));
			}, timeoutMs);

			const finish = (fn, arg) => {
				if (settled) return;
				settled = true;
				clearTimeout(timer);
				fn(arg);
			};

			child.stdout.on("data", (d) => this._log(String(d)));
			child.stderr.on("data", (d) => this._log(String(d)));

			// 后端起好会通过 IPC 发 ready（server/index.mjs 里按 process.send 发送）
			child.on("message", (msg) => {
				if (msg?.type === "ready") {
					this.port = msg.port;
					this.url = msg.url;
					this.onReady(msg.port);
					finish(resolve, { port: msg.port, url: msg.url });
				}
			});

			child.on("error", (err) => finish(reject, err));
			child.on("exit", (code, signal) => {
				this.exitInfo = { code, signal };
				this._log(`\n[supervisor] 后端退出 code=${code} signal=${signal}\n`);
				if (!settled) finish(reject, new Error(`后端启动即退出（code=${code}）：${this._tail ?? ""}`));
			});
		});
	}

	_log(text) {
		this._tail = `${this._tail ?? ""}${text}`.slice(-1200);
		this.onLog(text);
	}

	/** 优雅停止：先 SIGTERM，给它时间收尾，再强杀 */
	async stop({ timeoutMs = 5000 } = {}) {
		const child = this.child;
		if (!child) return;
		if (child.exitCode !== null || child.killed) {
			this.child = null;
			return;
		}
		const exited = new Promise((resolve) => child.once("exit", resolve));
		child.kill("SIGTERM");
		const timer = setTimeout(() => {
			try {
				child.kill("SIGKILL");
			} catch {}
		}, timeoutMs);
		await exited;
		clearTimeout(timer);
		this.child = null;
	}
}

export { SERVER_ENTRY };
