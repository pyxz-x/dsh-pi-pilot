/**
 * 整体验证：会话持久化（重启后对话还在）+ 接口健壮性 + 数据隔离
 */
import { execFileSync } from "node:child_process";

const BASE = "http://127.0.0.1:7801";
let pass = 0;
let fail = 0;
const check = (label, ok, extra = "") => {
	console.log(`${ok ? "✓" : "✗"} ${label}${extra ? ` — ${extra}` : ""}`);
	ok ? pass++ : fail++;
};

async function api(path, { method = "GET", body } = {}) {
	const res = await fetch(BASE + path, {
		method,
		headers: body ? { "content-type": "application/json" } : undefined,
		body: body ? JSON.stringify(body) : undefined,
	});
	return res.json();
}

function restartServer() {
	execFileSync("bash", ["-c", "cd /home/ubuntu/xz/AI/dsh-studio && ./scripts/restart.sh 7801 >/dev/null 2>&1"]);
}

const state = await api("/api/state");
check("接口 /api/state 正常", state.ok === true, `${state.roles?.length} 个角色`);

// 选一个已有工作区
const ws = state.workspaces.find((w) => w.name === "待办清单") ?? state.workspaces[0];
check("存在工作区", Boolean(ws), ws?.name);

// 1) 发消息 → 记录 → 重启 → 检查历史还在
const marker = `持久化验证-${Date.now()}`;
await api("/api/chat", { method: "POST", body: { ws: ws.key, roleId: "guide", text: `请原样记住这个标记：${marker}。只回复「记住」。` } });
console.log("  等待回复…");
for (let i = 0; i < 60; i++) {
	await new Promise((r) => setTimeout(r, 2000));
	const h = await api(`/api/history?ws=${encodeURIComponent(ws.key)}&role=guide`);
	if (h.status === "idle" && (h.messages ?? []).some((m) => m.kind === "user" && JSON.stringify(m.blocks).includes(marker))) break;
}

const before = await api(`/api/history?ws=${encodeURIComponent(ws.key)}&role=guide`);
const beforeCount = (before.messages ?? []).length;
check("发消息后历史非空", beforeCount > 0, `${beforeCount} 条`);
check("消息真的落到会话里", JSON.stringify(before.messages).includes(marker));

console.log("  → 重启后端…");
restartServer();
await new Promise((r) => setTimeout(r, 3000));

const after = await api(`/api/history?ws=${encodeURIComponent(ws.key)}&role=guide`);
const afterCount = (after.messages ?? []).length;
check("重启后历史条数不减少", afterCount >= beforeCount, `${beforeCount} → ${afterCount}`);
check("重启后标记仍在（会话已持久化）", JSON.stringify(after.messages).includes(marker));
check("重启后角色仍能加载", after.ok === true && after.status !== undefined, `状态 ${after.status}`);

// 2) 健壮性
const bad = await api("/api/history?ws=不存在的key&role=guide");
check("未知工作区返回明确错误", bad.ok === false && String(bad.error).includes("工作区"), bad.error);

const badRole = await api("/api/history?ws=" + encodeURIComponent(ws.key) + "&role=不存在的角色");
check("未知角色返回明确错误", badRole.ok === false, badRole.error);

const trav = await api(`/api/file?ws=${encodeURIComponent(ws.key)}&path=../../../../etc/passwd`);
check("目录穿越被拦截", trav.ok === false, trav.error);

const empty = await api("/api/chat", { method: "POST", body: { ws: ws.key, roleId: "guide", text: "" } });
check("空消息被拒绝", empty.ok === false, empty.error);

// 3) 数据隔离：工作室配置不污染用户 ~/.pi
const fsMod = await import("node:fs");
const userPi = JSON.parse(fsMod.readFileSync(process.env.HOME + "/.pi/agent/settings.json", "utf8"));
check("用户 ~/.pi 配置未被写入 pi-web-ui 之外的包", !(userPi.packages ?? []).some((p) => String(p).includes("dsh-mole")), JSON.stringify(userPi.packages));

console.log(`\n结果：通过 ${pass} / 失败 ${fail}`);
process.exit(fail ? 1 : 0);
