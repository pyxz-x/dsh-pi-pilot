/**
 * Electron 主进程：DSH Studio 桌面壳。
 *
 * 设计原则：
 * - 壳很薄：真正的工作都在后端（server/index.mjs），壳只负责窗口、生命周期、菜单。
 * - 单实例：第二次启动只把已有窗口拉到前面，不重复起后端（否则端口和数据目录会打架）。
 * - 端口自适应：后端被占用会自动 +1，并把真实端口经 IPC 告知，壳用返回的 URL 打开窗口。
 * - 退出一定带走后端进程，不留孤儿进程占端口。
 */
import { app, BrowserWindow, Menu, shell, dialog, Tray, nativeImage } from "electron";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ServerSupervisor } from "./server-supervisor.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const isDev = process.env.DSH_STUDIO_DEV === "1";

let win = null;
let tray = null;
let supervisor = null;
let quitting = false;

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
	app.quit();
} else {
	app.on("second-instance", () => {
		if (win) {
			if (win.isMinimized()) win.restore();
			win.show();
			win.focus();
		}
	});
}

function createWindow(url) {
	win = new BrowserWindow({
		width: 1280,
		height: 840,
		minWidth: 900,
		minHeight: 600,
		// 极简：去掉系统标题栏的视觉噪音，保留原生窗口控制按钮
		titleBarStyle: process.platform === "darwin" ? "hiddenInset" : "default",
		backgroundColor: "#fbfbfa",
		show: false,
		webPreferences: {
			contextIsolation: true,
			nodeIntegration: false,
			sandbox: true,
		},
	});

	win.once("ready-to-show", () => win.show());
	win.on("closed", () => (win = null));

	// 外链一律走系统浏览器，不在应用内开
	win.webContents.setWindowOpenHandler(({ url: target }) => {
		void shell.openExternal(target);
		return { action: "deny" };
	});

	void win.loadURL(url);
	if (isDev) win.webContents.openDevTools({ mode: "detach" });
	return win;
}

function buildMenu() {
	const template = [
		...(process.platform === "darwin" ? [{ role: "appMenu" }] : []),
		{
			label: "文件",
			submenu: [
				{ label: "重新载入界面", accelerator: "CmdOrCtrl+R", click: () => win?.webContents.reload() },
				{ label: "打开数据目录", click: () => shell.openPath(app.getPath("home") + "/.dsh-studio") },
				{ type: "separator" },
				{ label: "退出", accelerator: "CmdOrCtrl+Q", click: () => app.quit() },
			],
		},
		{ role: "editMenu", label: "编辑" },
		{
			label: "查看",
			submenu: [
				{ role: "resetZoom" },
				{ role: "zoomIn" },
				{ role: "zoomOut" },
				{ type: "separator" },
				{ role: "togglefullscreen" },
			],
		},
		{
			label: "帮助",
			submenu: [
				{
					label: "关于 DSH Studio",
					click: () =>
						dialog.showMessageBox(win, {
							type: "info",
							title: "DSH Studio",
							message: "DSH Studio 0.1.0",
							detail: `多角色 AI 开发工作室\n后端地址：${supervisor?.url ?? "-"}\n数据目录：~/.dsh-studio`,
							buttons: ["好"],
						}),
				},
			],
		},
	];
	Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

async function boot() {
	supervisor = new ServerSupervisor({
		port: Number(process.env.DSH_STUDIO_PORT ?? 7801),
		onLog: (t) => process.stdout.write(`[server] ${t}`),
	});

	try {
		const { url } = await supervisor.start();
		createWindow(url);
		buildMenu();
	} catch (err) {
		dialog.showErrorBox("启动失败", `${err.message}\n\n可以尝试：关闭其他正在运行的 DSH Studio 实例后重试。`);
		app.quit();
	}
}

app.whenReady().then(boot);

app.on("window-all-closed", () => {
	// 桌面工具的习惯：关窗即退出（macOS 也保持一致，避免"看不见的后端"）
	app.quit();
});

app.on("activate", () => {
	if (!win && supervisor?.url) createWindow(supervisor.url);
});

app.on("before-quit", (e) => {
	if (quitting) return;
	e.preventDefault();
	quitting = true;
	void (async () => {
		try {
			await supervisor?.stop();
		} finally {
			app.quit();
		}
	})();
});

// 兜底：进程被强杀时也尽量带走后端
process.on("exit", () => {
	try {
		supervisor?.child?.kill("SIGTERM");
	} catch {}
});
