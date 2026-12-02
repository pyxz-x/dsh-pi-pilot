import { chromium } from "playwright";
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
const errs = [];
page.on("console", m => { if (m.type() === "error") errs.push(m.text().slice(0,200)); });
page.on("pageerror", e => errs.push("pageerror: " + e.message.slice(0,200)));
await page.goto("http://127.0.0.1:7801", { waitUntil: "domcontentloaded" });
await page.waitForSelector(".role-item");
await page.waitForTimeout(1500);

// 1. 首屏
await page.screenshot({ path: "/tmp/dsh-shots/f1-home.png" });
console.log("角色数:", (await page.$$(".role-item")).length, "| 空状态:", (await page.$$(".empty")).length ? "有" : "无");

// 2. 每个角色的空状态（点一遍，验证切换正常）
for (const id of ["pm", "frontend", "tester"]) {
  await page.click(`[data-role="${id}"]`);
  await page.waitForTimeout(1200);
  const name = await page.textContent("#cur-name");
  const chips = (await page.$$(".chip")).length;
  console.log(`  切到 ${id}: 标题=${name} 快捷提示=${chips}个`);
}
await page.screenshot({ path: "/tmp/dsh-shots/f2-pm.png" });

// 3. 发一条真实消息并等流式
await page.click('[data-role="guide"]');
await page.waitForTimeout(1200);
await page.fill("#input", "一句话解释：什么是 git？");
await page.click("#btn-send");
await page.waitForTimeout(2500);
await page.screenshot({ path: "/tmp/dsh-shots/f3-streaming.png" });
const runningSeen = await page.$eval("#cur-status", e => e.dataset.status);
await page.waitForFunction(() => document.querySelector("#cur-status")?.dataset.status === "idle", { timeout: 120000 }).catch(()=>{});
await page.waitForTimeout(1000);
await page.screenshot({ path: "/tmp/dsh-shots/f4-answer.png" });
const answer = await page.$$eval(".msg.assistant .body", els => els.map(e=>e.textContent.trim()).join(" ")).catch(()=>"");
console.log("流式中状态:", runningSeen, "| 回答长度:", answer.length);

// 4. 文件面板
await page.click("#btn-files");
await page.waitForTimeout(1500);
const files = await page.$$eval(".file-item .fname", e => e.map(x=>x.textContent));
console.log("文件面板:", files.slice(0,6).join(", "));
await page.screenshot({ path: "/tmp/dsh-shots/f5-files.png" });

// 5. 插件市场 + 真实兼容性检查（等足时间）
await page.click("#btn-files-close");
await page.click("#btn-plugins");
await page.waitForSelector(".plugin-item", { timeout: 30000 });
await page.waitForTimeout(1000);
await page.screenshot({ path: "/tmp/dsh-shots/f6-plugins.png" });
console.log("市场条目:", (await page.$$(".plugin-item")).length);

const checkBtn = await page.$("[data-check]");
if (checkBtn) {
  const pkg = await checkBtn.getAttribute("data-check");
  await checkBtn.click();
  await page.waitForFunction(() => {
    const b = document.querySelector("[data-check]");
    return b && (b.textContent.includes("重新检查") || b.textContent.includes("失败"));
  }, { timeout: 120000 }).catch(()=>console.log("  (兼容性检查超时)"));
  const txt = await page.$eval(".plugin-item [data-compat]", e => e.textContent.replace(/\s+/g," ").trim());
  console.log(`兼容性检查 [${pkg}]:`, txt.slice(0,180));
  await page.screenshot({ path: "/tmp/dsh-shots/f7-compat.png" });
}

// 6. 已安装页
await page.click('[data-tab="installed"]');
await page.waitForTimeout(800);
const inst = await page.$$eval(".plugin-item h4", e => e.map(x=>x.textContent.trim()));
console.log("已安装:", inst.join(", ") || "(空)");
await page.screenshot({ path: "/tmp/dsh-shots/f8-installed.png" });

// 7. 设置 + 真实探测
await page.click("#modal-close");
await page.click("#btn-settings");
await page.waitForTimeout(500);
await page.click("#s-test");
await page.waitForTimeout(8000);
console.log("模型探测:", (await page.textContent("#s-test-result")).trim());
await page.screenshot({ path: "/tmp/dsh-shots/f9-settings.png" });

console.log(errs.length ? "\n控制台错误:\n" + errs.join("\n") : "\n无控制台错误 ✅");
await browser.close();
