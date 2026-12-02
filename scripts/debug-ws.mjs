import { chromium } from "playwright";
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
await page.goto("http://127.0.0.1:7801", { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => !!window.__dsh);
await page.waitForTimeout(1500);
const info = await page.evaluate(async () => {
  const W = window.__dsh;
  const ws = W.state.currentWs;
  const all = (await W.api("/api/state")).workspaces.map(w => `${w.name}(${w.roles.length}角色)`);
  const raw = await W.api(`/api/history?ws=${encodeURIComponent(ws.key)}&role=frontend`);
  return { 当前工作区: ws.name, 路径: ws.path, 全部工作区: all, 该区frontend消息数: (raw.messages ?? []).length };
});
console.log(JSON.stringify(info, null, 1));
await browser.close();
