/**
 * DSH Studio 前端：零框架、零构建。
 * 状态很小：当前工作区 + 当前角色 + 每个角色的消息缓冲。
 * 所有实时更新走一条 SSE 流。
 */

const $ = (id) => document.getElementById(id);

const state = {
	roles: [],
	workspaces: [],
	providers: [],
	settings: {},
	currentWs: null,
	currentRole: "guide",
	models: [],
	/** roleId -> 模型标识（用于顶栏展示） */
	modelByRole: new Map(),
	/** roleId -> 已落定的消息数组 */
	messages: new Map(),
	/** roleId -> 运行状态 */
	status: new Map(),
	/** roleId -> 流式缓冲 {text, thinking, toolCards:[]} */
	live: new Map(),
	filePath: ".",
};

// ───────────────────────── 基础请求 ─────────────────────────

async function api(path, { method = "GET", body } = {}) {
	const res = await fetch(path, {
		method,
		headers: body ? { "content-type": "application/json" } : undefined,
		body: body ? JSON.stringify(body) : undefined,
	});
	const data = await res.json().catch(() => ({ ok: false, error: "响应不是 JSON" }));
	if (!data.ok) throw new Error(data.error ?? "请求失败");
	return data;
}

function escapeHtml(s) {
	return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

// ───────────────────────── Markdown（精简版） ─────────────────────────

function renderMarkdown(src) {
	const lines = String(src ?? "").split("\n");
	let html = "";
	let inCode = false;
	let codeBuf = [];
	let listType = null;
	let tableBuf = [];

	const flushList = () => {
		if (listType) {
			html += `</${listType}>`;
			listType = null;
		}
	};
	const flushTable = () => {
		if (!tableBuf.length) return;
		const rows = tableBuf.filter((r) => !/^\s*\|?[\s:|-]+\|?\s*$/.test(r));
		html += "<table>";
		rows.forEach((r, i) => {
			const cells = r.split("|").map((c) => c.trim()).filter((c, idx, arr) => !(idx === 0 && !c) && !(idx === arr.length - 1 && !c));
			const tag = i === 0 ? "th" : "td";
			html += `<tr>${cells.map((c) => `<${tag}>${inline(c)}</${tag}>`).join("")}</tr>`;
		});
		html += "</table>";
		tableBuf = [];
	};

	const inline = (t) =>
		escapeHtml(t)
			.replace(/`([^`]+)`/g, "<code>$1</code>")
			.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
			.replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>")
			.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2" target="_blank" rel="noreferrer">$1</a>');

	for (const line of lines) {
		if (line.trim().startsWith("```")) {
			if (inCode) {
				html += `<pre><code>${escapeHtml(codeBuf.join("\n"))}</code></pre>`;
				codeBuf = [];
				inCode = false;
			} else {
				flushList();
				flushTable();
				inCode = true;
			}
			continue;
		}
		if (inCode) {
			codeBuf.push(line);
			continue;
		}
		if (/^\s*\|.*\|\s*$/.test(line)) {
			flushList();
			tableBuf.push(line);
			continue;
		}
		flushTable();

		const h = line.match(/^(#{1,4})\s+(.*)$/);
		if (h) {
			flushList();
			const level = Math.min(h[1].length + 1, 4);
			html += `<h${level}>${inline(h[2])}</h${level}>`;
			continue;
		}
		const ul = line.match(/^\s*[-*+]\s+(.*)$/);
		if (ul) {
			if (listType !== "ul") {
				flushList();
				html += "<ul>";
				listType = "ul";
			}
			html += `<li>${inline(ul[1])}</li>`;
			continue;
		}
		const ol = line.match(/^\s*\d+[.)]\s+(.*)$/);
		if (ol) {
			if (listType !== "ol") {
				flushList();
				html += "<ol>";
				listType = "ol";
			}
			html += `<li>${inline(ol[1])}</li>`;
			continue;
		}
		if (!line.trim()) {
			flushList();
			continue;
		}
		flushList();
		html += `<p>${inline(line)}</p>`;
	}
	flushList();
	flushTable();
	if (inCode && codeBuf.length) html += `<pre><code>${escapeHtml(codeBuf.join("\n"))}</code></pre>`;
	return html;
}

// ───────────────────────── 渲染 ─────────────────────────

