/**
 * 插件层：pi 与 DSH 两套生态，一个统一的注册表。
 *
 * 兼容性的诚实边界（凭真实校验，不靠猜测）：
 *   pi 原生      —— 包内含 extensions/ / skills/ / prompts/ / themes/ 或 package.json 的 pi 清单
 *   DSH 技能可桥接 —— 包内含 SKILL.md 目录（Agent Skills 规范是两边共享的，可直接装进 pi）
 *   DSH 专属      —— Cordis 运行时插件（如 UI/llm 钩子类），必须在 DSH 运行时里跑，本工作室标注清楚
 *
 * 所有分类都基于 npm 包的真实文件清单（npm pack --dry-run）判断。
 */
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { studioPaths, readSettings, writeSettings } from "./config.mjs";

const { STUDIO_DIR, AGENT_DIR } = studioPaths();
const MARKET_URL = "https://awesome-dsh-plugin.com/plugins.json";
const MARKET_CACHE = path.join(STUDIO_DIR, "dsh-market-cache.json");
const CACHE_TTL_MS = 12 * 60 * 60 * 1000;
const SKILLS_DIR = path.join(AGENT_DIR, "skills");

const __dirname = path.dirname(fileURLToPath(import.meta.url));
/** pi CLI 的权威入口：用本工作室依赖里的那份，不依赖全局安装 */
const PI_CLI = path.join(__dirname, "..", "node_modules", "@earendil-works", "pi-coding-agent", "dist", "bundle", "cli.js");

function run(cmd, args, { timeout = 180000, cwd, env } = {}) {
	return new Promise((resolve) => {
		const child = spawn(cmd, args, {
			cwd,
			env: { ...process.env, PI_CODING_AGENT_DIR: AGENT_DIR, ...env },
			stdio: ["ignore", "pipe", "pipe"],
		});
		let out = "";
		let err = "";
		const timer = setTimeout(() => {
			child.kill("SIGKILL");
			resolve({ code: -1, out, err: `${err}\n(超时 ${timeout}ms 已终止)` });
		}, timeout);
		child.stdout.on("data", (d) => (out += d));
		child.stderr.on("data", (d) => (err += d));
		child.on("close", (code) => {
			clearTimeout(timer);
			resolve({ code, out, err });
		});
		child.on("error", (e) => {
			clearTimeout(timer);
			resolve({ code: -1, out, err: `${err}\n${e.message}` });
		});
	});
}

// ───────────────────────── DSH 市场 ─────────────────────────

function readMarketCache() {
	try {
		return JSON.parse(fs.readFileSync(MARKET_CACHE, "utf8"));
	} catch {
		return null;
	}
}

/** 本机已存在的 pi-web-ui 市场缓存（同一数据源、同一格式）——远端不可用时的离线兜底 */
function readForeignMarketCache() {
	for (const p of [
		path.join(process.env.HOME ?? "", ".pi-web", "dsh-market-cache.json"),
		path.join(STUDIO_DIR, "..", ".pi-web", "dsh-market-cache.json"),
	]) {
		try {
			const d = JSON.parse(fs.readFileSync(p, "utf8"));
			if (Array.isArray(d.plugins) && d.plugins.length) return { ...d, foreignPath: p };
		} catch {}
	}
	return null;
}

/** 市场刷新状态（刷新在后台跑，UI 靠它显示进度，不被阻塞） */
const marketState = { refreshing: false, lastError: null, lastAttempt: 0, lastSuccess: 0 };

export function marketStatus() {
	return { ...marketState };
}

/**
 * 取远端文本。
 * 实测这个市场服务器又慢又不稳：TLS 层对 Node 客户端会 ECONNRESET，带宽可能低到每秒几 KB。
 * 所以 curl 优先（更容错），且调用方绝不能把界面阻塞在它身上。
 * 完整性校验放在这里：截断的 JSON 直接判失败，绝不写进缓存。
 */
