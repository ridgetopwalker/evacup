import { chromium } from "playwright";

const base = process.argv[2] ?? "http://127.0.0.1:4179/";
const browser = await chromium.launch({ channel: "chrome", args: ["--font-render-hinting=none", "--disable-lcd-text"] });
const page = await browser.newPage({ viewport: { width: 430, height: 900 }, deviceScaleFactor: 2 });

async function goto(hash) {
  await page.goto(`${base}?frame=1${hash}`, { waitUntil: "load", timeout: 30000 });
  await page.evaluate(() => document.fonts.ready);
  await page.waitForSelector("#stage", { timeout: 15000 });
}

async function height(sel) {
  return page.evaluate((s) => {
    const el = document.querySelector(s);
    return el ? Math.round(el.getBoundingClientRect().height) : null;
  }, sel);
}

const results = [];
await goto("#/go");
results.push({ name: "GO to high ground", sel: "a.btn-row, .btn.primary.btn-row", want: 128, got: await height("a.btn-row") });
results.push({ name: "GO row (What to take)", sel: ".acc-row", want: 128, got: await height(".acc-row") });

await goto("#/go-now");
results.push({ name: "GO NOW button", sel: "a.btn.go", want: 150, got: await height("a.btn.go") });

await goto("#/alert");
results.push({ name: "official alert button", sel: "a.link-out-tall", want: 128, got: await height("a.link-out-tall") });

await goto("#/nav");
await page.waitForSelector("[data-map]", { timeout: 15000 }).catch(() => {});
results.push({ name: "I'm safe", sel: "a.btn.safe", want: 56, got: await height("a.btn.safe") });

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
const bad = results.filter((r) => typeof r.want === "number" && r.got !== r.want);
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
