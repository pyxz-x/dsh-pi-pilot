import { chromium } from "playwright";
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const logs = [];
page.on("console", m => logs.push(`${m.type()}: ${m.text().slice(0,300)}`));
page.on("pageerror", e => logs.push("pageerror: " + e.message.slice(0,300)));
await page.goto("http://127.0.0.1:7801", { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => !!window.__dsh);
await page.waitForTimeout(1000);

for (const role of ["frontend"]) {
const result = await page.evaluate(async ({role}) => {
  const st = await fetch("/api/state").then(r=>r.json());
  const ws = st.workspaces.find(w=>w.name==="待办清单") ?? st.workspaces.find(w=>w.name.includes("记账")) ?? st.workspaces[0];
  const WSK = ws.key;
  const h = await fetch(`/api/history?ws=${encodeURIComponent(WSK)}&role=${role}`).then(r=>r.json());
  const out = { total: h.messages.length, failed: [], rendered: 0 };
  h.messages.forEach((m, i) => {
    try { window.__dsh.renderItem(m); out.rendered++; }
    catch (e) { out.failed.push({ i, kind: m.kind, err: String(e.message).slice(0,200) }); }
  });
  return out;
}, { role });
console.log(`[${role}] 总消息:`, result.total, "| 成功:", result.rendered);
console.log("失败项:", JSON.stringify(result.failed, null, 1).slice(0, 1500));
}
console.log("控制台:", logs.slice(-6).join(" || ") || "(无)");
await browser.close();