async function fetchText(url, { timeoutMs = 600000 } = {}) {
	// 临时文件放到独立子目录，并在每次拉取前清扫旧文件：
	// 实测被强杀/超时的下载会留下十几 MB 的残文件（曾漏过 5 个共 55MB）。
	const tmpDir = path.join(STUDIO_DIR, "tmp");
	fs.mkdirSync(tmpDir, { recursive: true });
	try {
		for (const f of fs.readdirSync(tmpDir)) {
			if (f.startsWith("market-fetch-")) fs.rmSync(path.join(tmpDir, f), { force: true });
		}
	} catch {}
	const tmp = path.join(tmpDir, `market-fetch-${process.pid}-${Date.now()}.json`);
	try {
		const res = await run(
			"curl",
			[
				"-sS",
				"--compressed",
				"--retry", "3",
				"--retry-delay", "2",
				"--retry-all-errors",
				"--max-time", String(Math.floor(timeoutMs / 1000)),
				"-A", "dsh-studio/0.1",
				"-o", tmp,
				"-w", "%{http_code}",
				url,
			],
			{ timeout: timeoutMs + 10000 },
		);
		const body = fs.existsSync(tmp) ? fs.readFileSync(tmp, "utf8") : "";
		if (res.code === 0 && body.length > 500 && body.trimEnd().endsWith("}")) {
			return { ok: true, text: body, transport: "curl" };
		}
		if (res.code === 0) return { ok: false, error: `响应不完整（${body.length} 字节，未收到完整 JSON）` };
		return { ok: false, error: `curl 失败(code=${res.code})：${(res.err || res.out).slice(-200)}` };
	} finally {
		try {
			if (fs.existsSync(tmp)) fs.rmSync(tmp, { force: true });
		} catch {}
	}
}

/** 真正下载一次并落缓存 */
async function refreshMarketOnce() {
	if (marketState.refreshing) return null;
	marketState.refreshing = true;
	marketState.lastAttempt = Date.now();
	try {
		const fetched = await fetchText(MARKET_URL, { timeoutMs: 600000 });
		if (!fetched.ok) throw new Error(fetched.error);
		const json = JSON.parse(fetched.text);
		const entries = Array.isArray(json.plugins) ? json.plugins : Object.values(json.plugins ?? {});
		const plugins = entries
			.filter((p) => p && p.name)
			.map((p) => ({
				name: String(p.name),
				owner: p.owner,
				url: p.url,
				category: p.category,
				description: typeof p.description === "object" && p.description ? p.description : { zh: p.description, en: p.description },
				npm: p.npm,
				version: p.version,
				stars: Number(p.stars ?? 0),
				downloads: Number(p.downloads ?? 0),
				capabilities: Array.isArray(p.capabilities) ? p.capabilities : [],
				install: p.install,
			}))
			.sort((a, b) => b.downloads + b.stars * 10 - (a.downloads + a.stars * 10));
		const result = {
			count: plugins.length,
			updated: json.updated ?? new Date().toISOString().slice(0, 10),
			categories: json.categories ?? {},
			plugins,
			savedAt: Date.now(),
		};
		fs.mkdirSync(path.dirname(MARKET_CACHE), { recursive: true });
		fs.writeFileSync(MARKET_CACHE, JSON.stringify(result), "utf8");
		marketState.lastError = null;
		marketState.lastSuccess = Date.now();
		return { ...result, fromCache: false, cacheSource: `remote/${fetched.transport}` };
	} catch (err) {
		marketState.lastError = err?.message ?? String(err);
		return null;
	} finally {
		marketState.refreshing = false;
	}
}

/**
 * 拿市场数据。
 * 铁律：有缓存就立刻返回，刷新在后台跑 —— 绝不把界面挂在一次 12MB 的下载上。
 */
export async function loadMarket({ force = false, wait = false } = {}) {
	const own = readMarketCache();
	const cached = own ?? readForeignMarketCache();
	const ageOk = own?.savedAt && Date.now() - own.savedAt < CACHE_TTL_MS;

	if (wait) return (await refreshMarketOnce()) ?? decorate(cached, own, true);
	if ((force || !ageOk) && !marketState.refreshing) void refreshMarketOnce();
	return decorate(cached, own, !ageOk);
}

function decorate(cached, own, stale) {
	if (!cached) {
		return {
			count: 0,
			plugins: [],
			categories: {},
			error: marketState.lastError ?? "本地暂无市场缓存，正在后台拉取",
			refreshing: marketState.refreshing,
		};
	}
	return {
		...cached,
		fromCache: true,
		cacheSource: own ? "studio" : "pi-web-ui",
		stale,
		ageHours: own?.savedAt ? Math.round((Date.now() - own.savedAt) / 3600000) : null,
		error: marketState.lastError ?? undefined,
		refreshing: marketState.refreshing,
	};
}

