import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createMockAdapter } from "../src/adapter/mockAdapter";
import { memoryStore } from "../src/adapter/storage";
import { navPhoneScreen } from "../src/screens/nav";
import { tabBarHtml } from "../src/tabs/shellChrome";

const source = readFileSync("scripts/measure-buttons.mjs", "utf8");
const run = new Function("chromium", "process", "console", `return (async () => {
${source.replace('import { chromium } from "playwright";', "")}
})();`);

beforeEach(() => Object.defineProperty(document, "fonts", { configurable: true, value: { ready: Promise.resolve() } }));
afterEach(() => Reflect.deleteProperty(document, "fonts"));

async function measure(lastBottom: number) {
  const core = createMockAdapter(memoryStore());
  const nav = navPhoneScreen(await core.getRoute("go-now"), { frame: false, mockPill: false });
  const report = vi.fn();
  const page = {
    async goto(url: string) {
      document.body.innerHTML = url.endsWith("#/nav") ? nav : /#\/(go-now|stay)$/.test(url)
        ? '<div class="phone"><div class="body" style="overflow-y:auto"><div class="acc open"><div class="acc-panel"></div></div></div></div>'
        : url.endsWith("#/go") ? tabBarHtml("home", "go", false) : "";
      const goTab = document.querySelector('[data-tab="gonow"]');
      if (goTab) goTab.getBoundingClientRect = () => new DOMRect(0, 0, 80, 64);
      const arrived = document.querySelector("[data-arrived]");
      if (arrived) arrived.getBoundingClientRect = () => new DOMRect(0, 0, 80, 64);
      const body = document.querySelector<HTMLElement>(".body");
      if (!body) return;
      Object.defineProperties(body, {
        clientHeight: { value: 100 }, clientTop: { value: 0 }, scrollHeight: { value: 200 },
        scrollTop: { get: () => scroll, set: (value: number) => { scroll = Math.max(0, Math.min(value, 100)); } },
      });
      let scroll = 0;
      body.getBoundingClientRect = () => new DOMRect(0, 0, 100, 100);
      document.querySelector(".acc-panel")!.getBoundingClientRect = () => new DOMRect(0, 75 - scroll, 100, lastBottom - 75);
    },
    waitForSelector: async () => undefined,
    waitForTimeout: async () => undefined,
    evaluate: async (fn: (arg?: unknown) => unknown, arg?: unknown) => fn(arg),
  };
  const browser = { newPage: async () => page, close: async () => undefined };
  await run({ launch: async () => browser }, { argv: [], exit: vi.fn() }, { log: report, error: vi.fn() });
  return JSON.parse(report.mock.calls[0]?.[0]);
}

it("measures the rendered arrived button", async () => {
  const { results } = await measure(200);
  expect(results).toContainEqual({ name: "arrived button", sel: "button[data-arrived]", want: 64, got: 64 });
});

it("measures the GO NOW tab on the go route", async () => {
  const { results } = await measure(200);
  expect(results).toContainEqual({ name: "#/go GO NOW tab", sel: '[data-tab="gonow"]', wantMin: 64, got: 64 });
});

it("detects clipping that remains after the expanded panel is scrolled into view", async () => {
  expect((await measure(200)).overflow).toMatchObject({ ok: true, canScroll: true, clipped: false });
  expect((await measure(220)).overflow).toMatchObject({ ok: false, canScroll: true, clipped: true });
});
