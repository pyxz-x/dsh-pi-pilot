/**
 * 桌面打包入口。
 *
 * 为什么要有这层包装：electron-builder 打包时要额外下载两批二进制
 * （Electron 本体 ~115MB、NSIS/winCodeSign 等工具），默认都从 GitHub releases 拉。
 * 国内网络下这一步经常卡死或超时。而设置镜像必须靠环境变量，直接写进 npm script
 * 在 Windows PowerShell 里不管用（`VAR=x cmd` 是 bash 语法，PowerShell 会报错）。
 * 所以用 Node 设好环境变量再拉起 electron-builder，一处修好三种 shell 都能跑。
 *
 * 用法：
 *   node scripts/build-desktop.mjs win             # 打 Windows 安装包 + 便携版
 *   node scripts/build-desktop.mjs win --dir       # 只产出免安装目录（快速验证）
 *   node scripts/build-desktop.mjs mac / linux
 *
 * 覆盖：
 *   ELECTRON_MIRROR=...                     自己指定 Electron 镜像
 *   ELECTRON_BUILDER_BINARIES_MIRROR=...    自己指定工具链镜像
 *   DSH_NO_MIRROR=1                         走官方 GitHub 源（海外网络）
 */
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(__dirname, "..");

const platform = process.argv[2] ?? "win";
const extra = process.argv.slice(3);
if (!["win", "mac", "linux"].includes(platform)) {
	console.error(`✗ 未知平台：${platform}（可选 win / mac / linux）`);
	process.exit(1);
}

const CN_MIRROR = {
	ELECTRON_MIRROR: "https://npmmirror.com/mirrors/electron/",
	ELECTRON_BUILDER_BINARIES_MIRROR: "https://npmmirror.com/mirrors/electron-builder-binaries/",
};

const env = { ...process.env };
if (process.env.DSH_NO_MIRROR === "1") {
	console.log("· 已按 DSH_NO_MIRROR=1 走官方源");
} else {
	for (const [k, v] of Object.entries(CN_MIRROR)) {
		if (!env[k]) {
			env[k] = v;
			console.log(`· ${k} = ${v}`);
		} else {
			console.log(`· ${k} = ${env[k]}（沿用你设置的值）`);
		}
	}
}

// 没显式指定就默认用镜像；海外网络可以 DSH_NO_MIRROR=1 关掉
const args = [`--${platform}`, ...extra];
console.log(`\n▶ electron-builder ${args.join(" ")}\n`);

const child = spawn(process.platform === "win32" ? "npx.cmd" : "npx", ["--no-install", "electron-builder", ...args], {
	cwd: root,
	env,
	stdio: "inherit",
});

child.on("exit", (code) => {
	if (code === 0) {
		console.log("\n✅ 打包完成，产物在 release/ 目录");
	} else {
		console.log(`\n❌ 打包失败（退出码 ${code}）`);
		console.log("   若仍卡在下载：检查网络，或换一个镜像：");
		console.log("   ELECTRON_MIRROR=<你的镜像> npm run dist:" + platform);
	}
	process.exit(code ?? 1);
});
