/**
 * 无图形界面下验证「服务进程监管」这段逻辑（桌面壳最容易出错的地方）。
 * 验证点：就绪握手、端口报告、优雅停止、不留孤儿进程、端口占用时自动让位。
 */
import { ServerSupervisor, SERVER_ENTRY } from "../desktop/server-supervisor.mjs";
import fs from "node:fs";
import net from "node:net";

let pass = 0;
let fail = 0;
const check = (label, ok, extra = "") => {
	console.log(`${ok ? "✓" : "✗"} ${label}${extra ? ` — ${extra}` : ""}`);
	ok ? pass++ : fail++;
};

console.log("服务入口存在:", SERVER_ENTRY, fs.existsSync(SERVER_ENTRY));
check("server/index.mjs 存在", fs.existsSync(SERVER_ENTRY));

// 1) 正常启动 → ready 握手 → HTTP 可用
const sup = new ServerSupervisor({ port: 7900, onLog: () => {} });
const t0 = Date.now();
const { port, url } = await sup.start({ timeoutMs: 45000 });
check("启动并收到 ready 握手", Boolean(url), `${url}（${Date.now() - t0}ms）`);
check("端口与握手一致", url.includes(String(port)), `port=${port}`);

const res = await fetch(`${url}/api/state`).catch((e) => ({ ok: false, status: e.message }));
check("HTTP 接口可用", res.ok === true, `status=${res.status}`);
const state = res.ok ? await res.json() : {};
check("返回 9 个角色", state.roles?.length === 9, `${state.roles?.length} 个`);

// 2) 优雅停止 → 端口释放、进程消失
const pid = sup.child?.pid;
await sup.stop();
await new Promise((r) => setTimeout(r, 1200));
let alive = true;
try {
	process.kill(pid, 0);
} catch {
	alive = false;
}
check("停止后子进程已退出", !alive, `pid=${pid}`);

const portFree = await new Promise((resolve) => {
	const s = net.createServer();
	s.once("error", () => resolve(false));
	s.once("listening", () => s.close(() => resolve(true)));
	s.listen(port, "127.0.0.1");
});
check("端口已释放", portFree, `port=${port}`);

// 3) 端口被占用 → 后端自动让位并在握手时告知真实端口
const squatter = net.createServer();
await new Promise((r) => squatter.listen(7901, "127.0.0.1", r));
const sup2 = new ServerSupervisor({ port: 7901 });
const second = await sup2.start({ timeoutMs: 45000 });
check("端口占用时自动改用下一个端口", second.port === 7902, `实际 ${second.port}`);
const res2 = await fetch(`${second.url}/api/state`).catch(() => ({ ok: false }));
check("让位后的服务同样可用", res2.ok === true);
await sup2.stop();
await new Promise((r) => squatter.close(r));

console.log(`\n结果：通过 ${pass} / 失败 ${fail}`);
process.exit(fail ? 1 : 0);
