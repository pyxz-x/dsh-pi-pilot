import { chromium } from "playwright";
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
const errs = [];
page.on("console", m => { if (m.type() === "error") errs.push(m.text()); });
page.on("pageerror", e => errs.push("pageerror: " + e.message));
await page.goto("http://127.0.0.1:7801", { waitUntil: "domcontentloaded" });
await page.waitForSelector(".role-item");
await page.waitForTimeout(1000);
await page.click("#btn-plugins");
await page.waitForSelector(".plugin-item", { timeout: 20000 });
await page.waitForTimeout(800);
await page.screenshot({ path: "/tmp/dsh-shots/10-plugins.png" });
const cnt = await page.$$eval(".plugin-item", e => e.length);
const meta = await page.textContent(".plugin-meta");
console.log("市场条目:", cnt, "| 首条:", (meta||"").slice(0,80));
// 切到已安装
await page.click('[data-tab="installed"]');
await page.waitForTimeout(500);
const inst = await page.$$eval(".plugin-item h4", e => e.map(x => x.textContent.trim()));
console.log("已安装:", inst.join(", ") || "(空)");
await page.screenshot({ path: "/tmp/dsh-shots/11-plugins-installed.png" });
// 回市场并检查兼容性
await page.click('[data-tab="market"]');
await page.waitForTimeout(500);
const first = await page.$("[data-check]");
if (first) {
  await first.click();
  await page.waitForTimeout(15000);
  const box = await page.$eval(".plugin-item [data-compat]", el => el.textContent.trim());
  console.log("兼容性判定:", box.slice(0, 160));
  await page.screenshot({ path: "/tmp/dsh-shots/12-plugins-compat.png" });
}
console.log(errs.length ? "控制台错误: " + errs.join(" | ") : "无控制台错误 ✅");
await browser.close();
