import { chromium } from "playwright";
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
const errs = [];
page.on("pageerror", e => errs.push(e.message.slice(0,200)));
page.on("console", m => { if (m.type()==="error") errs.push("console: " + m.text().slice(0,200)); });
await page.goto("http://127.0.0.1:7801", { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => !!window.__dsh);
await page.waitForTimeout(1200);

// 显式切到「待办清单」工作区（之前测试的失败原因就是假设了当前工作区）
await page.click("#ws-current");
await page.waitForSelector("[data-ws]");
const keys = await page.$$eval("[data-ws]", els => els.map(e => e.dataset.ws));
const names = await page.$$eval(".plugin-item h4", els => els.map(e => e.textContent.trim()));
const idx = names.findIndex(n => n.includes("待办"));
await page.click(`[data-ws="${keys[idx]}"]`);
await page.waitForTimeout(2000);
console.log("当前工作区:", await page.textContent(".ws-name"));

for (const id of ["guide", "pm", "frontend", "tester", "reviewer"]) {
  const t0 = Date.now();
  await page.click(`[data-role="${id}"]`);
  let msgs = 0;
  while (Date.now() - t0 < 15000) {
    msgs = (await page.$$(".msg")).length;
    if (msgs > 0 || (await page.$$(".empty")).length) break;
    await page.waitForTimeout(200);
  }
  const empty = (await page.$$(".empty")).length;
  const tools = (await page.$$(".tool-card")).length;
  const text = await page.$$eval(".msg.assistant .body", els => els.map(e=>e.textContent.length).reduce((a,b)=>a+b,0)).catch(()=>0);
  console.log(`${id.padEnd(9)} ${msgs} 条消息 / ${tools} 工具卡 / ${text} 字正文 / ${empty?"空状态":"有历史"} / ${Date.now()-t0}ms`);
}
await page.click('[data-role="frontend"]');
await page.waitForTimeout(2500);
await page.screenshot({ path: "/tmp/dsh-shots/g1-frontend-history.png" });
await page.evaluate(() => { const m=document.querySelector(".messages"); if(m) m.scrollTop = 0; });
await page.waitForTimeout(400);
await page.screenshot({ path: "/tmp/dsh-shots/g2-frontend-top.png" });
console.log(errs.length ? "错误: " + errs.join(" | ") : "无错误 ✅");
await browser.close();