export function searchMarket(market, { q = "", category = "", limit = 40, offset = 0, sort = "popular" } = {}) {
	let list = market.plugins ?? [];
	if (category) list = list.filter((p) => p.category === category);
	if (q) {
		const needle = q.toLowerCase();
		list = list.filter((p) =>
			[p.name, p.npm, p.owner, p.description?.zh, p.description?.en].filter(Boolean).join(" ").toLowerCase().includes(needle),
		);
	}
	if (sort === "stars") list = [...list].sort((a, b) => b.stars - a.stars);
	else if (sort === "downloads") list = [...list].sort((a, b) => b.downloads - a.downloads);
	if (offset) list = list.slice(offset);
	if (limit) list = list.slice(0, limit);
	return list;
}

/**
 * 随机拓展：从市场里随机挑几个（可按分类/热度门槛约束）。
 * 用真实随机，但排除已经装过的，避免重复。
 */
export async function randomPicks({ count = 3, category = "", minStars = 0 } = {}) {
	const market = await loadMarket();
	const installed = new Set((await listInstalled()).map((p) => p.id));
	let pool = (market.plugins ?? []).filter((p) => p.stars >= minStars && !installed.has(p.npm ?? p.name));
	if (category) pool = pool.filter((p) => p.category === category);
	const picks = [];
	const used = new Set();
	for (let i = 0; i < count && pool.length; i++) {
		const idx = Math.floor(Math.random() * pool.length);
		const p = pool.splice(idx, 1)[0];
		if (used.has(p.name)) continue;
		used.add(p.name);
		picks.push(p);
	}
	return picks;
}

// ───────────────────────── 包内容校验（兼容性分类的唯一依据） ─────────────────────────

const inspectCache = new Map();

/**
 * 解析 npm pack --json 的输出。
 * 实测两种形状：数组 [ {files} ]，或以包名为 key 的对象 { "pkg": {files} }。
 * 之前只按数组处理，导致所有包都被误判为“无技能”——这个坑必须死防。
 */
function parsePackJson(out) {
	let parsed;
	try {
		parsed = JSON.parse(out);
	} catch {
		return null;
	}
	const entry = Array.isArray(parsed) ? parsed[0] : Object.values(parsed ?? {})[0];
	if (!entry || !Array.isArray(entry.files)) return null;
	return { entry, files: entry.files.map((f) => (typeof f === "string" ? f : f.path)) };
}

