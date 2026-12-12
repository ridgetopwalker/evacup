// Headless screenshots of each app screen, optionally next to the matching approved mockup.
// Usage: node scripts/screenshots.mjs <appBaseUrl> [outDir]
// Env:
//   EVACUP_SCREENSHOT_DIR  output directory (default: ./screenshots, or argv[3])
//   EVACUP_MOCKUP_DIR      approved mockup HTML directory; if unset, mockup shots
//                          and side-by-side comparison are skipped
import { chromium } from "playwright";
import { readFileSync, mkdirSync } from "fs";
import { join, resolve } from "path";
import { pathToFileURL } from "url";

const appBase = process.argv[2] ?? "http://127.0.0.1:4179/";
const outDir = resolve(process.env.EVACUP_SCREENSHOT_DIR ?? process.argv[3] ?? "screenshots");
const mockDirRaw = (process.env.EVACUP_MOCKUP_DIR ?? "").trim();
const mockDir = mockDirRaw ? resolve(mockDirRaw) : null;
mkdirSync(outDir, { recursive: true });
if (mockDir) {
  console.log("mockup comparison enabled:", mockDir);
} else {
  console.log("EVACUP_MOCKUP_DIR unset; skipping mockup shots and side-by-side comparison");
}

const screens = [
  { id: "01-home", mock: "01-home.html", app: "#/home", w: 390, h: 844 },
  { id: "02a-go", mock: "02a-go.html", app: "#/go", w: 390, h: 844 },
  { id: "02-go-now", mock: "02-go-now.html", app: "#/go-now", w: 390, h: 844 },
  { id: "03-nav", mock: "03-nav.html", app: "#/nav", w: 390, h: 844 },
  { id: "03b-nav-desktop", mock: "03b-nav-desktop.html", app: "#/nav?desktop=1", w: 1280, h: 800 },
  { id: "04-stay", mock: "04-stay.html", app: "#/stay", w: 390, h: 844 },
  { id: "05-alert-detail", mock: "05-alert-detail.html", app: "#/alert", w: 390, h: 844 },
  { id: "06-practice", mock: "06-practice.html", app: "#/practice", w: 390, h: 844 },
  { id: "07-points", mock: "07-points.html", app: "#/points", w: 390, h: 844 },
  { id: "08-maps-settings", mock: "08-maps-settings.html", app: "#/maps", w: 390, h: 844 },
  { id: "09-flood-ask", mock: "", app: "#/flood", w: 390, h: 844 },
  { id: "10-flood-yes", mock: "", app: "#/flood?lowLying=yes", w: 390, h: 844 },
  { id: "11-flood-no", mock: "", app: "#/flood?lowLying=no", w: 390, h: 844 },
  { id: "12-distant-go-now", mock: "", app: "#/distant", w: 390, h: 844 },
  { id: "15-no-data", mock: "", app: "#/no-data", w: 390, h: 844 },
  { id: "16-flood-gps-low-lying", mock: "", app: "#/flood?demo=low-lying", w: 390, h: 844 },
  { id: "17-flood-gps-not-low-lying", mock: "", app: "#/flood?demo=not-low-lying", w: 390, h: 844 },
  { id: "18-about", mock: "", app: "#/about", w: 390, h: 844 },
];

const browser = await chromium.launch({ channel: "chrome", args: ["--font-render-hinting=none", "--disable-lcd-text"] });

/**
 * Capture the stage at twice the requested viewport resolution, with fresh page state.
 * A navigation shot allows extra time for the browser map renderer to paint.
 */
async function shot(url, w, h, path, waitMap) {
  const page = await browser.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: 2 });
  await page.goto(url, { waitUntil: "load" });
  await page.evaluate(() => document.fonts.ready);
  if (waitMap) {
    await page.waitForSelector('[data-map][data-map-ready="1"]', { timeout: 20000 }).catch(() => console.log("map not ready:", url));
    await page.waitForTimeout(2500);
  }
  await page.waitForTimeout(200);
  const el = await page.$("#stage");
  if (!el) throw new Error("no #stage in " + url);
  await el.screenshot({ path, type: "png" });
  await page.close();
}

// Use identical viewport sizes for each pair so differences reflect layout rather than viewport size.
for (const s of screens) {
  const appUrl = `${appBase}?frame=1${s.app}`;
  const isMap = s.id.includes("nav");
  if (mockDir && s.mock) {
    await shot(pathToFileURL(join(mockDir, s.mock)).href, s.w, s.h, join(outDir, `${s.id}-mockup.png`), false);
  }
  await shot(appUrl, s.w, s.h, join(outDir, `${s.id}-app.png`), isMap);
  console.log("shot", s.id);
}

