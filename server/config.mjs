/**
 * Studio 配置层：路径、模型 provider 种子、连通性探测。
 *
 * 设计要点：
 * - 工作室拥有独立的 pi agent 目录（默认 ~/.dsh-studio/agent），不污染用户的 ~/.pi/agent。
 * - 首次启动从用户已有的 pi 配置里"继承"可用的 provider（尤其内网/代理端点），保证开箱即用。
 * - provider 的连通性必须可探测：pi 在内核里会把 401 吞成空回复，UI 必须能直接暴露真实错误。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const STUDIO_DIR = process.env.DSH_STUDIO_DIR ?? path.join(os.homedir(), ".dsh-studio");
export const AGENT_DIR = path.join(STUDIO_DIR, "agent");
export const PROJECTS_DIR = path.join(STUDIO_DIR, "projects");
export const PLUGIN_DIR = path.join(STUDIO_DIR, "plugins");
export const SESSIONS_DIR = path.join(STUDIO_DIR, "sessions");

/** 用户已有的 pi 目录：只在首次播种时读取 */
const PI_AGENT_DIR = process.env.PI_SOURCE_AGENT_DIR ?? path.join(os.homedir(), ".pi", "agent");

const DEFAULT_PROVIDER_ID = "huitun";
const DEFAULT_MODEL_ID = "deepseek-v4.1-flash";

function mkdirp(dir) {
	fs.mkdirSync(dir, { recursive: true });
	return dir;
}

function readJson(file, fallback = null) {
	try {
		return JSON.parse(fs.readFileSync(file, "utf8"));
	} catch {
		return fallback;
	}
}

