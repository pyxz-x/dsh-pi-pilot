<div align="center">

# DSH Studio

**九个 AI 角色，帮你把一句话想法做成能跑的东西。**

面向完全不懂编程的人：不说术语、不写代码，把想要的东西用大白话说清楚就行。

[![Node](https://img.shields.io/badge/Node-%E2%89%A522.19-3c873a?logo=node.js&logoColor=white)](https://nodejs.org)
[![Electron](https://img.shields.io/badge/Electron-Windows%20%C2%B7%20macOS%20%C2%B7%20Linux-2B2E3A?logo=electron&logoColor=9FEAF9)](#桌面应用)
[![Kernel](https://img.shields.io/badge/%E5%86%85%E6%A0%B8-pi%20%2B%20%2F%20DSH%20%E5%8F%8C%E7%94%9F%E6%80%81-2f6f4e)](#插件pi-与-dsh-双生态)
[![License](https://img.shields.io/badge/License-MIT-blue)](./LICENSE)

</div>

![界面](./docs/screenshots/01-home.jpg)

---

## 解决的问题

现在让 AI 写代码，你得自己当项目经理：知道该问什么、看得懂报错、分得清哪句是废话。不懂编程的人根本用不起来。

**DSH Studio 把这件事变成一个团队分工**：你只对产品经理说一句话，剩下的拆解、实现、验证、返工由不同角色接手，每步都看得见。

最难的不是"让 AI 写代码"，是**让 AI 不撒谎**。所以这里每个角色的职责边界都是硬的，并且强制验证：

- 🧭 产品经理 —— **一行业务代码都不写**，只出计划、派单、汇总
- 🧪 测试工程师 —— **不修 bug**，只报告现象 + 复现步骤 + 真实报错原文
- 🧑‍🏫 向导 —— **不写代码**，只解释和指路
- ⚛️ 前端 / 🧩 后端 —— 声称完成前必须真跑构建或真发请求，把输出贴出来

角色之间不重叠，才不会互相覆盖、互相甩锅。

## 九个角色

| 角色 | 干什么 | 工具权限 |
| --- | --- | --- |
| 🧑‍🏫 **向导** | 私人技术顾问：解释报错、告诉你下一步点哪里 | 只读 |
| 🧭 **产品经理** | 把想法变成任务清单（`PLAN.md`），派单给其他人 | 读写 + **派单** |
| 🏗️ **技术架构师** | 定技术栈、目录结构、前后端接口契约（`ARCHITECTURE.md`） | 读写 + **派单** |
| 🎨 **界面设计师** | 先定视觉规范：配色、字号、间距、三种状态（`DESIGN.md`） | 读写 |
| ⚛️ **前端工程师** | 实现界面，自检构建通过才敢说完成 | 读写 + 执行 |
| 🧩 **后端工程师** | 按契约实现接口，用 curl 真发请求验证 | 读写 + 执行 |
| 🧪 **测试工程师** | 逐条挑刺，出 `TEST-REPORT.md`，主动找边界情况 | 读写 + 执行 |
| 🚀 **运维部署** | README、一键启动脚本、打包分发 | 读写 + 执行 |
| 🔍 **代码审查** | 只读找真问题：安全、契约不一致、错误处理 | 只读 |

## 它们怎么协作（真实跑出来的）

给产品经理一句话：*「写一个最简单的待办清单单页网页：能添加、勾选完成、删除，数据存浏览器本地」*

实际发生的事，取自真实事件流：

```
▶ pm 开工
  🔧 pm 调用 write → PLAN.md
📮 pm 派单给 frontend
▶ frontend 开工 → index.html / app.js / test.js
📬 frontend 完成
📮 pm 派单给 tester（独立复验，不听前端自己说通过）
▶ tester 开工 → 抓到 2 个真问题：
     ① 无痕/隐私模式下静默丢数据
     ② 零宽字符能造出「看不见的待办」
📮 pm 派单给 frontend（修）
📮 pm 派单给 tester（二次复验）
■ pm 收工 → 交付说明
```

最终产物（自动生成，我逐项跑过）：

```
index.html  app.js  test.js  README.md  PLAN.md  TEST-REPORT.md
```

```
$ node test.js
通过 30 项
全部通过 ✅
退出码=0
```

![多角色协作](./docs/screenshots/03-collaboration.jpg)

产品经理最后的总结里，明确区分了「我真跑过的」和「环境里没浏览器、标为未验证的」——**没有一条是编造的**。

## 快速开始

需要 Node ≥ 22.19。

```bash
git clone git@github.com:pyxz-x/dsh-pi-pilot.git
cd dsh-pi-pilot
npm install
npm start
# 浏览器打开 http://127.0.0.1:7801
```

首次启动会自动从你已有的 pi 配置里继承可用的模型服务，开箱即用。

### 桌面应用

```bash
npm run desktop       # 以桌面窗口运行（开发）
npm run dist:win      # Windows 安装包（nsis + 便携版）
npm run dist:win:dir  # 只产出免安装目录，快速验证
npm run dist:mac      # macOS dmg
npm run dist:linux    # AppImage + deb
```

产物在 `release/`。

![桌面应用](./docs/screenshots/00-desktop-app.jpg)

#### 下载卡住 / 超时怎么办

打包时 electron-builder 要额外下载两批二进制（Electron 本体约 115MB、NSIS/winCodeSign 等工具链），默认从 GitHub releases 拉。国内网络下这一步经常卡死。

**本项目已内置镜像，直接跑就行**（`scripts/build-desktop.mjs` 设好环境变量再拉起 electron-builder）。想换源：

```bash
# 自定义镜像（Windows PowerShell）
$env:ELECTRON_MIRROR="https://你的镜像/electron/"
$env:ELECTRON_BUILDER_BINARIES_MIRROR="https://你的镜像/electron-builder-binaries/"
npm run dist:win

# 海外网络：走官方源
$env:DSH_NO_MIRROR="1"; npm run dist:win
```

实测：走镜像 **106MB 用 4.9 秒**下完（走 GitHub 时全天卡住）。

#### ⚠️ 不要降级 Electron

**Electron 内置的 Node 版本决定了应用能不能跑起来**：

| Electron | 内置 Node | 能用吗 |
| --- | --- | --- |
| 33 | 20.18.3 | ❌ 内核需要 `fs.globSync`（Node ≥22） |
| 34 | 20.19.1 | ❌ |
| **36** | **22.19.0** | ✅ 最低要求 |
| **37**（当前） | **22.21.1** | ✅ |
| 40 | 24.15.0 | ✅ |

症状：应用能装上、能启动，但后端起不来，日志里是 `node:fs does not provide an export named 'globSync'`。

## 三分钟上手

**第 1 步**：点左下角 **＋ 新建项目**，起个名字。工作室会建一个同名文件夹。

**第 2 步**：跟默认打开的 🧑‍🏫**向导**说一句话。照这个模板说就行：

```
我想做一个【什么东西】，给【谁】用，
最想要的功能是【1-3 件具体的事】，
我完全不懂技术，你帮我看着办。
```

**第 3 步**：点左边「🧭 产品经理」，把需求原样发过去，然后看着它派人干活。

**第 4 步**：看产品经理的交付说明 —— 东西在哪、怎么打开、哪些真验过。

> **三条提示**：需求越具体结果越好；不满意直接用大白话提（「按钮太丑了」）；看不懂就回向导问。

## 配置模型

编辑 `~/.dsh-studio/agent/models.json`：

```json
{
	"providers": {
		"你的服务商": {
			"baseUrl": "https://你的端点",
			"api": "openai-completions",
			"apiKey": "$你的环境变量名",
			"authHeader": true,
			"models": [{ "id": "模型ID", "name": "显示名", "contextWindow": 128000, "maxTokens": 32000 }]
		}
	}
}
```

然后在界面 ⚙ 设置 → **测试连接**，直接看到 HTTP 状态码和真实错误原文。

**为什么必须要有这个按钮**：pi 内核在 provider 鉴权失败时，会把错误吞掉并返回一个**空的 assistant 消息**——不报错、不抛异常。工作室对此做了补偿：检测到空回复会自动探测端点，把真实原因弹给你看。

## 插件：pi 与 DSH 双生态

点左下角 **🧩 插件市场**：**14109 个社区插件**，可分类筛选、搜索、🎲 随机拓展（随机推荐没装过的）。

### 兼容性靠真实校验，不靠猜

点「检查兼容性」，工作室会**下载包并读真实文件清单 + `package.json` 的 `pi` 清单**来判定：

| 判定 | 含义 | 能装吗 |
| --- | --- | --- |
| ✅ 可直接用 | 含 `extensions/`、`prompts/`、`themes/` 目录，或声明了 `pi.extensions` | 能 |
| ✅ 技能可用（部分兼容） | 含 `SKILL.md` —— 技能规范两边共享，抽出来就能用 | 能 |
| 🔶 需要 DSH 运行时 | 只有 `cordis.patch.yml` 之类的 Cordis 运行时插件 | 不能，如实告知 |
| ❔ 无法判定 | 既没技能也没识别出结构 | 会提示不确定，不承诺 |

**技能桥**是最实用的能力：DSH 市场里大量插件带 `SKILL.md`，这类插件的实际能力可以抽出来直接装进内核，**不需要 DSH 运行时**。

实测两例：

```
billion-context（360 万下载）
  → pi.extensions: ["./dist/agent/billion-context.js"], keywords: [pi-package]
  → 安装成功（90 个包，38s）
  → 内核加载验证：已加载扩展数 1，加载错误 []

dsh-mole
  → 含 skills/mole/SKILL.md + cordis.patch.yml
  → 判定「✅ 技能可用（部分兼容）」
  → 桥接后内核系统提示出现 <available_skills><skill><name>mole</name>
```

> **诚实边界**：**Cordis 专属的 DSH 运行时插件在 pi 内核里无法执行**。这类插件会被明确标注，不会假装兼容。要让它们生效，需要在 `server/kernel.mjs` 里接入 DSH 引擎后端（见路线图）。

![插件市场](./docs/screenshots/04-plugins.jpg)

## 架构

```
dsh-pi-pilot/
├── server/
│   ├── config.mjs      路径、模型配置、连通性探测
│   ├── kernel.mjs      内核桥：按角色创建 pi 会话、派单工具
│   ├── roles.mjs       九个角色定义（人格、工具白名单、边界）
│   ├── studio.mjs      编排层：工作区、事件总线、派单、空回复诊断
│   ├── plugins.mjs     双生态插件层：市场、包内容校验、技能桥
│   └── index.mjs       HTTP + SSE 服务（无第三方 web 框架）
├── web/                极简前端（零构建、零框架，纯 ESM）
├── desktop/
│   ├── main.mjs                 Electron 主进程
│   └── server-supervisor.mjs    服务进程监管（可脱离 Electron 单独测试）
├── docs/screenshots/
└── scripts/            各层验证脚本
```

**内核一行没改**——这是插件兼容的根：直接复用 `@earendil-works/pi-coding-agent` 的 SDK。

```
你的浏览器 ──HTTP/SSE──▶ 工作室服务
                              │
                              ├── 每角色一个 AgentSession（独立人格/工具/模型）
                              │      └── 派单工具 → 同工作区其他角色会话
                              │
                              └── pi 内核（SDK 内嵌，非子进程）
```

**关键取舍**：

- **角色人格**走 `appendSystemPromptOverride`：保留 pi 内置工具指引，在其后追加角色人设
- **工具白名单**走 `tools` 参数：只读角色**物理上拿不到** `write`/`edit`
- **派单**是内核级工具（`pi.registerTool`），不是解析模型输出的文本约定
- **模型显式传入**，不依赖配置优先级

## 验证结果

每一层都有可独立重跑的真实验证，不是桩：

| 验证 | 结果 |
| --- | --- |
| 首次启动（模拟全新机器） | **11/11** — 自动建目录、继承 provider 并实测 HTTP 200 |
| 会话持久化 + 接口健壮性 | **12/12** — 真重启后对话不丢、目录穿越被拦、配置隔离 |
| 桌面壳进程监管 | **9/9** — 握手、优雅停止、端口释放、占用让位 |
| **打包后的应用真实运行** | **通过** — 打包 → 启动 → 后端 2s 就绪 → 界面渲染尺寸与配色均与开发版一致 |
| 界面实测（真实浏览器） | 无控制台错误，历史渲染 950ms，数据层与 DOM 完全一致 |
| 多角色协作端到端 | 闭环完成，产出 30 项测试全过 |

打包后的应用是怎么验证的（无头 Linux 上）：

```
$ node scripts/build-desktop.mjs linux --dir
  • packaging  electron=37.10.3  appOutDir=release/linux-unpacked
✅ 打包完成

$ xvfb-run ./release/linux-unpacked/dsh-studio --no-sandbox
✓ 第 2s → 桌面应用完整启动：主进程 → 拉起后端 → 接口可用
✓ 窗口实际渲染 1280x840，主色分布与浏览器版逐项吻合（背景 #fbfbfa 53%、面板白 31%）
```

```bash
node scripts/smoke.mjs                # 内核能否被内嵌驱动
node scripts/verify-dispatch-tool.mjs # 各角色工具装配是否正确
node scripts/verify-extensions.mjs    # 已装插件是否真被内核加载
node scripts/test-first-run.mjs       # 首次启动体验（需先移走 ~/.dsh-studio）
node scripts/test-persistence.mjs     # 持久化 + 健壮性
node scripts/test-supervisor.mjs      # 桌面壳进程监管　9 项
node scripts/e2e-dispatch.mjs         # 多角色协作端到端（真实跑，耗时长）
node scripts/build-desktop.mjs linux --dir   # 打包（自动走镜像），产物在 release/
```

## 五个踩过的坑（供后来者）

**1. provider 鉴权失败会被静默吞掉。**
`PI_MODEL` 环境变量劫持了模型选择，会话连到官方端点吃 401 → 内核返回**空的 assistant 消息**，不报错不抛异常。修法：环境变量先于 SDK 加载（top-level await 动态导入）+ 模型显式传入 + 空回复自动探测端点并暴露真实错误。

**2. `npm pack --json` 返回的是对象不是数组。**
形状是以包名为 key 的 `{ "pkg": { files } }`。按数组解析会得到空文件列表，导致**所有插件都被误判为“无技能”**。修法：双形状解析。

**3. 动态注册的工具会被 `tools` 白名单静默禁掉。**
`pi.registerTool` 注册的 `dispatch` 不在白名单里 → 工具已注册但模型看不到。表现是产品经理如实回报「我没有派单通道」——**它没撒谎，是装配错了**。修法：数据层与内核层双保险。

**4. 在 Electron 里 `process.execPath` 不是 Node。**
后端子进程用 `process.execPath` 拉起，会把后端脚本当成 Electron 应用入口去建窗口——无图形环境直接 SIGSEGV，**打包后的应用完全用不了**。这个 bug 只在真正运行打包产物时才暴露，开发时一切正常。修法：带 `ELECTRON_RUN_AS_NODE=1` 让同一个二进制以纯 Node 模式运行。

**5. Electron 3x 内置的 Node 太旧。**
Electron 33 内置 Node 20.18，而内核需要 `fs.globSync`（Node ≥22）→ 打包后的后端起不来，报 `node:fs does not provide an export named 'globSync'`。修法：Electron 升到 ≥36。**这个版本号是硬约束，不能降。**

> 第 4、5 两条都是“开发时全绿、打包后才爆”的典型问题。所以每改一次打包配置，一定要把产物真跑一遍，不能只看打包成功。

## 数据与安全

| 位置 | 内容 |
| --- | --- |
| `~/.dsh-studio/agent/` | 模型配置、技能、扩展（**独立目录，不污染你的 `~/.pi`**） |
| `~/.dsh-studio/projects/` | 新建的项目 |
| `~/.dsh-studio/sessions/` | 每个角色每个项目一个会话文件，重启后还在 |
| `~/.dsh-studio/state.json` | 工作区登记表 |

- 服务只监听 `127.0.0.1`，不对局域网/公网开放
- 文件接口做了目录穿越防护，只能读工作区内文件
- 卸载项目只移除登记，**不动你的项目文件**
- 密钥支持 `$环境变量` 写法，界面只回显尾 4 位

## 已知限制

1. **DSH 运行时插件跑不了**。内核是 pi；Cordis 运行时插件需要 DSH 引擎后端。
2. **插件市场接口很慢**。上游快照约 12MB，实测可能低到每秒几 KB。因此市场**永远先读本地缓存**（实测 93ms 返回），刷新在后台跑，绝不阻塞界面。
3. **模型偶发返回空**。已内置诊断，重试通常即可。
4. **同一角色串行执行**。避免两个任务同时改同一批文件；不同角色仍可并行。
5. **角色共享工作区目录**。尚未做 per-role git worktree 隔离。
6. **Windows 安装包未在真机验证**。打包链路（镜像、Electron 版本约束、asar 解包）均已验证，产物在 Linux 上实跑通过；Windows 的 nsis 安装器需你在本机确认。

## 路线图

- [ ] **DSH 引擎后端** — 让 Cordis 专属插件真正生效
- [ ] **per-role git worktree 隔离** — 改坏了能一键回退
- [ ] **角色自定义** — 界面上增删角色、改人格
- [ ] **一键预览** — 前端产出直接在应用内打开
- [ ] **每角色单独选模型** — 便宜的活给便宜模型

## 许可

[MIT](./LICENSE)
