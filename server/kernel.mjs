/**
 * 内核桥：把 pi SDK 变成"按角色开会话"的薄绑定层。
 *
 * 关键设计（来自实测踩坑）：
 * 1. 环境变量必须先于 SDK 加载设置 —— 否则 PI_MODEL 会劫持模型选择，
 *    导致会话连到官方端点、401 被静默吞成空回复。这里用 top-level await 动态导入锁定顺序。
 * 2. 模型一律**显式传入**（model 参数），不依赖 settings/env 的隐式解析。
 * 3. 角色人格走 appendSystemPromptOverride（保留 pi 内置工具指引，追加角色人设）。
 * 4. 角色工具白名单走 tools 参数 —— 只读角色物理上拿不到 write/edit。
 */
import { initStudioEnv, AGENT_DIR, readSettings } from "./config.mjs";

// ① 先落环境（PI_CODING_AGENT_DIR 等），再加载 SDK
const paths = initStudioEnv();

// ② 动态导入，确保 pi 读取到的是我们的 agent 目录
const { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager } = await import(
	"@earendil-works/pi-coding-agent"
);
const { Type } = await import("typebox");

let runtimePromise = null;

/** 缓存的 ModelRuntime（含 models.json 里的自定义 provider） */
export function getModelRuntime() {
	runtimePromise ??= ModelRuntime.create({
		modelsPath: `${AGENT_DIR}/models.json`,
		authPath: `${AGENT_DIR}/auth.json`,
	});
	return runtimePromise;
}

/**
 * 显式解析模型。失败时抛明确错误 —— 绝不静默回落到别的 provider。
 */
export async function resolveModel(providerId, modelId) {
	const rt = await getModelRuntime();
	const settings = readSettings();
	const [dProv, dModel] = String(settings.defaultModel ?? "").split("/");

	const prov = providerId || dProv;
	const id = modelId || dModel;
	if (!prov || !id) throw new Error("未配置模型：请先在设置里添加 provider 并选择模型");

	const model = rt.getModel(prov, id);
	if (model) return model;

	const available = rt.getModels(prov).map((m) => m.id);
	if (!available.length) {
		throw new Error(`provider "${prov}" 不存在或没有模型。已配置的 provider：${listProviderIds(rt).join(", ") || "(空)"}`);
	}
	throw new Error(`provider "${prov}" 下没有模型 "${id}"。可用：${available.join(", ")}`);
}

function listProviderIds(rt) {
	return [...new Set(rt.getModels().map((m) => m.provider))];
}

/** 可切模型的清单（给 UI 的下拉框） */
export async function listUsableModels() {
	const rt = await getModelRuntime();
	return rt.getModels().map((m) => ({
		provider: m.provider,
		id: m.id,
		name: m.name ?? m.id,
		thinking: Boolean(m.reasoning),
		contextWindow: m.contextWindow,
	}));
}

/**
 * 派单工具：让编排类角色（PM/架构师）把子任务交给别的角色并等结果。
 * 这是多角色协作的内核级实现 —— 不靠解析模型输出的文本约定。
 */
function createDispatchExtension({ studio, fromRole, cwd, depth }) {
	return (pi) => {
		pi.registerTool({
			name: "dispatch",
			label: "派单给角色",
			description:
				"把一项具体任务派给另一个角色去执行，并等待它完成后返回它的汇报。可用角色见参数说明。一次只派一件事，拿到结果再派下一件。",
			promptSnippet: "dispatch: 把一项任务派给另一个角色（前端/后端/测试/设计师/运维/审查/架构师）并等它完成",
			promptGuidelines: [
				"用 dispatch 把实现类任务派给对应角色，不要自己写业务代码。",
				"dispatch 的 task 参数必须包含：要做什么、涉及哪些文件或接口、做完怎么算完成。",
			],
			parameters: Type.Object({
				role: Type.Union(
					[
						"architect",
						"designer",
						"frontend",
						"backend",
						"tester",
						"devops",
						"reviewer",
					].map((r) => Type.Literal(r)),
					{ description: "目标角色 id" },
				),
				task: Type.String({
					description: "任务说明：做什么 + 涉及的文件/接口 + 验收标准（越具体越好）",
				}),
			}),
			execute: async (_toolCallId, params, signal, onUpdate) => {
				if (depth >= 2) {
					return {
						content: [{ type: "text", text: "派单层级过深（最多 2 层），请直接执行或改用更明确的单层派单。" }],
						details: { blocked: "depth" },
					};
				}
				onUpdate?.({ content: [{ type: "text", text: `已派给「${params.role}」…` }] });
				const result = await studio.dispatch({
					roleId: params.role,
					task: params.task,
					cwd,
					from: fromRole,
					signal,
					depth: depth + 1,
				});
				return {
					content: [{ type: "text", text: result.text || "(该角色没有产出文本汇报)" }],
					details: { role: params.role, ok: result.ok, events: result.eventCount },
				};
			},
		});
	};
}

/**
 * 创建一个角色会话。
 * @param {object} o
 * @param {string} o.cwd 工作区目录
 * @param {object} o.role 角色定义（server/roles.mjs）
 * @param {object} [o.model] 已解析的 Model；省略则按 settings.defaultModel 解析
 * @param {string} [o.thinkingLevel]
 * @param {object} [o.dispatch] 派单上下文 { studio, depth }
 * @param {object} [o.sessionManager] 持久会话管理器；省略则建新的持久会话
 * @param {string[]} [o.extraExtensions] 额外扩展文件路径（来自插件）
 */
export async function createRoleSession(o) {
	const { cwd, role } = o;
	const model = o.model ?? (await resolveModel());
	const thinkingLevel = o.thinkingLevel ?? role.thinkingLevel ?? "high";

	const extensionFactories = [];
	const tools = [...role.tools];
	if (role.canDispatch && o.dispatch?.studio) {
		extensionFactories.push(
			createDispatchExtension({
				studio: o.dispatch.studio,
				fromRole: role.id,
				cwd,
				depth: o.dispatch.depth ?? 0,
			}),
		);
		// tools 是“只启用匹配项”的允许列表：动态注册的工具必须也写进去，
		// 否则工具已注册但被禁掉，模型看不到（实测坑：PM 报告“我没有派单通道”）。
		if (!tools.includes("dispatch")) tools.push("dispatch");
	}
	extensionFactories.push(...(o.extensionFactories ?? []));

	const loader = new DefaultResourceLoader({
		cwd,
		agentDir: AGENT_DIR,
		// 保留 pi 的内置系统提示（工具用法指引），在其后追加角色人设
		appendSystemPromptOverride: (base) => [...base, `\n# 你的角色：${role.name}\n\n${role.persona}`],
		extensionFactories,
		...(o.extraExtensions?.length ? { additionalExtensionPaths: o.extraExtensions } : {}),
	});
	await loader.reload();

	const sessionManager =
		o.sessionManager ?? SessionManager.create(cwd, paths.SESSIONS_DIR);

	const { session } = await createAgentSession({
		cwd,
		agentDir: AGENT_DIR,
		model, // 显式传入：绕开 PI_MODEL / settings 的隐式劫持
		thinkingLevel,
		modelRuntime: await getModelRuntime(),
		resourceLoader: loader,
		tools,
		sessionManager,
	});

	return { session, model, thinkingLevel, sessionManager };
}

export { SessionManager, AGENT_DIR, paths };
