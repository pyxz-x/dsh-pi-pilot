/**
 * UI 验证脚本：真实浏览器打开工作室，截图 + 抓控制台错误 + 模拟一次真实对话。
 * 用法：NODE_PATH=<playwright 所在 node_modules> node scripts/ui-shot.mjs [url]
 */
import { chromium } from "playwright";
import fs from "node:fs";

const url = process.argv[2] ?? "http://127.0.0.1:7801";
const outDir = "/tmp/dsh-shots";
fs.mkdirSync(outDir, { recursive: true });

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });

const errors = [];
page.on("console", (m) => {
	if (m.type() === "error") errors.push(`[console] ${m.text()}`);
});
page.on("pageerror", (e) => errors.push(`[pageerror] ${e.message}`));
page.on("requestfailed", (r) => errors.push(`[reqfail] ${r.url()} ${r.failure()?.errorText}`));

await page.goto(url, { waitUntil: "domcontentloaded" });
// SSE 长连接会让 networkidle 永不触发，因此等真实 DOM 特征
await page.waitForSelector(".role-item", { timeout: 15000 });
await page.waitForFunction(() => !document.querySelector(".ws-name")?.textContent?.includes("加载中"), { timeout: 15000 });
await page.waitForTimeout(1200);
await page.screenshot({ path: `${outDir}/01-home.png` });

// 侧栏结构快照
const roles = await page.$$eval(".role-item", (els) => els.map((e) => e.textContent.trim().replace(/\s+/g, " ")));
const wsName = await page.textContent(".ws-name");
const headName = await page.textContent("#cur-name");
console.log("工作区:", wsName);
console.log("当前角色:", headName);
console.log("角色数:", roles.length, "->", roles.join(" / "));

// 发送一条真实消息
const chips = await page.$$(".chip");
if (chips.length) {
	await chips[0].click();
} else {
	await page.fill("#input", "用一句话告诉我你能帮我做什么");
}
await page.click("#btn-send");
await page.waitForTimeout(900);
await page.screenshot({ path: `${outDir}/02-sending.png` });

// 等第一次流式输出
await page.waitForTimeout(6000);
await page.screenshot({ path: `${outDir}/03-streaming.png` });

// 等到空闲（最多 90 秒）
try {
	await page.waitForFunction(() => document.querySelector("#cur-status")?.dataset.status === "idle", { timeout: 90000 });
} catch {
	console.log("（超时：仍在运行中）");
}
await page.waitForTimeout(1200);
await page.screenshot({ path: `${outDir}/04-done.png`, fullPage: false });

const msgCount = await page.$$eval(".msg", (e) => e.length);
const toolCards = await page.$$eval(".tool-card", (e) => e.length);
const notices = await page.$$eval(".notice-inner", (e) => e.map((x) => x.textContent.trim()));

console.log("消息元素:", msgCount, "| 工具卡:", toolCards);
if (notices.length) console.log("提示:", notices.join(" || "));

// 打开文件面板
await page.click("#btn-files");
await page.waitForTimeout(1200);
await page.screenshot({ path: `${outDir}/05-files.png` });

// 打开设置
await page.click("#btn-settings");
await page.waitForTimeout(600);
await page.screenshot({ path: `${outDir}/06-settings.png` });
await page.click("#s-test");
await page.waitForTimeout(4000);
const probeText = await page.textContent("#s-test-result");
console.log("设置里测试连接:", probeText);
await page.screenshot({ path: `${outDir}/07-settings-probe.png` });

console.log(errors.length ? `\n控制台/网络错误 ${errors.length} 条:\n${errors.join("\n")}` : "\n无控制台错误 ✅");
await browser.close();
