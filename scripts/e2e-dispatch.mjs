/**
 * 端到端验证：多角色协作（PM 拆解 → 派单 → 其他角色执行 → 汇总）。
 * 用真实 SSE 事件流观察，不猜。
 */
const BASE = process.env.BASE ?? "http://127.0.0.1:7801";

async function api(path, { method = "GET", body } = {}) {
	const res = await fetch(BASE + path, {
		method,
		headers: body ? { "content-type": "application/json" } : undefined,
		body: body ? JSON.stringify(body) : undefined,
	});
	const d = await res.json();
	if (!d.ok) throw new Error(d.error);
	return d;
}

const state = await api("/api/state");
let ws = null;
if (process.env.FRESH === "1") {
  ws = (await api("/api/workspace", { method: "POST", body: { name: process.env.WS_NAME ?? "协作验证" } })).workspace;
} else {
  ws = state.workspaces.find((w) => w.name.includes("记账")) ?? state.workspaces[0];
  if (!ws) ws = (await api("/api/workspace", { method: "POST", body: { name: "协作验证" } })).workspace;
}
console.log("工作区:", ws.name, ws.path);

const timeline = [];
const res = await fetch(`${BASE}/api/events`);
const reader = res.body.getReader();
const dec = new TextDecoder();
let buf = "";
let settle;
const done = new Promise((r) => (settle = r));

(async () => {
	while (true) {
		const { value, done: d } = await reader.read();
		if (d) break;
		buf += dec.decode(value, { stream: true });
		const parts = buf.split("\n\n");
		buf = parts.pop() ?? "";
		for (const p of parts) {
			const line = p.split("\n").find((l) => l.startsWith("data: "));
			if (!line) continue;
			let e;
			try {
				e = JSON.parse(line.slice(6));
			} catch {
				continue;
			}
			if (e.ws !== ws.key) continue;
			const stamp = new Date(e.ts).toISOString().slice(11, 19);
			switch (e.type) {
				case "status":
					if (e.status === "running") timeline.push(`${stamp} ▶ ${e.role} 开工`);
					if (e.status === "idle") timeline.push(`${stamp} ■ ${e.role} 收工`);
					break;
				case "tool":
					if (e.phase === "start") timeline.push(`${stamp}   🔧 ${e.role} 调用 ${e.name}${e.input?.path ? ` ${e.input.path}` : ""}`);
					break;
				case "dispatch":
					timeline.push(`${stamp} 📮 ${e.role} 派单给 ${e.to}：${String(e.task).slice(0, 100)}`);
					break;
				case "dispatch-done":
					timeline.push(`${stamp} 📬 ${e.to} 完成（产出${e.ok ? "有效" : "为空"}）`);
					break;
				case "warn":
					timeline.push(`${stamp} ⚠️  ${e.role}: ${String(e.message).slice(0, 120)}`);
					break;
				case "error":
					timeline.push(`${stamp} ❌ ${e.role}: ${String(e.message).slice(0, 120)}`);
					break;
				case "messages":
					for (const m of e.messages) {
						const t = (m.blocks ?? []).filter((b) => b.type === "text").map((b) => b.text).join("");
						if (t) timeline.push(`${stamp} 💬 ${e.role}: ${t.replace(/\n/g, " ").slice(0, 140)}`);
					}
					break;
			}
			if (e.role === "pm" && e.type === "status" && e.status === "idle") settle();
		}
	}
})();

const task = process.argv[2] ?? "写一个最简单的「待办清单」单页网页：能添加、勾选完成、删除，数据存浏览器本地。需求定完直接把实现派给前端工程师，让他真的把代码写出来。";
console.log("\n发给产品经理：", task.slice(0, 60) + "…\n");
const r = await api("/api/chat", { method: "POST", body: { ws: ws.key, roleId: "pm", text: task } });
console.log("受理:", JSON.stringify(r));

const timeout = new Promise((r) => setTimeout(() => r("timeout"), 600000));
const outcome = await Promise.race([done, timeout]);
console.log(outcome === "timeout" ? "\n（10 分钟超时，中途截断）" : "\n=== 完成 ===");

console.log("\n── 事件时间线 ──");
console.log(timeline.join("\n"));

const hist = await api(`/api/history?ws=${encodeURIComponent(ws.key)}&role=pm`);
console.log("\n── PM 最终产出（最后 800 字）──");
const texts = hist.messages
	.filter((m) => m.kind === "assistant")
	.flatMap((m) => m.blocks.filter((b) => b.type === "text").map((b) => b.text));
console.log((texts.join("\n---\n") || "(无)").slice(-800));

// 列出工作区文件，看前端是不是真的写了东西
const files = await api(`/api/files?ws=${encodeURIComponent(ws.key)}&path=.`);
console.log("\n── 工作区文件 ──");
console.log((files.entries ?? []).map((e) => (e.dir ? "📁 " : "📄 ") + e.name).join("\n") || "(空)");
process.exit(0);