function renderSidebar() {
	$("ws-current").querySelector(".ws-name").textContent = state.currentWs ? state.currentWs.name : "未选择项目";

	const el = $("role-list");
	el.innerHTML = "";
	for (const r of state.roles) {
		const btn = document.createElement("button");
		btn.className = `role-item${r.id === state.currentRole ? " active" : ""}`;
		btn.dataset.role = r.id;
		const running = state.status.get(r.id) === "running";
		btn.innerHTML = `
			<span class="emoji">${r.emoji}</span>
			<span class="label">
				<span class="name">${escapeHtml(r.name)}<span class="dot${running ? " running" : ""}"></span></span>
				<span class="tag">${escapeHtml(r.tagline)}</span>
			</span>`;
		btn.onclick = () => selectRole(r.id);
		el.appendChild(btn);
	}
}

function currentRoleDef() {
	return state.roles.find((r) => r.id === state.currentRole);
}

function renderHead() {
	const r = currentRoleDef();
	if (!r) return;
	$("cur-emoji").textContent = r.emoji;
	$("cur-name").textContent = r.name;
	$("cur-sub").textContent = r.tagline;
	const model = state.modelByRole?.get(state.currentRole);
	if (model) $("cur-model").textContent = model;
	const running = state.status.get(state.currentRole) === "running";
	$("cur-status").dataset.status = running ? "running" : "idle";
	$("cur-status").textContent = running ? "工作中" : "空闲";
	$("btn-stop").classList.toggle("hidden", !running);
	$("btn-send").classList.toggle("hidden", running);
	$("btn-send").disabled = !state.currentWs;
}

function emptyStateHtml() {
	const r = currentRoleDef();
	const chips =
		r?.id === "guide"
			? ["我想做一个记账小程序，但完全不懂技术", "解释一下什么是 API", "我该从哪一步开始？"]
			: ["先读现有代码，然后告诉我这个项目在做什么", "按 PLAN.md 开始干活"];
	return `
		<div class="empty">
			<h2>${r?.emoji ?? ""} ${escapeHtml(r?.name ?? "")}</h2>
			<p>${escapeHtml(r?.tagline ?? "")}</p>
			<div class="chips">${chips.map((c) => `<button class="chip">${escapeHtml(c)}</button>`).join("")}</div>
		</div>`;
}

function renderMessages({ keepScroll = false } = {}) {
	try {
		renderMessagesInner({ keepScroll });
	} catch (err) {
		console.error("[render] 对话渲染失败", err);
		$("messages").innerHTML = `<div class="notice error"><div class="notice-inner">界面渲染出错：${escapeHtml(err.message)}（对话数据未丢失，刷新页面可恢复；请把这个错误告诉开发者）</div></div>`;
	}
}

function renderMessagesInner({ keepScroll = false } = {}) {
	const box = $("messages");
	const prevScroll = box.scrollTop;
	const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 80;

	const items = state.messages.get(state.currentRole) ?? [];
	const live = state.live.get(state.currentRole);

	if (!items.length && !live) {
		box.innerHTML = emptyStateHtml();
		box.querySelectorAll(".chip").forEach((c) => {
			c.onclick = () => {
				$("input").value = c.textContent;
				send();
			};
		});
		return;
	}

	box.innerHTML = items.map(renderItem).join("") + (live ? renderLive(live) : "");
	if (keepScroll || atBottom) box.scrollTop = box.scrollHeight;
	else box.scrollTop = prevScroll;
}

function renderItem(m) {
	try {
		return renderItemInner(m);
	} catch (err) {
		// 单条消息渲染失败不能弄死整个对话区；降级成纯文本并把错误说出来
		console.error("[render] 消息渲染失败", err);
		const raw = (m.blocks ?? []).map((b) => b.text ?? b.name ?? "").filter(Boolean).join("\n");
		return `<div class="msg assistant"><div class="body"><p style="color:var(--danger)">⚠️ 这条消息渲染失败（${escapeHtml(err.message)}），已降级显示原文：</p><pre>${escapeHtml(raw)}</pre></div></div>`;
	}
}

