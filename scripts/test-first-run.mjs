/**
 * 首次启动体验验证（模拟全新机器，无任何既有配置）。
 * 验证点：自动建目录、继承可用 provider、接口可用、探测连通。
 */
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const STUDIO = path.join(os.homedir(), ".dsh-studio");
if (fs.existsSync(STUDIO)) {
	console.error(`✗ ${STUDIO} 已存在 —— 这个测试要求全新环境（先移走它再跑）`);
	process.exit(1);
}
console.log("✓ 确认是全新环境（~/.dsh-studio 不存在）");

const log = [];
const child = spawn(process.execPath, ["server/index.mjs"], {
	cwd: path.join(import.meta.dirname, ".."),
	env: { ...process.env, DSH_STUDIO_PORT: "7850" },
	stdio: ["ignore", "pipe", "pipe"],
});
child.stdout.on("data", (d) => log.push(String(d)));
child.stderr.on("data", (d) => log.push(String(d)));

let pass = 0;
let fail = 0;
const check = (label, ok, extra = "") => {
	console.log(`${ok ? "✓" : "✗"} ${label}${extra ? ` — ${extra}` : ""}`);
	ok ? pass++ : fail++;
};

await new Promise((r) => setTimeout(r, 7000));

try {
	const st = await fetch("http://127.0.0.1:7850/api/state").then((r) => r.json());
	check("服务自行启动成功", st.ok === true);
	check("九个角色就位", st.roles?.length === 9, `${st.roles?.length} 个`);
	check("工作区为空（新用户没见过东西）", st.workspaces?.length === 0);
	check("自动生成了 models.json", fs.existsSync(path.join(STUDIO, "agent", "models.json")));
	check("自动生成了 settings.json", fs.existsSync(path.join(STUDIO, "agent", "settings.json")));
	check("默认模型已设置", Boolean(st.settings?.defaultModel), st.settings?.defaultModel);

	const p = st.providers?.[0];
	check("从既有 pi 配置继承了可用 provider", Boolean(p?.baseUrl), p ? `${p.id} → ${p.baseUrl}（密钥 ${p.keyHint}）` : "未继承");

	if (p) {
		const probe = await fetch("http://127.0.0.1:7850/api/provider/test", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ providerId: p.id }),
		}).then((r) => r.json());
		check("继承的 provider 真实可连通", probe.ok === true, probe.ok ? `HTTP ${probe.status}（${probe.ms}ms）` : probe.error);
	}

	// 新用户第一步：新建项目
	const cw = await fetch("http://127.0.0.1:7850/api/workspace", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ name: "我的第一个项目" }),
	}).then((r) => r.json());
	check("能新建项目", cw.ok === true, cw.workspace?.path);
	check("项目里放了 README 指引", fs.existsSync(path.join(cw.workspace?.path ?? "/nonexistent", "README.md")));
	check("新项目默认进入向导角色", st.roles?.some((r) => r.defaultRole === true));
} catch (err) {
	check("整体流程", false, err.message);
	pass = 0;
	fail = 1;
} finally {
	child.kill("SIGTERM");
	await new Promise((r) => setTimeout(r, 1500));
}

console.log(`\n结果：通过 ${pass} / 失败 ${fail}`);
process.exit(fail ? 1 : 0);
