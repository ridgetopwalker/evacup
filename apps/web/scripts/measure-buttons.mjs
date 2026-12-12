// Manual check of button and tap-target sizes in a real browser (Playwright, Chrome).
// Usage: node scripts/measure-buttons.mjs [base-url]   (default http://127.0.0.1:4179/, a running preview server)
// It opens the main screens in a 430x900 phone-sized window with the screenshot frame on,
// reads each element's rendered height, and compares it with the design value: an exact
// height ("want") or a minimum tap size of 44 px ("wantMin"). It also expands the guidance
// rows and checks that the last panel can be scrolled to and is not cut off. It exits 1
// on any mismatch. The expected heights are hard-coded here, so they need updating when the design changes.
import { chromium } from "playwright";

const base = process.argv[2] ?? "http://127.0.0.1:4179/";
const browser = await chromium.launch({ channel: "chrome", args: ["--font-render-hinting=none", "--disable-lcd-text"] });
const page = await browser.newPage({ viewport: { width: 430, height: 900 }, deviceScaleFactor: 2 });

// Open one screen by its hash route and wait for the fonts and the phone container.
async function goto(hash) {
  const url = new URL(base);
  url.searchParams.set("frame", "1");
  // The measurement parameter only forces a real page load between hash routes.
  url.searchParams.set("measurement", hash.slice(2));
  url.hash = hash;
  await page.goto(url.href, { waitUntil: "load", timeout: 30000 });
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
// #/go shows Home with a distant notice and the GO NOW tab. The 150 px
// GO NOW button is available on the Warning takeover at #/go-now.
const goTab = '[data-tab="gonow"]';
results.push({ name: "#/go GO NOW tab", sel: goTab, wantMin: 64, got: await height(goTab) });

await goto("#/go-now");
results.push({ name: "GO NOW button", sel: "a.btn.go", want: 150, got: await height("a.btn.go") });
results.push({ name: "GO NOW row (What to take)", sel: ".acc-row", want: 128, got: await height(".acc-row") });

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
await page.evaluate(() => document.querySelector("[data-start-card-gotit]")?.click());
const arrivedButton = "button[data-arrived]";
await page.waitForSelector(arrivedButton, { timeout: 15000 }).catch(() => {});
results.push({ name: "arrived button", sel: arrivedButton, want: 64, got: await height(arrivedButton) });
const osm = await page.evaluate(() => {
  const el = document.querySelector("[data-map-credit]");
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return { w: Math.round(r.width), h: Math.round(r.height) };
});
results.push({ name: "map OSM About mark", sel: "[data-map-credit]", wantMin: 44, got: osm?.h ?? null, width: osm?.w ?? null });

// Expand the Warning guidance rows and check that scrolling can reveal the whole last panel.
await goto("#/go-now");
await page.evaluate(() => {
  document.querySelectorAll(".acc-row").forEach((btn) => btn.click());
});
await page.waitForTimeout(200);
const overflow = await page.evaluate(() => {
  const body = document.querySelector(".phone .body");
  const panels = body?.querySelectorAll(".acc.open .acc-panel");
  const last = panels?.[panels.length - 1];
  if (!body || !last) return { ok: false, reason: "missing body or open panels" };
  const br = body.getBoundingClientRect();
  const bodyTop = br.top + body.clientTop;
  const bodyBottom = bodyTop + body.clientHeight;
  const style = getComputedStyle(body);
  const canScroll = body.scrollHeight > body.clientHeight + 1 && (style.overflowY === "auto" || style.overflowY === "scroll");
  body.scrollTop = 0;
  const lastTop = last.getBoundingClientRect().top;
  body.scrollTop = body.scrollHeight;
  const lastBottom = last.getBoundingClientRect().bottom;
  const clipped = lastTop < bodyTop - 1 || lastBottom > bodyBottom + 1;
  return {
    ok: canScroll && !clipped,
    overflowY: style.overflowY,
    scrollHeight: body.scrollHeight,
    clientHeight: body.clientHeight,
    lastTop,
    bodyTop,
    lastBottom,
    bodyBottom,
    canScroll,
    clipped,
  };
});
results.push({ name: "expanded guidance overflow", want: "scrollable, not clipped", got: overflow });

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