function renderItemInner(m) {
	if (m.kind === "user") {
		return `<div class="msg user"><div class="bubble">${escapeHtml(m.blocks.map((b) => b.text ?? "").join("\n"))}</div></div>`;
	}
	if (m.kind === "tool-result") return ""; // 工具结果并进工具卡，不单独占视觉重量
	if (m.kind === "assistant") {
		const thinking = m.blocks.filter((b) => b.type === "thinking").map((b) => b.text).join("\n\n");
		const text = m.blocks.filter((b) => b.type === "text").map((b) => b.text).join("\n\n");
		const calls = m.blocks.filter((b) => b.type === "tool-call");
		const meta = [];
		if (m.durationMs) meta.push(`${(m.durationMs / 1000).toFixed(1)}s`);
		if (m.usage?.outputTokens) meta.push(`${m.usage.outputTokens} tok`);
		return `
			<div class="msg assistant">
				${thinking ? `<details class="think"><summary>思考过程</summary><div class="think-body">${escapeHtml(thinking)}</div></details>` : ""}
				${calls.map((c) => toolCard(c.name, c.input)).join("")}
				${text ? `<div class="body">${renderMarkdown(text)}</div>` : ""}
				${meta.length ? `<div class="who">${meta.join(" · ")}</div>` : ""}
			</div>`;
	}
	return "";
}

function toolCard(name, input) {
	const arg =
		typeof input === "object" && input
			? (input.path ?? input.file_path ?? input.command ?? input.pattern ?? input.role ?? JSON.stringify(input))
			: String(input ?? "");
	return `<div class="tool-card"><span class="tname">${escapeHtml(name)}</span><span class="targ">${escapeHtml(String(arg).slice(0, 120))}</span></div>`;
}

function renderLive(live) {
	const text = live.text ?? "";
	const thinking = live.thinking ?? "";
	return `
		<div class="msg assistant">
			${thinking ? `<details class="think"><summary>思考过程</summary><div class="think-body">${escapeHtml(thinking)}</div></details>` : ""}
			${(live.tools ?? []).map((t) => toolCard(t.name, t.input)).join("")}
			${text ? `<div class="body">${renderMarkdown(text)}</div>` : `<div class="who">正在思考…</div>`}
		</div>`;
}

function addNotice({ level = "info", text }) {
	const box = $("messages");
	if (!box.querySelector(".msg")) box.innerHTML = "";
	const div = document.createElement("div");
	div.className = `notice ${level}`;
	div.innerHTML = `<div class="notice-inner">${escapeHtml(text)}</div>`;
	box.appendChild(div);
	box.scrollTop = box.scrollHeight;
}

// ───────────────────────── 交互 ─────────────────────────

async function selectRole(roleId) {
	state.currentRole = roleId;
	renderSidebar();
	renderHead();
	state.messages.delete(roleId); // 重新从服务端取，保证权威
	await loadHistory(roleId);
	renderMessages({ keepScroll: false });
}

async function loadHistory(roleId) {
	if (!state.currentWs) return;
	try {
		const data = await api(`/api/history?ws=${encodeURIComponent(state.currentWs.key)}&role=${roleId}`);
		state.messages.set(roleId, data.messages ?? []);
		state.modelByRole ??= new Map();
		if (data.model) state.modelByRole.set(roleId, data.model);
		state.status.set(roleId, data.status ?? "idle");
	} catch (err) {
		addNotice({ level: "error", text: `加载历史失败：${err.message}` });
	}
}

async function send() {
	const input = $("input");
	const text = input.value.trim();
	if (!text || !state.currentWs) return;
	input.value = "";
	input.style.height = "auto";
	try {
		await api("/api/chat", { method: "POST", body: { ws: state.currentWs.key, roleId: state.currentRole, text } });
	} catch (err) {
		addNotice({ level: "error", text: `发送失败：${err.message}` });
	}
}

async function stop() {
	if (!state.currentWs) return;
	await api("/api/abort", { method: "POST", body: { ws: state.currentWs.key, roleId: state.currentRole } }).catch(() => {});
}

// ───────────────────────── SSE ─────────────────────────