/** 用 npm pack --dry-run 拿真实文件清单，判断这个包在 pi 里能不能跑 */
export async function inspectPackage(npmName, { timeout = 90000 } = {}) {
	if (inspectCache.has(npmName)) return inspectCache.get(npmName);
	const res = await run("npm", ["pack", npmName, "--dry-run", "--json"], { timeout });
	const parsed = parsePackJson(res.out);
	const files = parsed?.files ?? [];

	// 光看文件路径会漏：pi 包也可以只用 package.json 的 pi 清单声明资源。
	// 实测漏判案例：billion-context（360 万下载）文件里没有 extensions/ 目录，
	// 但声明了 pi.extensions: ["./dist/agent/billion-context.js"] 与关键词 pi-package。
	const meta = await run("npm", ["view", npmName, "pi", "keywords", "version", "--json"], { timeout: 60000 });
	let piManifest = null;
	let keywords = [];
	let version = parsed?.entry?.version;
	try {
		const arr = JSON.parse(meta.out);
		const obj = Array.isArray(arr) ? arr[0] : arr;
		piManifest = obj?.pi ?? null;
		keywords = Array.isArray(obj?.keywords) ? obj.keywords.map(String) : [];
		version = obj?.version ?? version;
	} catch {}

	const hasPiManifest = Boolean(
		piManifest &&
			(piManifest.extensions?.length || piManifest.skills?.length || piManifest.prompts?.length || piManifest.themes?.length),
	);
	const hasPiKeyword = keywords.includes("pi-package");
	const hasSkill = files.some((f) => /(^|\/)SKILL\.md$/i.test(f)) || Boolean(piManifest?.skills?.length);
	const hasPiDirs = files.some((f) => /^(extensions|prompts|themes)\//.test(f)) || hasPiManifest;
	const hasDshManifest =
		files.some((f) => /cordis/i.test(f)) || files.some((f) => /(^|\/)(dsh\.ya?ml|dsh-plugin\.json)$/i.test(f));
	const info = {
		npm: npmName,
		ok: (res.code === 0 && files.length > 0) || hasPiManifest || hasPiKeyword,
		version,
		files: files.length,
		skillCount: files.filter((f) => /(^|\/)SKILL\.md$/i.test(f)).length || (piManifest?.skills?.length ?? 0),
		hasSkill,
		hasPiDirs,
		hasPiManifest,
		hasPiKeyword,
		hasDshManifest,
		error: res.code !== 0 ? (res.err || res.out).slice(-300) : undefined,
	};
	inspectCache.set(npmName, info);
	return info;
}

/**
 * 兼容性分类：决定 UI 上给用户什么承诺。
 * 四种真实形态（按包内容判定，不猜）：
 *   1. 只有技能/pi 目录      → pi 原生，直接可用
 *   2. 技能 + DSH 运行时清单  → 部分兼容：技能抽出来就能用，运行时那部分不行
 *   3. 只有 DSH 运行时清单    → 必须 DSH 运行时，如实告知
 *   4. 都没有                 → 未知，不承诺
 */
export function classify(entry, info) {
	const npmName = entry?.npm ?? entry?.name;
	if (!npmName) return { kind: "unknown", label: "来源未知", note: "该插件没有 npm 包名，无法安装。", installable: false };
	if (!info?.ok && info && !info.files) {
		return { kind: "unknown", label: "⚠️ 校验失败", note: `无法读取包内容：${info.error ?? "未知原因"}`, installable: false };
	}
	if (info?.hasSkill && info?.hasDshManifest) {
		return {
			kind: "pi-skills-partial",
			label: "✅ 技能可用（部分兼容）",
			note: `包内有 ${info.skillCount} 个技能，可抽出来直接在内核里用；它的 DSH 运行时插件部分需要在 DeepSeek Harness 引擎里才能跑。`,
			installable: true,
		};
	}
	if (info?.hasSkill || info?.hasPiDirs) {
		return {
			kind: "pi-native",
			label: "✅ 可直接使用",
			note: info.hasSkill
				? `包含 ${info.skillCount} 个技能，内核原生支持。`
				: info.hasPiManifest
					? `在 package.json 里声明了 pi 资源清单（${[info.hasPiManifest && "extensions"]}），内核原生支持。`
					: "包含 pi 扩展/提示词/主题目录，内核原生支持。",
			installable: true,
		};
	}
	if (info?.hasDshManifest) {
		return {
			kind: "dsh-only",
			label: "🔶 需要 DSH 运行时",
			note: "这是 DSH 运行时插件（cordis），必须在 DeepSeek Harness 引擎里跑；本工作室内核是 pi，装了也不会生效。",
			installable: false,
		};
	}
	return {
		kind: "unknown",
		label: "❔ 无法判定",
		note: "包里既没找到技能，也没找到 pi 扩展目录或 DSH 运行时清单。可以尝试安装，但不确定能否生效。",
		installable: false,
	};
}

// ───────────────────────── 安装 / 卸载 ─────────────────────────

/**
 * pi 安装：走官方 pi install（权威实现），写进本工作室自己的 agent 配置。
 */
export async function installPi(source) {
	const res = await run("node", [PI_CLI, "install", source], { timeout: 300000 });
	return {
		ok: res.code === 0,
		source,
		log: (res.out + res.err).trim().slice(-2000),
		engine: "pi",
	};
}

export async function removePi(source) {
	const res = await run("node", [PI_CLI, "remove", source], { timeout: 120000 });
	return { ok: res.code === 0, source, log: (res.out + res.err).trim().slice(-2000), engine: "pi" };
}

/** DSH 运行时是否可用 */
export async function dshStatus() {
	const res = await run("dsh", ["--version"], { timeout: 15000 });
	return { available: res.code === 0, version: res.out.trim() || undefined, error: res.code === 0 ? undefined : res.err.trim().slice(0, 200) };
}

/** DSH 安装：走官方 dsh plugin add */
export async function installDsh(npmName, { profile = "web" } = {}) {
	const st = await dshStatus();
	if (!st.available) {
		return {
			ok: false,
			engine: "dsh",
			reason: "dsh-not-installed",
			error: "本机没有安装 dsh 运行时，无法安装 DSH 专属插件。",
			howto: ["npm i -g @deepseek-ai/dsh", `dsh plugin --profile ${profile} add ${npmName}`],
		};
	}
	const res = await run("dsh", ["plugin", "--profile", profile, "add", npmName], { timeout: 300000 });
	return { ok: res.code === 0, engine: "dsh", npm: npmName, log: (res.out + res.err).trim().slice(-2000) };
}

/**
 * 技能桥：把任意含 SKILL.md 的 npm 包里的技能抽出来，装进 pi 的技能目录。
 * 这是"DSH 插件兼容"里真实可用的那部分 —— 技能规范两边共享（Agent Skills spec）。
 */
export async function bridgeSkills(npmName) {
	const tmp = fs.mkdtempSync(path.join(STUDIO_DIR, "tmp-bridge-"));
	const packed = await run("npm", ["pack", npmName, "--pack-destination", tmp, "--json"], { timeout: 180000 });
	if (packed.code !== 0) return { ok: false, error: `下载失败：${(packed.err || packed.out).slice(-400)}` };
	const parsed = parsePackJson(packed.out);
	const tarball = parsed?.entry?.filename;
	if (!tarball) return { ok: false, error: "npm pack 输出无法解析" };
	const extract = path.join(tmp, "x");
	fs.mkdirSync(extract, { recursive: true });
	const untar = await run("tar", ["-xzf", path.join(tmp, tarball), "-C", extract], { timeout: 60000 });
	if (untar.code !== 0) return { ok: false, error: `解包失败：${untar.err.slice(-300)}` };

	const root = path.join(extract, "package");
	const found = [];
	const walk = (dir, depth = 0) => {
		if (depth > 6) return;
		let entries = [];
		try {
			entries = fs.readdirSync(dir, { withFileTypes: true });
		} catch {
			return;
		}
		if (entries.some((e) => e.isFile() && e.name.toLowerCase() === "skill.md")) found.push(dir);
		for (const e of entries) {
			if (e.isDirectory() && e.name !== "node_modules" && !e.name.startsWith(".")) walk(path.join(dir, e.name), depth + 1);
		}
	};
	walk(root);

	if (!found.length) {
		fs.rmSync(tmp, { recursive: true, force: true });
		return { ok: false, error: "这个包里没有 SKILL.md，无法桥接成技能。" };
	}

	fs.mkdirSync(SKILLS_DIR, { recursive: true });
	const imported = [];
	for (const dir of found) {
		const name = path.basename(dir);
		const dest = path.join(SKILLS_DIR, name);
		fs.rmSync(dest, { recursive: true, force: true });
		fs.cpSync(dir, dest, { recursive: true });
		imported.push({ name, path: dest });
	}
	fs.rmSync(tmp, { recursive: true, force: true });
	return { ok: true, imported, npm: npmName, skillsDir: SKILLS_DIR };
}

// ───────────────────────── 已安装清单 ─────────────────────────

/** 列出 pi 侧已安装：包声明 + 技能 + 扩展文件 */
export async function listInstalled() {
	const settings = readSettings();
	const packages = (settings.packages ?? []).map((p) => ({
		source: "pi",
		kind: "package",
		id: String(p).replace(/^npm:/, ""),
		raw: p,
	}));

	const skills = [];
	try {
		for (const e of fs.readdirSync(SKILLS_DIR, { withFileTypes: true })) {
			if (!e.isDirectory()) continue;
			const md = path.join(SKILLS_DIR, e.name, "SKILL.md");
			const desc = fs.existsSync(md) ? (fs.readFileSync(md, "utf8").split("\n").find((l) => /^description:/i.test(l)) ?? "").replace(/^description:\s*/i, "").slice(0, 160) : "";
			skills.push({ source: "pi", kind: "skill", id: e.name, path: path.join(SKILLS_DIR, e.name), description: desc });
		}
	} catch {}

	const extensions = [];
	for (const dir of [path.join(AGENT_DIR, "extensions")]) {
		try {
			for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
				if (e.isFile() && /\.(m?[jt]s)$/.test(e.name)) extensions.push({ source: "pi", kind: "extension", id: e.name, path: path.join(dir, e.name) });
			}
		} catch {}
	}

	return [...packages, ...skills, ...extensions];
}

/** 卸载（pi 侧）：包走 pi remove；技能直接删目录 */
export async function uninstall({ source = "pi", kind, id }) {
	if (source === "pi" && kind === "package") return await removePi(id);
	if (source === "pi" && kind === "skill") {
		const dir = path.join(SKILLS_DIR, id);
		if (!fs.existsSync(dir)) return { ok: false, error: "技能不存在" };
		fs.rmSync(dir, { recursive: true, force: true });
		return { ok: true, note: `已删除技能 ${id}` };
	}
	return { ok: false, error: "不支持的卸载类型" };
}

export { AGENT_DIR, SKILLS_DIR };