// Extra states used in the review package.
{
  // Expand the Home tab accordions at #/stay before capturing the Stay preview.
  const stayUrl = `${appBase}?frame=1#/stay`;
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
  await page.goto(stayUrl, { waitUntil: "load" });
  await page.evaluate(() => document.fonts.ready);
  await page.evaluate(() => document.querySelectorAll(".acc-row").forEach((b) => b.click()));
  await page.waitForTimeout(300);
  const el = await page.$("#stage");
  await el.screenshot({ path: join(outDir, "04-stay-expanded-app.png"), type: "png" });
  await page.close();
  console.log("shot 04-stay-expanded");
}
{
  const url = `${appBase}?frame=1#/nav`;
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
  await page.goto(url, { waitUntil: "load" });
  await page.evaluate(() => document.fonts.ready);
  // The navigation sheet is captured over the rendered map.
  await page.waitForSelector('[data-map][data-map-ready="1"]', { timeout: 20000 }).catch(() => {});
  await page.waitForTimeout(1500);
  await page.click("[data-sheet-toggle]");
  await page.waitForTimeout(300);
  const el = await page.$("#stage");
  await el.screenshot({ path: join(outDir, "03-nav-sheet-open-app.png"), type: "png" });
  await page.close();
  console.log("shot 03-nav-sheet-open");
}
{
  // Exercise the practice layout without the phone-frame query.
  const url = `${appBase}#/go-now?practice=1`;
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
  await page.goto(url, { waitUntil: "load" });
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(200);
  const el = await page.$("#stage") ?? page;
  await (await page.$("#stage")).screenshot({ path: join(outDir, "extra-go-now-practice-noframe-app.png"), type: "png" });
  await page.close();
  console.log("shot extra-go-now-practice-noframe");
}

{
  const url = `${appBase}?frame=1#/about`;
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
  await page.goto(url, { waitUntil: "load" });
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(200);
  await page.evaluate(() => {
    // Credits below the fold need the inner content region scrolled to its end.
    const body = document.querySelector(".credits-body") || document.querySelector(".phone .body");
    if (body) body.scrollTop = body.scrollHeight;
  });
  await page.waitForTimeout(200);
  await (await page.$("#stage")).screenshot({ path: join(outDir, "18b-about-bottom-app.png"), type: "png" });
  await page.close();
  console.log("shot 18b-about-bottom");
}
{
  const url = `${appBase}?frame=1#/alert`;
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
  await page.goto(url, { waitUntil: "load" });
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(200);
  await page.evaluate(() => {
    const el = document.querySelector("[data-official-alert]");
    el?.scrollIntoView({ block: "start" });
  });
  await page.waitForTimeout(200);
  await (await page.$("#stage")).screenshot({ path: join(outDir, "13-alert-detail-official-text-app.png"), type: "png" });
  await page.close();
  console.log("shot 13-alert-detail-official-text");
}
{
  const url = `${appBase}?frame=1#/alert?scenario=no-data`;
  // The no-data scenario query depends on the target app's test-build setting.
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
  await page.goto(url, { waitUntil: "load" });
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(200);
  await (await page.$("#stage")).screenshot({ path: join(outDir, "14-alert-detail-no-data-app.png"), type: "png" });
  await page.close();
  console.log("shot 14-alert-detail-no-data");
}

// Side-by-side composites (mockup | app) rendered in an HTML page.
if (mockDir) {
  const comp = await browser.newPage({ deviceScaleFactor: 1 });
  for (const s of screens.filter((s) => s.mock)) {
    // Inline both captures so the comparison page can render without fetching the images.
    const m = readFileSync(join(outDir, `${s.id}-mockup.png`)).toString("base64");
    const a = readFileSync(join(outDir, `${s.id}-app.png`)).toString("base64");
    await comp.setViewportSize({ width: s.w * 2 + 60, height: s.h + 70 });
    await comp.setContent(`<body style="margin:0;background:#e8eef2;font-family:Inter,sans-serif;color:#0b2c4b">
    <div style="display:flex;gap:20px;padding:10px 20px 20px">
      <div><div style="font:700 20px sans-serif;padding:6px 0">Mockup · ${s.id}</div><img src="data:image/png;base64,${m}" width="${s.w}" height="${s.h}"></div>
      <div><div style="font:700 20px sans-serif;padding:6px 0">App (feature/m0-ui) · ${s.id}</div><img src="data:image/png;base64,${a}" width="${s.w}" height="${s.h}"></div>
    </div></body>`);
    await comp.screenshot({ path: join(outDir, `${s.id}-side-by-side.png`), fullPage: true });
  }
  await comp.close();
} else {
  console.log("skipped side-by-side composites");
}
await browser.close();
console.log("done");
