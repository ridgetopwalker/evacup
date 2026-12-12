// First visit (online), then offline reload including #/nav.
import { chromium } from "playwright";

const base = process.argv[2] ?? "http://127.0.0.1:4179/";
const browser = await chromium.launch({ channel: "chrome", args: ["--font-render-hinting=none"] });
// A fresh browser context starts without a cache or worker installation from an earlier run.
const context = await browser.newContext();
const page = await context.newPage();
const failures = [];

page.on("pageerror", (e) => console.log("pageerror", e.message));

await page.goto(new URL("#/home", base).href, { waitUntil: "load", timeout: 30000 });
await page.waitForSelector("#stage, .phone, .h-status", { timeout: 15000 });
// Look for app-shell assets precached during installation by the service worker,
// the browser handler that will serve this page while offline.
await page.waitForFunction(async () => {
  const keys = await caches.keys();
  for (const k of keys) {
    if (!k.startsWith("evacup-shell-")) continue;
    const reqs = await (await caches.open(k)).keys();
    if (reqs.some((r) => /index\.html|\/assets\//.test(r.url))) return true;
  }
  return false;
}, { timeout: 30000 });
await page.waitForFunction(() => navigator.serviceWorker.controller, { timeout: 15000 }).catch(async () => {
  // First load may have started before the worker claimed the client.
  await page.reload({ waitUntil: "load" });
  await page.waitForFunction(() => navigator.serviceWorker.controller, { timeout: 15000 });
});
const onlineHome = await page.evaluate(() => document.querySelector("#stage")?.textContent ?? "");
if (!/safe|EvacUp|Practice/i.test(onlineHome)) failures.push("first visit did not render home");
const cacheInfo = await page.evaluate(async () => {
  const keys = await caches.keys();
  const counts = {};
  for (const k of keys) counts[k] = (await (await caches.open(k)).keys()).length;
  return counts;
});
console.log("online home ok, sw controlling, caches:", cacheInfo);

// Cut network access only after the browser's cache and its active controller are ready.
await context.setOffline(true);

await page.reload({ waitUntil: "domcontentloaded", timeout: 20000 });
await page.waitForSelector("#stage", { timeout: 15000 });
const offlineHome = await page.evaluate(() => document.querySelector("#stage")?.textContent ?? "");
if (!/safe|Practice|tsunami/i.test(offlineHome)) failures.push("offline home reload failed: " + offlineHome.slice(0, 200));
else console.log("offline home reload ok");

// Check that navigation's shell renders offline. This probe does not verify tiles.
await page.goto(new URL("#/nav", base).href, { waitUntil: "domcontentloaded", timeout: 20000 });
await page.waitForSelector("#stage", { timeout: 15000 });
const nav = await page.evaluate(() => ({
  text: document.querySelector("#stage")?.textContent ?? "",
  hasMap: Boolean(document.querySelector("[data-map]")),
  hasNav: Boolean(document.querySelector(".phone.nav, .desktop")),
}));
if (!nav.hasNav || !nav.hasMap || !/Walk|min|I'm safe|To /i.test(nav.text)) {
  failures.push("offline #/nav did not render shell: " + JSON.stringify(nav).slice(0, 400));
} else console.log("offline #/nav shell ok (tiles may be blank)");

await page.reload({ waitUntil: "domcontentloaded", timeout: 20000 });
await page.waitForSelector("[data-map], .phone.nav, .desktop", { timeout: 15000 });
console.log("offline #/nav reload ok");

await browser.close();
if (failures.length) {
  console.error("OFFLINE CHECK FAILED:\n" + failures.join("\n"));
  process.exit(1);
}
console.log("OFFLINE CHECK PASSED");
