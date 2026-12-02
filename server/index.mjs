/**
 * DSH Studio 服务端：极简 HTTP + SSE。
 *
 * 只绑 127.0.0.1（本机），不对外监听 —— 这是安全底线，桌面端和浏览器端都用它。
 * 无第三方 web 框架：node:http + 一个朴素路由表，启动快、依赖少、容易打包。
 */
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Studio } from "./studio.mjs";
import { studioPaths, listProviders, readSettings } from "./config.mjs";
import { listUsableModels } from "./kernel.mjs";
import {
	loadMarket,
	marketStatus,
	searchMarket,
	randomPicks,
	inspectPackage,
	classify,
	installPi,
	installDsh,
	bridgeSkills,
	listInstalled,
	uninstall,
	dshStatus,
} from "./plugins.mjs";
import { ROLES } from "./roles.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_DIR = path.join(__dirname, "..", "web");
const PORT = Number(process.env.DSH_STUDIO_PORT ?? 7801);

const studio = new Studio();

// ───────────────────────── 工具 ─────────────────────────

const MIME = {
	".html": "text/html; charset=utf-8",
	".js": "text/javascript; charset=utf-8",
	".mjs": "text/javascript; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".json": "application/json; charset=utf-8",
	".svg": "image/svg+xml",
	".png": "image/png",
	".woff2": "font/woff2",
};

function sendJson(res, data, status = 200) {
	const body = JSON.stringify(data);
	res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
	res.end(body);
}

async function readBody(req, limit = 4 * 1024 * 1024) {
	const chunks = [];
	let size = 0;
	for await (const c of req) {
		size += c.length;
		if (size > limit) throw new Error("请求体过大");
		chunks.push(c);
	}
	if (!chunks.length) return {};
	const raw = Buffer.concat(chunks).toString("utf8");
	try {
		return JSON.parse(raw);
	} catch {
		throw new Error("请求体不是合法 JSON");
	}
}

/** 只允许读工作区内的文件 —— 防目录穿越 */
function safeJoin(root, rel) {
	const abs = path.resolve(root, rel ?? ".");
	if (abs !== root && !abs.startsWith(root + path.sep)) throw new Error("越界路径");
	return abs;
}

// ───────────────────────── 路由 ─────────────────────────

const routes = {
	"GET /api/state": async () => ({
		roles: studio.getRoles(),
		workspaces: studio.listWorkspaces(),
		providers: listProviders(),
		settings: readSettings(),
		paths: studioPaths(),
		version: "0.1.0",
	}),

	"GET /api/models": async () => ({ models: await listUsableModels() }),

	"POST /api/workspace": async (_q, body) => {
		if (body.path) return { workspace: studio.openWorkspace(body.path, body.name), workspaces: studio.listWorkspaces() };
		return { workspace: studio.createWorkspace({ name: body.name, parentDir: body.parentDir }), workspaces: studio.listWorkspaces() };
	},

	"POST /api/workspace/remove": async (_q, body) => {
		const r = studio.removeWorkspace(body.key);
		return { ...r, workspaces: studio.listWorkspaces() };
	},

	"GET /api/history": async (q) => {
		const ws = studio.resolveWs(q.ws);
		if (!ws) throw new Error("工作区不存在");
		return await studio.history(ws, q.role ?? "guide");
	},

	"POST /api/chat": async (_q, body) => {
		const ws = studio.resolveWs(body.ws);
		if (!ws) throw new Error("工作区不存在");
		return await studio.send({ ws, roleId: body.roleId ?? "guide", text: body.text });
	},

	"POST /api/abort": async (_q, body) => {
		const ws = studio.resolveWs(body.ws);
		if (!ws) throw new Error("工作区不存在");
		return await studio.abort({ ws, roleId: body.roleId ?? "guide" });
	},

	"POST /api/provider/test": async (_q, body) => probeProxy(body),

	"GET /api/files": async (q) => {
		const ws = studio.resolveWs(q.ws);
		if (!ws) throw new Error("工作区不存在");
		const abs = safeJoin(ws.path, q.path);
		const st = fs.statSync(abs);
		if (!st.isDirectory()) return { type: "file", path: q.path, size: st.size };
		const entries = fs
			.readdirSync(abs, { withFileTypes: true })
			.filter((e) => !e.name.startsWith(".git") && e.name !== "node_modules")
			.map((e) => ({ name: e.name, dir: e.isDirectory() }))
			.sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name));
		return { type: "dir", path: q.path ?? ".", entries };
	},

	"GET /api/file": async (q) => {
		const ws = studio.resolveWs(q.ws);
		if (!ws) throw new Error("工作区不存在");
		const abs = safeJoin(ws.path, q.path);
		const st = fs.statSync(abs);
		if (st.size > 512 * 1024) return { path: q.path, tooBig: true, size: st.size };
		return { path: q.path, content: fs.readFileSync(abs, "utf8"), size: st.size };
	},

	"GET /api/roles": async () => ({ roles: ROLES.map((r) => ({ id: r.id, name: r.name, emoji: r.emoji, tagline: r.tagline, tools: r.tools, canDispatch: r.canDispatch })) }),

	// ── 插件（pi 与 DSH 双生态） ──
	"GET /api/plugins": async (q) => {
		const market = await loadMarket({ force: q.refresh === "1" });
		const { plugins, ...meta } = market;
		return {
			market: meta,
			status: marketStatus(),
			plugins: searchMarket(market, {
				q: q.q ?? "",
				category: q.category ?? "",
				limit: Number(q.limit ?? 30),
				offset: Number(q.offset ?? 0),
				sort: q.sort,
			}),
			installed: await listInstalled(),
			dsh: await dshStatus(),
		};
	},

	"GET /api/plugins/search": async (q) => {
		const market = await loadMarket({ force: q.force === "1" });
		const plugins = searchMarket(market, { q: q.q, category: q.category, limit: Number(q.limit ?? 40), sort: q.sort });
		return { plugins, total: market.count, updated: market.updated, fromCache: market.fromCache };
	},

	"GET /api/plugins/random": async (q) => {
		const picks = await randomPicks({ count: Number(q.count ?? 3), category: q.category ?? "", minStars: Number(q.minStars ?? 0) });
		return { picks };
	},

	"POST /api/plugins/inspect": async (_q, body) => {
		const entry = body.entry ?? { npm: body.npm };
		const info = await inspectPackage(entry.npm ?? entry.name);
		return { info, compat: classify(entry, info) };
	},

	"POST /api/plugins/install": async (_q, body) => {
		const { npm: npmName, entry, mode = "auto" } = body;
		if (!npmName) throw new Error("缺少 npm 包名");
		const info = await inspectPackage(npmName);
		const compat = classify(entry ?? { npm: npmName }, info);

		// 有技能就先桥接技能 —— 这是唯一不需要 DSH 运行时就能真的用起来的路径
		if (mode === "skills" || (mode === "auto" && info.hasSkill)) {
			const r = await bridgeSkills(npmName);
			return { result: r, compat, info, mode: "skills" };
		}
		if (mode === "dsh" || (mode === "auto" && compat.kind === "dsh-only")) {
			const r = await installDsh(npmName);
			return { result: r, compat, info, mode: "dsh" };
		}
		if (mode === "pi" || (mode === "auto" && info.hasPiDirs)) {
			const r = await installPi(`npm:${npmName}`);
			return { result: r, compat, info, mode: "pi" };
		}
		// 兜底：没识别出任何已知结构时，试一次 pi install，并把真实输出原样回给用户
		const r = await installPi(`npm:${npmName}`);
		return { result: r, compat, info, mode: "pi-fallback" };
	},

	"POST /api/plugins/uninstall": async (_q, body) => ({
		result: await uninstall({ source: body.source ?? "pi", kind: body.kind, id: body.id }),
		installed: await listInstalled(),
	}),

	"POST /api/plugins/market/refresh": async () => {
		await loadMarket({ force: true });
		return { status: marketStatus() };
	},
};