function connectEvents() {
	const es = new EventSource("/api/events");
	es.onmessage = (ev) => {
		let e;
		try {
			e = JSON.parse(ev.data);
		} catch {
			return;
		}
		if (!state.currentWs || e.ws !== state.currentWs.key) {
			// 非当前工作区的活动：只在侧栏点亮状态点，不打断视线
			if (e.type === "status") {
				state.status.set(e.role, e.status);
				renderSidebar();
			}
			return;
		}

		switch (e.type) {
			case "ready":
				state.modelByRole ??= new Map();
				state.modelByRole.set(e.role, e.model);
				if (e.role === state.currentRole) renderHead();
				return;
			case "queued":
				if (e.position > 1) addNotice({ level: "info", text: `该角色正忙，已排队（第 ${e.position} 位）` });
				return;
			case "status": {
				state.status.set(e.role, e.status);
				if (e.status === "running" && !state.live.has(e.role)) {
					state.live.set(e.role, { text: "", thinking: "", tools: [] });
				}
				if (e.status === "idle") state.live.delete(e.role);
				renderSidebar();
				if (e.role === state.currentRole) {
					renderHead();
					renderMessages();
				}
				return;
			}
			case "user":
				if (e.role !== state.currentRole) return;
				state.messages.set(e.role, [...(state.messages.get(e.role) ?? []), { kind: "user", blocks: [{ type: "text", text: e.text }] }]);
				renderMessages();
				return;
			case "delta": {
				const live = state.live.get(e.role) ?? { text: "", thinking: "", tools: [] };
				if (e.kind === "text") live.text += e.text;
				else live.thinking += e.text;
				state.live.set(e.role, live);
				if (e.role === state.currentRole) renderMessages();
				return;
			}
			case "tool": {
				const live = state.live.get(e.role) ?? { text: "", thinking: "", tools: [] };
				if (e.phase === "start") {
					if (e.name === "dispatch") {
						addNotice({ level: "dispatch", text: `📮 派单给「${e.input?.role ?? "?"}」：${String(e.input?.task ?? "").slice(0, 160)}` });
					}
					live.tools = [...(live.tools ?? []), { name: e.name, input: e.input }];
					state.live.set(e.role, live);
				}
				if (e.role === state.currentRole) renderMessages();
				return;
			}
			case "messages": {
				// 权威消息落定：替换流式临时内容
				const prev = state.messages.get(e.role) ?? [];
				const settled = (e.messages ?? []).filter((m) => m.kind === "assistant");
				state.messages.set(e.role, [...prev, ...settled]);
				state.live.delete(e.role);
				if (e.role === state.currentRole) renderMessages({ keepScroll: true });
				return;
			}
			case "dispatch":
				addNotice({ level: "dispatch", text: `📮 ${e.role} → ${e.to}：${String(e.task ?? "").slice(0, 160)}` });
				return;
			case "dispatch-done":
				addNotice({ level: e.ok ? "dispatch" : "warn", text: `📬 「${e.to}」已完成${e.ok ? "" : "（无有效产出）"}，结果已回到 ${e.role}` });
				return;
			case "warn":
				addNotice({ level: "warn", text: `⚠️ ${e.message}` });
				return;
			case "error":
				addNotice({ level: "error", text: `出错：${e.message}` });
				return;
			default:
				return;
		}
	};
	es.onerror = () => {
		// EventSource 自带重连，这里不做噪音提示
	};
}

// ───────────────────────── 弹层 ─────────────────────────

function openModal(title, html, onMount) {
	$("modal-title").textContent = title;
	$("modal-body").innerHTML = html;
	$("modal-backdrop").classList.remove("hidden");
	onMount?.($("modal-body"));
}

function closeModal() {
	$("modal-backdrop").classList.add("hidden");
}

function openSettings() {
	const p = state.providers[0];
	openModal(
		"设置",
		`
		<div class="field">
			<label>模型服务（provider）</label>
			<select id="s-provider">
				${state.providers.map((x) => `<option value="${x.id}"${x.id === p?.id ? " selected" : ""}>${escapeHtml(x.name)} — ${escapeHtml(x.keyHint || "无密钥")}</option>`).join("")}
			</select>
			<div class="hint">密钥从这里读取：${escapeHtml(JSON.stringify(state.settings?.defaultModel ?? ""))}</div>
		</div>
		<div class="field">
			<label>默认模型</label>
			<select id="s-model">
				${(p?.models ?? []).map((m) => `<option value="${m.id}">${escapeHtml(m.name)}</option>`).join("")}
			</select>
		</div>
		<div class="row">
			<button class="btn" id="s-test">测试连接</button>
			<span class="hint" id="s-test-result"></span>
		</div>
		<div class="field" style="margin-top:20px">
			<label>数据目录</label>
			<div class="hint" style="font-family:var(--mono)">${escapeHtml(state.paths?.STUDIO_DIR ?? "")}</div>
		</div>
		`,
		(body) => {
			body.querySelector("#s-test").onclick = async () => {
				const out = body.querySelector("#s-test-result");
				out.textContent = "测试中…";
				out.className = "hint";
				try {
					const r = await api("/api/provider/test", {
						method: "POST",
						body: { providerId: body.querySelector("#s-provider").value, modelId: body.querySelector("#s-model").value },
					});
					out.textContent = r.ok ? `✅ 连通（HTTP ${r.status}，${r.ms}ms）` : `❌ HTTP ${r.status ?? "-"}：${r.error}`;
					out.className = `hint ${r.ok ? "probe-ok" : "probe-bad"}`;
				} catch (err) {
					out.textContent = `❌ ${err.message}`;
					out.className = "hint probe-bad";
				}
			};
		},
	);
}

