/**
 * 工作室编排层：工作区、角色会话、事件总线、派单。
 *
 * 设计要点：
 * - 一个工作区里，每个角色一个持久会话（重启后对话还在，走 SessionManager.open 恢复）。
 * - 同一角色串行执行（避免两个任务同时改同一批文件），不同角色可并行。
 * - 所有角色的事件汇入同一条事件总线 → UI 能"看着它们干活"。
 * - 补偿 pi 内核的静默失败：空回复时自动探测 provider 并把真实错误告诉用户。
 */
import fs from "node:fs";
import path from "node:path";
import { EventEmitter } from "node:events";
import { createRoleSession, resolveModel, SessionManager, paths as kernelPaths } from "./kernel.mjs";
import { ROLES, getRole, listRoles } from "./roles.mjs";
import { studioPaths, readSettings, writeSettings, listProviders, probeProvider } from "./config.mjs";

const { STUDIO_DIR, SESSIONS_DIR } = kernelPaths;
const STATE_FILE = path.join(STUDIO_DIR, "state.json");
const DEFAULT_PROJECT_ROOT = path.join(studioPaths().PROJECTS_DIR);

// ───────────────────────── 状态持久化 ─────────────────────────

function readState() {
	try {
		return JSON.parse(fs.readFileSync(STATE_FILE, "utf8"));
	} catch {
		return { workspaces: {} };
	}
}

function writeState(state) {
	fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
	fs.writeFileSync(STATE_FILE, `${JSON.stringify(state, null, 2)}\n`, "utf8");
}

/** 工作区名 -> URL 安全的 key（前端用一个稳定 id 引用） */
function wsKey(absPath) {
	return Buffer.from(absPath).toString("base64url");
}

// ───────────────────────── 工作室 ─────────────────────────

export class Studio {
	constructor() {
		this.bus = new EventEmitter();
		this.bus.setMaxListeners(200);
		this.state = readState();
		/** @type {Map<string, Map<string, object>>} wsPath -> roleId -> runtime */
		this.runtimes = new Map();
	}

	// ---- 事件总线 ----
	subscribe(fn) {
		this.bus.on("event", fn);
		return () => this.bus.off("event", fn);
	}

	emit(event) {
		this.bus.emit("event", { ts: Date.now(), ...event });
	}

	// ---- 工作区 ----
	listWorkspaces() {
		return Object.entries(this.state.workspaces).map(([p, w]) => ({
			key: wsKey(p),
			path: p,
			name: w.name ?? path.basename(p),
			createdAt: w.createdAt,
			exists: fs.existsSync(p),
			roles: Object.keys(w.roles ?? {}),
		}));
	}