async function probeProxy(body) {
	const { probeProvider } = await import("./config.mjs");
	return await probeProvider(body.providerId, body.modelId);
}

// ───────────────────────── 请求处理 ─────────────────────────

const server = http.createServer(async (req, res) => {
	const url = new URL(req.url, `http://${req.headers.host ?? "127.0.0.1"}`);
	const q = Object.fromEntries(url.searchParams);

	// SSE 事件流
	if (url.pathname === "/api/events") {
		res.writeHead(200, {
			"content-type": "text/event-stream; charset=utf-8",
			"cache-control": "no-store",
			connection: "keep-alive",
			"x-accel-buffering": "no",
		});
		res.write(`event: hello\ndata: ${JSON.stringify({ ok: true })}\n\n`);
		const off = studio.subscribe((ev) => {
			res.write(`data: ${JSON.stringify(ev)}\n\n`);
		});
		const hb = setInterval(() => res.write(": hb\n\n"), 15000);
		req.on("close", () => {
			clearInterval(hb);
			off();
		});
		return;
	}

	// 静态资源
	if (!url.pathname.startsWith("/api/")) {
		const rel = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
		const file = path.join(WEB_DIR, rel);
		if (!file.startsWith(WEB_DIR) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
			res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
			res.end("404");
			return;
		}
		res.writeHead(200, { "content-type": MIME[path.extname(file)] ?? "application/octet-stream", "cache-control": "no-cache" });
		fs.createReadStream(file).pipe(res);
		return;
	}

	// API
	const handler = routes[`${req.method} ${url.pathname}`];
	if (!handler) return sendJson(res, { ok: false, error: `未知接口 ${req.method} ${url.pathname}` }, 404);
	try {
		const body = req.method === "POST" ? await readBody(req) : {};
		const data = await handler(q, body);
		sendJson(res, { ok: true, ...data });
	} catch (err) {
		sendJson(res, { ok: false, error: err?.message ?? String(err) }, 400);
	}
});

function listen(port, attempt = 0) {
	server.once("error", (err) => {
		if (err.code === "EADDRINUSE" && attempt < 20) {
			listen(port + 1, attempt + 1);
		} else {
			console.error("[dsh-studio] 启动失败:", err.message);
			process.exit(1);
		}
	});
	server.listen(port, "127.0.0.1", () => {
		const addr = server.address();
		const url = `http://127.0.0.1:${addr.port}`;
		console.log(`\n  DSH Studio 已启动\n  → ${url}\n`);
		if (process.send) process.send({ type: "ready", port: addr.port, url });
		process.env.DSH_STUDIO_URL = url;
	});
}

const shutdown = async () => {
	await studio.shutdown();
	server.close(() => process.exit(0));
	setTimeout(() => process.exit(0), 2000).unref();
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

listen(PORT);