function openNewWorkspace() {
	openModal(
		"新建项目",
		`
		<div class="field">
			<label>项目名称</label>
			<input id="nw-name" placeholder="例如：我的记账本" />
			<div class="hint">会在工作室的项目目录下建一个同名文件夹，并放一个 README.md。你的电脑上不会产生任何别的东西。</div>
		</div>
		<div class="row"><button class="btn primary" id="nw-ok">创建并进入</button></div>
		<hr style="border:none;border-top:1px solid var(--line);margin:20px 0" />
		<div class="field">
			<label>或者：打开电脑上已有的项目目录</label>
			<input id="nw-path" placeholder="/home/你/已有项目" />
			<div class="row" style="margin-top:8px"><button class="btn" id="nw-open">打开该目录</button></div>
		</div>
		`,
		(body) => {
			body.querySelector("#nw-ok").onclick = async () => {
				const name = body.querySelector("#nw-name").value.trim();
				if (!name) return;
				await createWorkspace({ name });
				closeModal();
			};
			body.querySelector("#nw-open").onclick = async () => {
				const p = body.querySelector("#nw-path").value.trim();
				if (!p) return;
				await createWorkspace({ path: p, name: p.split("/").filter(Boolean).pop() });
				closeModal();
			};
		},
	);
}

async function createWorkspace(payload) {
	try {
		const data = await api("/api/workspace", { method: "POST", body: payload });
		state.workspaces = data.workspaces;
		await enterWorkspace(data.workspace);
	} catch (err) {
		addNotice({ level: "error", text: `创建失败：${err.message}` });
	}
}

function openWorkspacePicker() {
	openModal(
		"选择项目",
		`
		${state.workspaces
			.map(
				(w) => `<div class="plugin-item">
				<div><h4>${escapeHtml(w.name)}</h4><div class="plugin-meta">${escapeHtml(w.path)}${w.exists ? "" : " · 目录已不存在"}</div></div>
				<button class="btn" data-ws="${w.key}">进入</button>
			</div>`,
			)
			.join("") || '<div class="hint">还没有项目，先新建一个。</div>'}
		<div class="row" style="margin-top:16px"><button class="btn primary" id="wp-new">＋ 新建项目</button></div>
		`,
		(body) => {
			body.querySelectorAll("[data-ws]").forEach((b) => {
				b.onclick = async () => {
					const w = state.workspaces.find((x) => x.key === b.dataset.ws);
					closeModal();
					await enterWorkspace(w);
				};
			});
			body.querySelector("#wp-new").onclick = () => {
				closeModal();
				openNewWorkspace();
			};
		},
	);
}

// ───────────────────────── 文件面板 ─────────────────────────

