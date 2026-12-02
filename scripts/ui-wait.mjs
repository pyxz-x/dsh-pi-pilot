import { chromium } from "playwright";
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
const errs = [];
page.on("pageerror", e => errs.push(e.message.slice(0,200)));
await page.goto("http://127.0.0.1:7801", { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => !!window.__dsh);
await page.waitForTimeout(1200);
await page.click("#ws-current");
await page.waitForSelector("[data-ws]");
const names = await page.$$eval(".plugin-item h4", els => els.map(e => e.textContent.trim()));
const keys = await page.$$eval("[data-ws]", els => els.map(e => e.dataset.ws));
await page.click(`[data-ws="${keys[names.findIndex(n => n.includes("待办"))]}"]`);
await page.waitForTimeout(2000);

for (const id of ["pm", "frontend", "tester"]) {
  const t0 = Date.now();
  await page.click(`[data-role="${id}"]`);
  // 轮询到「有消息且稳定」为止，而不是看到空状态就退出
  let last = -1, stable = 0;
  while (Date.now() - t0 < 25000) {
    const n = await page.evaluate(() => (window.__dsh.state.messages.get(window.__dsh.state.currentRole) ?? []).length);
    if (n === last && n > 0) { if (++stable >= 3) break; } else stable = 0;
    last = n;
    await page.waitForTimeout(300);
  }
  const snap = await page.evaluate(() => {
    const cur = window.__dsh.state.currentRole;
    const ms = window.__dsh.state.messages.get(cur) ?? [];
    const blocks = ms.flatMap(m => m.blocks ?? []);
    return { 条数: ms.length, 文本块: blocks.filter(b=>b.type==="text").length, 工具调用块: blocks.filter(b=>b.type==="tool-call").length,
             DOM消息: document.querySelectorAll(".msg").length, DOM工具卡: document.querySelectorAll(".tool-card").length,
             空状态: document.querySelectorAll(".empty").length };
  });
  console.log(`${id.padEnd(9)} 数据层: ${JSON.stringify(snap)} (${Date.now()-t0}ms)`);
}
await page.click('[data-role="pm"]');
await page.waitForTimeout(2000);
await page.screenshot({ path: "/tmp/dsh-shots/h1-pm-history.png" });
console.log(errs.length ? "错误: " + errs.join(" | ") : "无错误 ✅");
await browser.close();
