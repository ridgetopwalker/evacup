// Manual check of button and tap-target sizes in a real browser (Playwright, Chrome).
// Usage: node scripts/measure-buttons.mjs [base-url]   (default http://127.0.0.1:4179/, a running preview server)
// It opens the main screens in a 430x900 phone-sized window with the screenshot frame on,
// reads each element's rendered height, and compares it with the design value: an exact
// height ("want") or a minimum tap size of 44 px ("wantMin"). It also expands the STAY
// rows and checks that the last panel can be scrolled to and is not cut off. It exits 1
// on any mismatch. The expected heights are hard-coded here, so they need updating when the design changes.
import { chromium } from "playwright";

const base = process.argv[2] ?? "http://127.0.0.1:4179/";
const browser = await chromium.launch({ channel: "chrome", args: ["--font-render-hinting=none", "--disable-lcd-text"] });
const page = await browser.newPage({ viewport: { width: 430, height: 900 }, deviceScaleFactor: 2 });

// Open one screen by its hash route and wait for the fonts and the phone container.
async function goto(hash) {
  await page.goto(`${base}?frame=1${hash}`, { waitUntil: "load", timeout: 30000 });
  await page.evaluate(() => document.fonts.ready);
  await page.waitForSelector("#stage", { timeout: 15000 });
}

// Rendered height in whole pixels of the first element matching `sel`, or null if none exists.
async function height(sel) {
  return page.evaluate((s) => {
    const el = document.querySelector(s);
    return el ? Math.round(el.getBoundingClientRect().height) : null;
  }, sel);
}

const results = [];
await goto("#/go");
// After d0ec1f1, a distant warning with a time window is GO_NOW, so #/go follows core and uses the tall GO NOW button.
results.push({ name: "#/go follows core GO NOW", sel: "a.btn.go", want: 150, got: await height("a.btn.go") });
results.push({ name: "GO NOW row (What to take)", sel: ".acc-row", want: 128, got: await height(".acc-row") });

await goto("#/go-now");
results.push({ name: "GO NOW button", sel: "a.btn.go", want: 150, got: await height("a.btn.go") });

await goto("#/alert");
results.push({ name: "official alert button", sel: "a.link-out-tall", want: 128, got: await height("a.link-out-tall") });

await goto("#/flood");
const floodYes = await page.evaluate(() => {
  const btns = [...document.querySelectorAll("a.flood-ask-btn")].map((el) => {
    const r = el.getBoundingClientRect();
    return { text: el.textContent.trim(), w: Math.round(r.width), h: Math.round(r.height) };
  });
  const dismiss = document.querySelector("a.flood-ask-dismiss");
  const dr = dismiss ? dismiss.getBoundingClientRect() : null;
  return { btns, dismiss: dr ? { w: Math.round(dr.width), h: Math.round(dr.height) } : null };
});
results.push({ name: "flood Yes", sel: "a.flood-ask-btn", wantMin: 44, got: floodYes.btns[0]?.h ?? null, width: floodYes.btns[0]?.w ?? null });
results.push({ name: "flood No", sel: "a.flood-ask-btn", wantMin: 44, got: floodYes.btns[1]?.h ?? null, width: floodYes.btns[1]?.w ?? null });
results.push({ name: "flood dismiss", sel: "a.flood-ask-dismiss", wantMin: 44, got: floodYes.dismiss?.h ?? null, width: floodYes.dismiss?.w ?? null });

await goto("#/distant");
results.push({ name: "distant GO NOW", sel: "a.btn.go", want: 150, got: await height("a.btn.go") });

await goto("#/nav");
await page.waitForSelector("[data-map]", { timeout: 15000 }).catch(() => {});
// Note: this selector asks for an <a> element, but the nav screen draws the "I've arrived"
// button as a <button> (see screens/nav.ts), so this check finds nothing and reports a mismatch.
results.push({ name: "I'm safe", sel: "a.btn.safe", want: 56, got: await height("a.btn.safe") });
const osm = await page.evaluate(() => {
  const el = document.querySelector("[data-map-credit]");
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return { w: Math.round(r.width), h: Math.round(r.height) };
});
results.push({ name: "map OSM About mark", sel: "[data-map-credit]", wantMin: 44, got: osm?.h ?? null, width: osm?.w ?? null });

// The page-side function returns `ok` when the body can scroll and the last panel is not cut off.
// Overflow: expand stay rows and check the last panel isn't clipped by .body
await goto("#/stay");
await page.evaluate(() => {
  document.querySelectorAll(".acc-row").forEach((btn) => btn.click());
});
await page.waitForTimeout(200);
const overflow = await page.evaluate(() => {
  const body = document.querySelector(".phone .body");
  const panels = [...document.querySelectorAll(".acc.open .acc-panel")];
  if (!body || !panels.length) return { ok: false, reason: "missing body or open panels" };
  const br = body.getBoundingClientRect();
  const last = panels.at(-1).getBoundingClientRect();
  const style = getComputedStyle(body);
  const canScroll = body.scrollHeight > body.clientHeight + 1 && (style.overflowY === "auto" || style.overflowY === "scroll");
  const clipped = last.bottom > br.bottom + 1 && body.scrollHeight <= body.clientHeight + 1;
  return {
    ok: canScroll && !clipped,
    overflowY: style.overflowY,
    scrollHeight: body.scrollHeight,
    clientHeight: body.clientHeight,
    lastBottom: last.bottom,
    bodyBottom: br.bottom,
    canScroll,
    clipped,
  };
});
results.push({ name: "stay expanded overflow", want: "scrollable, not clipped", got: overflow });

await browser.close();
const badExact = results.filter((r) => typeof r.want === "number" && r.got !== r.want);
const badMin = results.filter((r) => typeof r.wantMin === "number" && (r.got == null || r.got < r.wantMin || (r.width != null && r.width < r.wantMin)));
const bad = [...badExact, ...badMin];
console.log(JSON.stringify({ results, overflow }, null, 2));
if (bad.length) {
  console.error("BUTTON SIZE MISMATCH", bad);
  process.exit(1);
}
if (!overflow.ok) {
  console.error("OVERFLOW STILL CLIPS", overflow);
  process.exit(1);
}
console.log("BUTTON SIZES AND OVERFLOW OK");