	createWorkspace({ name, parentDir } = {}) {
		const safeName = String(name ?? "我的项目").trim().replace(/[/\\:*?"<>|]/g, "_") || "我的项目";
		const parent = parentDir ? path.resolve(parentDir) : DEFAULT_PROJECT_ROOT;
		fs.mkdirSync(parent, { recursive: true });
		let dir = path.join(parent, safeName);
		let n = 2;
		while (fs.existsSync(dir)) dir = path.join(parent, `${safeName}-${n++}`);
		fs.mkdirSync(dir, { recursive: true });
		fs.writeFileSync(
			path.join(dir, "README.md"),
			`# ${safeName}\n\n这个项目由 DSH Studio 创建。需求写清楚后交给「产品经理」角色开始。\n`,
			"utf8",
		);
		return this.openWorkspace(dir);
	}

	openWorkspace(dir, name) {
		const abs = path.resolve(dir);
		if (!fs.existsSync(abs)) throw new Error(`目录不存在：${abs}`);
		if (!fs.statSync(abs).isDirectory()) throw new Error(`不是目录：${abs}`);
		const existing = this.state.workspaces[abs];
		this.state.workspaces[abs] = {
			name: name ?? existing?.name ?? path.basename(abs),
			createdAt: existing?.createdAt ?? new Date().toISOString(),
			roles: existing?.roles ?? {},
		};
		writeState(this.state);
		return { key: wsKey(abs), path: abs, name: this.state.workspaces[abs].name };
	}

	removeWorkspace(key) {
		const entry = this.listWorkspaces().find((w) => w.key === key);
		if (!entry) return { ok: false, error: "工作区不存在" };
		// 只解除登记，不动用户的项目文件 —— 小白最容易误删，这里刻意保守
		for (const rt of this.runtimes.get(entry.path)?.values() ?? []) this._disposeRuntime(rt);
		this.runtimes.delete(entry.path);
		delete this.state.workspaces[entry.path];
		writeState(this.state);
		return { ok: true, note: "已从工作室移除（项目文件保留在原路径）", path: entry.path };
	}

	resolveWs(wsKeyOrPath) {
		const all = this.listWorkspaces();
		return all.find((w) => w.key === wsKeyOrPath || w.path === wsKeyOrPath) ?? null;
	}

	// ---- 角色会话 ----
	async _getRuntime(ws, roleId) {
		const role = getRole(roleId);
		if (!role) throw new Error(`未知角色：${roleId}`);
		let byRole = this.runtimes.get(ws.path);
		if (!byRole) this.runtimes.set(ws.path, (byRole = new Map()));
		const existing = byRole.get(roleId);
		if (existing) return existing;

		const wsState = this.state.workspaces[ws.path] ?? (this.state.workspaces[ws.path] = { name: ws.name, roles: {} });
		wsState.roles ??= {};
		const saved = wsState.roles[roleId];

		// 恢复上次的会话文件；没有就建新会话
		let sessionManager;
		if (saved?.sessionFile && fs.existsSync(saved.sessionFile)) {
			try {
				sessionManager = SessionManager.open(saved.sessionFile, SESSIONS_DIR, ws.path);
			} catch (err) {
				this.emit({ type: "warn", ws: ws.key, role: roleId, message: `旧会话打不开，已新建：${err.message}` });
			}
		}
		sessionManager ??= SessionManager.create(ws.path, SESSIONS_DIR);

		const rt = {
			ws,
			roleId,
			role,
			status: "idle",
			queue: [],
			lastText: "",
			session: null,
			sessionManager,
			pending: null,
			unsub: null,
		};

		const created = await createRoleSession({
			cwd: ws.path,
			role,
			sessionManager,
			dispatch: { studio: this, depth: 0 },
		});
		rt.session = created.session;
		rt.model = `${created.model.provider}/${created.model.id}`;
		rt.thinkingLevel = created.thinkingLevel;

		rt.unsub = created.session.subscribe((e) => this._onKernelEvent(rt, e));
		byRole.set(roleId, rt);

		const file = sessionManager.getSessionFile?.();
		wsState.roles[roleId] = { sessionFile: file ?? saved?.sessionFile, model: rt.model };
		writeState(this.state);

		this.emit({ type: "ready", ws: ws.key, role: roleId, model: rt.model, thinkingLevel: rt.thinkingLevel });
		return rt;
	}

	_disposeRuntime(rt) {
		try {
			rt.unsub?.();
			rt.session?.dispose?.();
		} catch {}
	}

	// ---- 内核事件 → UI 事件 ----
	_onKernelEvent(rt, e) {
		const base = { ws: rt.ws.key, role: rt.roleId };
		switch (e.type) {
			case "message_update": {
				const a = e.assistantMessageEvent ?? {};
				if (a.type === "text_delta") this.emit({ ...base, type: "delta", kind: "text", text: a.delta });
				else if (a.type === "thinking_delta") this.emit({ ...base, type: "delta", kind: "thinking", text: a.delta });
				return;
			}
			case "tool_execution_start":
				this.emit({ ...base, type: "tool", phase: "start", name: e.toolName, input: e.input, toolCallId: e.toolCallId });
				return;
			case "tool_execution_end":
				this.emit({
					...base,
					type: "tool",
					phase: "end",
					name: e.toolName,
					toolCallId: e.toolCallId,
					isError: Boolean(e.isError),
					result: summarizeToolResult(e.result),
				});
				return;
			case "turn_start":
				this.emit({ ...base, type: "turn", phase: "start" });
				return;
			case "error":
			case "session_error":
				this.emit({ ...base, type: "error", message: e.error?.message ?? e.message ?? JSON.stringify(e).slice(0, 300) });
				return;
			default:
				return;
		}
	}

	async history(ws, roleId) {
		const rt = await this._getRuntime(ws, roleId);
		return { roleId, model: rt.model, thinkingLevel: rt.thinkingLevel, status: rt.status, messages: normalizeMessages(rt.session.messages ?? []) };
	}

	// ---- 发消息 ----
	async send({ ws, roleId, text }) {
		const rt = await this._getRuntime(ws, roleId);
		const task = { text: String(text ?? "").trim(), resolve: null, reject: null, origin: "user" };
		if (!task.text) throw new Error("消息为空");

		const p = new Promise((resolve, reject) => {
			task.resolve = resolve;
			task.reject = reject;
		});
		rt.queue.push(task);
		this.emit({ ws: ws.key, role: roleId, type: "queued", position: rt.queue.length + (rt.status === "running" ? 1 : 0) });
		this._pump(rt);
		if (rt.status === "idle" && rt.queue.length === 1) return { disposition: "started" };
		return { disposition: "queued", position: rt.queue.length };
	}

	async _pump(rt) {
		if (rt.status === "running") return;
		const task = rt.queue.shift();
		if (!task) return;

		rt.status = "running";
		rt.lastText = "";
		this.emit({ ws: rt.ws.key, role: rt.roleId, type: "status", status: "running" });
		if (task.origin === "user") this.emit({ ws: rt.ws.key, role: rt.roleId, type: "user", text: task.text });

		const before = rt.session.messages?.length ?? 0;
		try {
			await rt.session.prompt(task.text);
			task.resolve?.({ ok: true });
		} catch (err) {
			this.emit({ ws: rt.ws.key, role: rt.roleId, type: "error", message: err?.message ?? String(err) });
			task.reject?.(err);
		} finally {
			// 落定后把这轮新产生的消息发给 UI（权威版本，替换流式拼接的临时内容）
			const msgs = rt.session.messages ?? [];
			const added = msgs.slice(before).filter((m) => m.role === "assistant" || m.role === "toolResult");
			if (added.length) this.emit({ ws: rt.ws.key, role: rt.roleId, type: "messages", messages: normalizeMessages(added) });

			// 静默失败补偿：空回复 = provider 侧出问题了，主动探测并说清原因
			const empty = added.some((m) => m.role === "assistant" && !(m.content ?? []).length);
			if (empty && !added.some((m) => m.role === "assistant" && (m.content ?? []).length)) {
				void this._diagnoseEmpty(rt);
			}

			rt.status = "idle";
			this.emit({ ws: rt.ws.key, role: rt.roleId, type: "status", status: "idle" });
			this._pump(rt);
		}
	}

	async _diagnoseEmpty(rt) {
		const settings = readSettings();
		const [prov, model] = String(rt.model ?? settings.defaultModel ?? "").split("/");
		const probe = await probeProvider(prov, model);
		const hint = probe.ok
			? "模型端点连通，但本次返回为空——可能是触发了内容过滤或上下文超限，请换一种说法重试。"
			: `模型端点不通（HTTP ${probe.status ?? "-"}）：${probe.error}`;
		this.emit({
			ws: rt.ws.key,
			role: rt.roleId,
			type: "warn",
			message: `模型没有返回任何内容。诊断：${hint}`,
			probe,
		});
	}

	async abort({ ws, roleId }) {
		const rt = await this._getRuntime(ws, roleId);
		rt.queue.length = 0;
		await rt.session.abort?.();
		this.emit({ ws: ws.key, role: roleId, type: "status", status: "idle" });
		return { ok: true };
	}

	/** 等某角色空闲（派单等待用） */
	_whenIdle(rt) {
		if (rt.status === "idle" && !rt.queue.length) return Promise.resolve();
		return new Promise((resolve) => {
			const tick = () => {
				if (rt.status === "idle" && !rt.queue.length) {
					clearInterval(timer);
					resolve();
				}
			};
			const timer = setInterval(tick, 150);
			tick();
		});
	}

	/**
	 * 派单：编排角色（PM/架构师）把任务交给其他角色并等结果。
	 * 这是内核 dispatch 工具的实现。
	 */
	async dispatch({ roleId, task, cwd, from, signal, depth }) {
		const ws = this.resolveWs(cwd);
		if (!ws) throw new Error(`工作区未登记：${cwd}`);
		const target = getRole(roleId);
		if (!target) throw new Error(`未知角色：${roleId}`);
		if (roleId === from) throw new Error("不能把任务派给自己");

		this.emit({ ws: ws.key, role: from, type: "dispatch", to: roleId, task, depth });
		const rt = await this._getRuntime(ws, roleId);

		const events = [];
		const off = this.subscribe((ev) => {
			if (ev.ws === ws.key && ev.role === roleId && ev.type === "delta" && ev.kind === "text") events.push(ev.text);
		});

		try {
			await this.send({ ws, roleId, text: task });
			await this._whenIdle(rt);
			const text = rt.session.getLastAssistantText?.() ?? events.join("");
			const ok = Boolean(text && text.trim());
			this.emit({ ws: ws.key, role: from, type: "dispatch-done", to: roleId, ok });
			return { ok, text, eventCount: events.length };
		} finally {
			off();
		}
	}

	// ---- 设置 / 模型 ----
	getProviders() {
		return { providers: listProviders(), settings: readSettings() };
	}

	async testProvider(providerId, modelId) {
		return probeProvider(providerId, modelId);
	}

	getRoles() {
		return listRoles();
	}

	async shutdown() {
		for (const byRole of this.runtimes.values()) for (const rt of byRole.values()) this._disposeRuntime(rt);
		this.runtimes.clear();
	}
}

// ───────────────────────── 消息归一化 ─────────────────────────

function summarizeToolResult(result) {
	if (!result) return "";
	const text = Array.isArray(result.content)
		? result.content.filter((b) => b?.type === "text").map((b) => b.text).join("\n")
		: typeof result === "string"
			? result
			: "";
	return text.slice(0, 2000);
}

/** 把 pi 的会话消息压成 UI 好渲染的块序列 */
export function normalizeMessages(messages) {
	const out = [];
	for (const m of messages) {
		if (m.role === "system") continue;
		if (m.role === "toolResult") {
			out.push({
				kind: "tool-result",
				toolCallId: m.toolCallId,
				name: m.toolName,
				isError: Boolean(m.isError),
				text: summarizeToolResult(m),
				durationMs: m.durationMs,
			});
			continue;
		}
		const blocks = [];
		for (const b of m.content ?? []) {
			if (b.type === "text") blocks.push({ type: "text", text: b.text });
			else if (b.type === "thinking") blocks.push({ type: "thinking", text: b.thinking ?? "" });
			else if (b.type === "toolCall") blocks.push({ type: "tool-call", name: b.name, input: b.arguments, toolCallId: b.id });
		}
		out.push({
			kind: m.role === "assistant" ? "assistant" : "user",
			blocks,
			usage: m.usage ?? null,
			durationMs: m.durationMs ?? null,
		});
	}
	return out;
}

export { wsKey, ROLES };