async function loadFiles(rel = ".") {
	if (!state.currentWs) return;
	state.filePath = rel;
	$("files-path").textContent = rel;
	$("file-view").classList.add("hidden");
	try {
		const data = await api(`/api/files?ws=${encodeURIComponent(state.currentWs.key)}&path=${encodeURIComponent(rel)}`);
		const el = $("file-list");
		if (data.type === "file") return;
		const up = rel === "." ? "" : `<button class="file-item" data-dir=".."><span>↩</span><span class="fname">返回上一层</span></button>`;
		el.innerHTML =
			up +
			data.entries
				.map((e) => `<button class="file-item" data-${e.dir ? "dir" : "file"}="${escapeHtml(rel === "." ? e.name : `${rel}/${e.name}`)}"><span>${e.dir ? "📁" : "📄"}</span><span class="fname">${escapeHtml(e.name)}</span></button>`)
				.join("");
		el.querySelectorAll("[data-dir]").forEach((b) => {
			b.onclick = () => loadFiles(b.dataset.dir === ".." ? rel.split("/").slice(0, -1).join("/") || "." : b.dataset.dir);
		});
		el.querySelectorAll("[data-file]").forEach((b) => {
			b.onclick = async () => {
				const f = await api(`/api/file?ws=${encodeURIComponent(state.currentWs.key)}&path=${encodeURIComponent(b.dataset.file)}`);
				const v = $("file-view");
				v.textContent = f.tooBig ? `（文件太大，${f.size} 字节，未预览）` : f.content;
				v.classList.remove("hidden");
			};
		});
	} catch (err) {
		$("file-list").innerHTML = `<div class="hint">读取失败：${escapeHtml(err.message)}</div>`;
	}
}

// ───────────────────────── 插件市场 ─────────────────────────

const pluginView = { tab: "market", q: "", category: "", items: [], market: null, installed: [], dsh: null, loading: false };

async function openPlugins() {
	pluginView.loading = true;
	openModal("插件市场", '<div class="hint">加载中…</div>', () => {});
	await loadPlugins();
}

async function loadPlugins() {
	try {
		const qs = new URLSearchParams({ limit: "24", q: pluginView.q, category: pluginView.category });
		const data = await api(`/api/plugins?${qs}`);
		pluginView.items = data.plugins;
		pluginView.market = data.market;
		pluginView.installed = data.installed;
		pluginView.dsh = data.dsh;
		pluginView.status = data.status;
	} catch (err) {
		pluginView.error = err.message;
	}
	pluginView.loading = false;
	renderPlugins();
}

function compatBadge(kind) {
	const map = {
		"pi-native": ["✅", "可直接用"],
		"pi-skills-partial": ["✅", "技能可用"],
		"dsh-only": ["🔶", "需 DSH"],
		unknown: ["❔", "未判定"],
	};
	const [icon, text] = map[kind] ?? map.unknown;
	return `${icon} ${text}`;
}

function renderPlugins() {
	const m = pluginView.market ?? {};
	const cats = Object.entries(m.categories ?? {});
	html();
	function html() {
		const body = $("modal-body");
		if (!body) return;
		const tabs = `
		<div class="tabs">
			<button class="tab${pluginView.tab === "market" ? " active" : ""}" data-tab="market">市场（${m.count ?? 0}）</button>
			<button class="tab${pluginView.tab === "installed" ? " active" : ""}" data-tab="installed">已安装（${pluginView.installed.length}）</button>
		</div>`;

		const marketHead = `
		<div class="row" style="margin-bottom:12px">
			<input id="pl-q" placeholder="搜索插件…" value="${escapeHtml(pluginView.q)}" style="flex:1;padding:8px 12px;border:1px solid var(--line);border-radius:7px;background:var(--bg);color:inherit" />
			<select id="pl-cat" style="padding:8px 12px;border:1px solid var(--line);border-radius:7px;background:var(--bg);color:inherit">
				<option value="">全部分类</option>
				${cats.map(([k, v]) => `<option value="${k}"${k === pluginView.category ? " selected" : ""}>${escapeHtml(v?.zh ?? v)}</option>`).join("")}
			</select>
			<button class="btn" id="pl-random">🎲 随机拓展</button>
		</div>
		<div class="hint" style="margin-bottom:12px">
			市场数据来源：awesome-dsh-plugin.com${m.cacheSource === "pi-web-ui" ? "（从本机缓存读取）" : ""}
			${m.refreshing ? " · 后台刷新中" : ""}${m.error ? " · 刷新失败：" + escapeHtml(String(m.error).slice(0, 60)) : ""}
		</div>
		<div class="hint" style="margin-bottom:12px">
			DSH 运行时：${pluginView.dsh?.available ? `已安装（${escapeHtml(pluginView.dsh.version ?? "")}）` : "<b>未安装</b>——DSH 专属插件目前装不了；带技能（skills）的插件仍可抽出来直接用"}
		</div>`;

		const list =
			pluginView.tab === "installed"
				? pluginView.installed.length
					? pluginView.installed
							.map(
								(p) => `<div class="plugin-item">
						<div><h4>${escapeHtml(p.id)}</h4><p>${escapeHtml(p.description ?? p.path ?? "")}</p><div class="plugin-meta">${escapeHtml(p.kind)} · ${escapeHtml(p.source)}</div></div>
						<button class="btn" data-rm="${escapeHtml(p.id)}" data-rmkind="${escapeHtml(p.kind)}" data-rmsrc="${escapeHtml(p.source)}">卸载</button>
					</div>`,
							)
							.join("")
						: '<div class="hint">还没有安装任何插件。去市场里看看，或者点“🎲 随机拓展”。</div>'
				: pluginView.items
						.map(
							(p) => `<div class="plugin-item" data-plugin="${escapeHtml(p.npm ?? p.name)}">
					<div style="min-width:0">
						<h4>${escapeHtml(p.name)} ${p.stars ? `<span class="plugin-meta">⭐${p.stars}</span>` : ""}</h4>
						<p>${escapeHtml((p.description?.zh ?? p.description?.en ?? "").slice(0, 160))}</p>
						<div class="plugin-meta" data-compat>${escapeHtml(p.npm ?? "")} · 分类 ${escapeHtml(p.category ?? "-")}</div>
					</div>
					<div style="flex:none;display:flex;flex-direction:column;gap:6px;align-items:flex-end">
						<button class="btn" data-check="${escapeHtml(p.npm ?? p.name)}">检查兼容性</button>
						<button class="btn" data-install="${escapeHtml(p.npm ?? p.name)}" data-name="${escapeHtml(p.name)}">安装</button>
					</div>
				</div>`,
						)
						.join("") || '<div class="hint">没找到匹配的插件。</div>';

		body.innerHTML = tabs + (pluginView.tab === "market" ? marketHead : "") + list + '<div id="pl-log" class="hint" style="margin-top:16px"></div>';
		bindPluginEvents();
	}
}