function writeJson(file, value) {
	mkdirp(path.dirname(file));
	fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

/**
 * 从用户既有 pi 配置里挑一个"看起来可用"的 provider。
 * 优先：用户 models.json 里第一个自定义（非内置）provider；其次 models-store.json 里带 baseUrl 的。
 */
function inheritProvider() {
	const candidates = [];
	const userModels = readJson(path.join(PI_AGENT_DIR, "models.json"), {});
	for (const [id, cfg] of Object.entries(userModels.providers ?? {})) {
		if (cfg?.baseUrl && cfg?.models?.length) candidates.push([id, cfg]);
	}
	const store = readJson(path.join(PI_AGENT_DIR, "models-store.json"), {});
	for (const [id, cfg] of Object.entries(store.providers ?? {})) {
		if (cfg?.baseUrl && cfg?.models?.length) candidates.push([id, cfg]);
	}
	if (!candidates.length) return null;
	const [id, cfg] = candidates[0];
	return { id, ...cfg };
}

function seedAgentDir() {
	mkdirp(AGENT_DIR);
	mkdirp(PROJECTS_DIR);
	mkdirp(PLUGIN_DIR);
	mkdirp(SESSIONS_DIR);

	const modelsFile = path.join(AGENT_DIR, "models.json");
	const settingsFile = path.join(AGENT_DIR, "settings.json");

	if (!fs.existsSync(modelsFile)) {
		const inherited = inheritProvider();
		const providers = {};
		if (inherited) {
			const { id, ...cfg } = inherited;
			providers[id] = {
				name: cfg.name ?? id,
				baseUrl: cfg.baseUrl,
				api: cfg.api ?? "openai-completions",
				apiKey: cfg.apiKey,
				authHeader: cfg.authHeader ?? true,
				models: (cfg.models ?? []).map((m) => ({
					id: m.id,
					name: m.name ?? m.id,
					contextWindow: m.contextWindow ?? 128000,
					maxTokens: m.maxTokens ?? 32000,
					reasoning: m.reasoning ?? false,
					input: m.input ?? ["text"],
					cost: m.cost ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
				})),
			};
		}
		writeJson(modelsFile, { providers });
	}

	if (!fs.existsSync(settingsFile)) {
		writeJson(settingsFile, {
			defaultModel: `${DEFAULT_PROVIDER_ID}/${DEFAULT_MODEL_ID}`,
			defaultThinkingLevel: "high",
			packages: [],
		});
	}
}

export function studioPaths() {
	return { STUDIO_DIR, AGENT_DIR, PROJECTS_DIR, PLUGIN_DIR, SESSIONS_DIR };
}

/** 必须在 import pi SDK / 创建 session 之前调用 */
export function initStudioEnv() {
	seedAgentDir();
	process.env.PI_CODING_AGENT_DIR = AGENT_DIR;
	process.env.PI_CODING_AGENT_SESSION_DIR ??= SESSIONS_DIR;
	process.env.PI_OFFLINE ??= "1";
	return studioPaths();
}

export function readModelsConfig() {
	seedAgentDir();
	return readJson(path.join(AGENT_DIR, "models.json"), { providers: {} });
}

export function readSettings() {
	seedAgentDir();
	return readJson(path.join(AGENT_DIR, "settings.json"), {});
}

export function writeSettings(patch) {
	seedAgentDir();
	const next = { ...readSettings(), ...patch };
	writeJson(path.join(AGENT_DIR, "settings.json"), next);
	return next;
}

export function writeModelsConfig(config) {
	seedAgentDir();
	writeJson(path.join(AGENT_DIR, "models.json"), config);
	return config;
}

/** 列出 provider 及其模型（脱敏，密钥只回显尾 4 位） */
export function listProviders() {
	const cfg = readModelsConfig();
	return Object.entries(cfg.providers ?? {}).map(([id, p]) => ({
		id,
		name: p.name ?? id,
		baseUrl: p.baseUrl ?? "",
		api: p.api ?? "openai-completions",
		hasKey: Boolean(p.apiKey),
		keyHint: maskKey(resolveKeyHint(p.apiKey)),
		models: (p.models ?? []).map((m) => ({ id: m.id, name: m.name ?? m.id })),
	}));
}

function resolveKeyHint(apiKey) {
	if (typeof apiKey !== "string") return "";
	if (apiKey.startsWith("$")) return process.env[apiKey.slice(1)] ?? "";
	return apiKey;
}

function maskKey(key) {
	if (!key) return "";
	return key.length <= 8 ? "****" : `${key.slice(0, 4)}…${key.slice(-4)}`;
}

/**
 * 真实探测 provider 连通性 —— 直接打 /chat/completions，把 HTTP 状态和错误原文带回来。
 * 这是对 pi 内核"静默失败"的补偿：UI 上必须能一眼看出是密钥错、端点错还是额度问题。
 */
export async function probeProvider(providerId, modelId) {
	const cfg = readModelsConfig();
	const p = cfg.providers?.[providerId];
	if (!p) return { ok: false, stage: "config", error: `provider 不存在: ${providerId}` };

	const key =
		typeof p.apiKey === "string" && p.apiKey.startsWith("$")
			? process.env[p.apiKey.slice(1)] ?? ""
			: (p.apiKey ?? "");
	if (!key) return { ok: false, stage: "config", error: "未配置 apiKey" };

	const model = modelId ?? p.models?.[0]?.id;
	if (!model) return { ok: false, stage: "config", error: "provider 下没有模型" };

	const base = String(p.baseUrl ?? "").replace(/\/+$/, "");
	const url = `${base}/v1/chat/completions`;
	const started = Date.now();
	try {
		const res = await fetch(url, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				...(p.authHeader === false ? { "x-api-key": key } : { authorization: `Bearer ${key}` }),
			},
			body: JSON.stringify({ model, messages: [{ role: "user", content: "ping" }], max_tokens: 1 }),
			signal: AbortSignal.timeout(30000),
		});
		const bodyText = await res.text();
		let parsed = null;
		try {
			parsed = JSON.parse(bodyText);
		} catch {}
		return {
			ok: res.ok,
			stage: "request",
			status: res.status,
			ms: Date.now() - started,
			model,
			url,
			error: res.ok ? undefined : (parsed?.error?.message ?? bodyText.slice(0, 300)),
		};
	} catch (err) {
		return {
			ok: false,
			stage: "network",
			ms: Date.now() - started,
			model,
			url,
			error: err?.message ?? String(err),
		};
	}
}

export const defaults = { DEFAULT_PROVIDER_ID, DEFAULT_MODEL_ID };
