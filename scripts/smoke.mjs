/**
 * 冒烟验证：证明 pi 内核可以被本进程内嵌驱动。
 * 目标：不依赖 CLI 交互界面，直接 createAgentSession → 流式拿文本。
 * 用法：node scripts/smoke.mjs
 */
import { createAgentSession } from "@earendil-works/pi-coding-agent";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";

const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-studio-smoke-"));
console.log("[smoke] cwd =", cwd);
console.log("[smoke] model env =", process.env.PI_MODEL ?? "(unset)");

const t0 = Date.now();
const { session } = await createAgentSession({ cwd });
console.log("[smoke] session created in", Date.now() - t0, "ms");
console.log("[smoke] active tools =", session.getActiveToolNames?.()?.join(",") ?? "?");
console.log("[smoke] model =", session.model?.id ?? session.model?.name ?? "?");

let text = "";
const unsub = session.subscribe((event) => {
	if (event.type === "message_update" && event.assistantMessageEvent?.type === "text_delta") {
		text += event.assistantMessageEvent.delta;
		process.stdout.write(event.assistantMessageEvent.delta);
	}
	if (event.type === "tool_execution_start") {
		process.stdout.write(`\n[tool] ${event.toolName} ${JSON.stringify(event.input ?? {})}\n`);
	}
	if (event.type === "agent_settled") process.stdout.write("\n[smoke] agent_settled\n");
});

try {
	// 让模型做一个真实的工具调用，证明工具链路也通
	await session.prompt("用一句话自我介绍：你是什么模型。然后创建文件 hello.txt，内容写 dsh-studio-ok。");
	console.log("\n[smoke] final text:", JSON.stringify(session.getLastAssistantText?.() ?? text));
	console.log("[smoke] hello.txt =", fs.existsSync(path.join(cwd, "hello.txt")) ? fs.readFileSync(path.join(cwd, "hello.txt"), "utf8").trim() : "(missing)");
	console.log("[smoke] total", Date.now() - t0, "ms");
} catch (err) {
	console.error("[smoke] FAILED:", err?.message ?? err);
	process.exitCode = 1;
} finally {
	unsub();
	session.dispose?.();
}