function bindPluginEvents() {
	const body = $("modal-body");
	body.querySelectorAll("[data-tab]").forEach((b) => {
		b.onclick = () => {
			pluginView.tab = b.dataset.tab;
			renderPlugins();
		};
	});
	const q = body.querySelector("#pl-q");
	if (q)
		q.onkeydown = (e) => {
			if (e.key === "Enter") {
				pluginView.q = q.value.trim();
				loadPlugins();
			}
		};
	const cat = body.querySelector("#pl-cat");
	if (cat)
		cat.onchange = () => {
			pluginView.category = cat.value;
			loadPlugins();
		};
	const rnd = body.querySelector("#pl-random");
	if (rnd)
		rnd.onclick = async () => {
			const log = body.querySelector("#pl-log");
			log.textContent = "🎲 正在随机挑…";
			const d = await api(`/api/plugins/random?count=6${pluginView.category ? `&category=${pluginView.category}` : ""}`);
			if (!d.picks.length) return (log.textContent = "没有可随机的新插件了（可能都已经装过）。");
			log.innerHTML = `🎲 随机推荐：${d.picks.map((p) => escapeHtml(p.name)).join(" / ")}——已加载在列表供你挑选。`;
			state.messages.set(state.currentRole, state.messages.get(state.currentRole) ?? []);
			pluginView.items = d.picks;
			renderPlugins();
		};
	body.querySelectorAll("[data-check]").forEach((b) => {
		b.onclick = async () => {
			b.textContent = "检查中…";
			try {
				const d = await api("/api/plugins/inspect", { method: "POST", body: { npm: b.dataset.check } });
				const box = b.closest(".plugin-item").querySelector("[data-compat]");
				box.innerHTML = `${escapeHtml(d.info.npm)} · ${escapeHtml(d.compat.label)}<br><span style="color:var(--muted)">${escapeHtml(d.compat.note)}</span>`;
				b.textContent = "重新检查";
			} catch (err) {
				b.textContent = "检查失败";
			}
		};
	});
	body.querySelectorAll("[data-install]").forEach((b) => {
		b.onclick = async () => {
			const name = b.dataset.install;
			const item = b.closest(".plugin-item");
			const compatBox = item.querySelector("[data-compat]");
			b.disabled = true;
			b.textContent = "校验中…";
			try {
				const ins = await api("/api/plugins/inspect", { method: "POST", body: { npm: name } });
				compatBox.innerHTML = `${escapeHtml(name)} · ${escapeHtml(ins.compat.label)}<br><span style="color:var(--muted)">${escapeHtml(ins.compat.note)}</span>`;
				if (!ins.compat.installable) {
					b.textContent = "不适用";
					return;
				}
				b.textContent = "安装中…";
				const d = await api("/api/plugins/install", { method: "POST", body: { npm: name, entry: { npm: name } } });
				const ok = d.result?.ok;
				b.textContent = ok ? "已安装" : "失败";
				$("pl-log").innerHTML = ok
					? `✅ <b>${escapeHtml(name)}</b> 安装完成（${escapeHtml(d.mode)}）。${d.mode === "skills" ? `抽出技能：${(d.result.imported ?? []).map((i) => escapeHtml(i.name)).join(", ")}——新对话即刻生效。` : ""}`
					: `❌ ${escapeHtml(name)} 安装失败：${escapeHtml(d.result?.error ?? d.result?.reason ?? "未知")}${d.result?.howto ? " | 需要先执行：" + d.result.howto.map(escapeHtml).join(" ; ") : ""}`;
				await loadPlugins();
			} catch (err) {
				b.disabled = false;
				b.textContent = "安装";
				$("pl-log").textContent = `❌ ${err.message}`;
			}
		};
	});
	body.querySelectorAll("[data-rm]").forEach((b) => {
		b.onclick = async () => {
			b.disabled = true;
			const d = await api("/api/plugins/uninstall", { method: "POST", body: { source: b.dataset.rmsrc, kind: b.dataset.rmkind, id: b.dataset.rm } });
			pluginView.installed = d.installed;
			renderPlugins();
		};
	});
}

// ───────────────────────── 启动 ─────────────────────────

async function enterWorkspace(ws) {
	state.currentWs = ws;
	state.messages.clear();
	state.live.clear();
	state.status.clear();
	localStorage.setItem("dsh.studio.wsKey", ws.key);
	renderSidebar();
	renderHead();
	const role = state.roles.find((r) => r.defaultRole)?.id ?? state.roles[0]?.id ?? "guide";
	await selectRole(role);
	if ($("panel-files").classList.contains("hidden") === false) loadFiles(".");
}

async function init() {
	const data = await api("/api/state");
	state.roles = data.roles;
	state.workspaces = data.workspaces;
	state.providers = data.providers;
	state.settings = data.settings;
	state.paths = data.paths;
	state.modelByRole = new Map();

	// 事件绑定
	$("btn-new-ws").onclick = openNewWorkspace;
	$("btn-plugins").onclick = openPlugins;
	$("btn-settings").onclick = openSettings;
	$("modal-close").onclick = closeModal;
	$("modal-backdrop").onclick = (e) => {
		if (e.target === $("modal-backdrop")) closeModal();
	};
	$("ws-current").onclick = openWorkspacePicker;
	$("btn-send").onclick = send;
	$("btn-stop").onclick = stop;
	$("btn-files").onclick = () => {
		const panel = $("panel-files");
		const open = panel.classList.toggle("hidden") === false;
		$("app").classList.toggle("with-panel", open);
		if (open) loadFiles(".");
	};
	$("btn-files-close").onclick = () => {
		$("panel-files").classList.add("hidden");
		$("app").classList.remove("with-panel");
	};

	const input = $("input");
	input.addEventListener("input", () => {
		input.style.height = "auto";
		input.style.height = `${Math.min(input.scrollHeight, 200)}px`;
	});
	input.addEventListener("keydown", (e) => {
		if (e.key === "Enter" && !e.shiftKey) {
			e.preventDefault();
			send();
		}
	});

	connectEvents();

	const remembered = localStorage.getItem("dsh.studio.wsKey");
	const ws = state.workspaces.find((w) => w.key === remembered) ?? state.workspaces[0];
	if (ws) await enterWorkspace(ws);
	else {
		renderSidebar();
		renderHead();
		renderMessages();
		openNewWorkspace();
	}
}

init().catch((err) => {
	document.body.innerHTML = `<pre style="padding:24px;font-family:monospace">启动失败：${escapeHtml(err.message)}</pre>`;
});

// 调试出口：控制台里可直接调试渲染与状态（不影响线上行为）
window.__dsh = { state, renderMarkdown, renderItem, api, selectRole };
