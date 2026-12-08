import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { DecisionRow, DecisionView } from "../src/adapter/types";
import { createApp, type AppHandle } from "../src/app";
import { AREA_STORAGE_KEY, createAreaState, type AreaState } from "../src/area/areaState";
import { homeAreaHtml } from "../src/area/areaUi";
import type { AlertState } from "../src/tabs/alertState";
import { homeTabScreen } from "../src/tabs/homeTabs";
import { geoStub } from "./area-geo-stub";
import { course, fixtureAdapter, packId } from "./area-test-pack";

// WWD-42 "We need better spacing": one even vertical rhythm on Home.
// jsdom cannot lay out, but it does resolve the cascade (and var()) from the real stylesheets.

vi.mock("../src/ui/map", () => ({
  mountMap: async () => ({ destroy() {}, setVisibility() {}, setRoute() {}, showPosition() {}, easeToCenter() {} }),
}));

const here = path.dirname(fileURLToPath(import.meta.url));
const css = ["styles.css", "app.css", "area/area.css", "testing/practiceTools.css"]
  .map((file) => readFileSync(path.resolve(here, "../src", file), "utf8"))
  .join("\n");
let style: HTMLStyleElement;

beforeAll(() => {
  style = document.createElement("style");
  style.textContent = css;
  document.head.append(style);
});
afterAll(() => style.remove());

const noAlert: AlertState = { kind: "none-fresh", fresh: true, alertId: null, eventName: "", issuerLine: "" };
const warning: AlertState = { kind: "warning", fresh: true, alertId: "w1", eventName: "Tsunami Warning", issuerLine: "NWS · 9:00 AM" };
const homeRows: DecisionRow[] = [
  { tone: "maps", icon: "download", label: "Download maps for my area", action: "download-maps" },
  { tone: "points", icon: "pin", label: "My evacuation points", href: "#/points" },
];
const downloadedRows: DecisionRow[] = [
  { tone: "maps", icon: "download", label: "Map", sublabel: "Downloaded", href: "#/map?from=home" },
  { tone: "points", icon: "pin", label: "My evacuation points", href: "#/points" },
];
const warningDecision = {
  level: "go-now", practice: false, kicker: "", headline: "", subline: "Go to high ground or inland now.", placeName: "Seaside",
  inZone: true, rows: [{ tone: "points", icon: "pin", label: "Nearest point", href: "#/points" }],
} as unknown as DecisionView;

async function areaState(): Promise<AreaState> {
  const area = createAreaState(await fixtureAdapter().getAreaPack!());
  area.select(area.options.find((x) => x.name === "Seaside")!, "chosen");
  return area;
}

function chrome(area: AreaState, extra: Partial<Parameters<typeof homeAreaHtml>[0]> = {}) {
  return { area: area.current()!, setup: area, busy: false, demo: false, located: undefined, official: false, ...extra };
}

function mount(html: string): HTMLElement {
  const root = document.createElement("div");
  root.innerHTML = html;
  document.body.append(root);
  return root;
}

const px = (value: string) => Number.parseFloat(value);

/** The rule: one gap between every Home block, no block margins, room at the bottom. */
function expectHomeRhythm(root: HTMLElement) {
  const body = root.querySelector<HTMLElement>("#stage > .body")!;
  expect(body.classList.contains("home-rhythm")).toBe(true);
  const gap = px(getComputedStyle(body).getPropertyValue("--home-gap"));
  expect(gap).toBeGreaterThanOrEqual(12);
  expect(gap).toBeLessThanOrEqual(16);
  const bodyStyle = getComputedStyle(body);
  expect(bodyStyle.display).toBe("flex");
  expect(bodyStyle.flexDirection).toBe("column");
  expect(px(bodyStyle.rowGap)).toBe(gap);
  // The last card clears the tab bar when scrolled to the bottom.
  expect(px(bodyStyle.paddingBottom)).toBeGreaterThanOrEqual(gap);
  // Equal horizontal margins.
  expect(bodyStyle.paddingLeft).toBe(bodyStyle.paddingRight);

  const shown = [...body.children].filter((el) => getComputedStyle(el).display !== "none");
  expect(shown.length).toBeGreaterThan(1);
  for (const el of shown) {
    const s = getComputedStyle(el);
    expect(`${el.className}: ${s.marginTop} ${s.marginBottom}`).toBe(`${el.className}: 0px 0px`);
  }
  expect(getComputedStyle(body.querySelector(".spacer")!).display).toBe("none");

  const area = body.querySelector<HTMLElement>(":scope > [data-home-area]");
  if (area) {
    const s = getComputedStyle(area);
    expect(s.display).toBe("flex");
    expect(s.flexDirection).toBe("column");
    expect(px(s.rowGap)).toBe(gap);
    for (const el of area.children) {
      const c = getComputedStyle(el);
      expect(`${el.className}: ${c.marginTop} ${c.marginBottom}`).toBe(`${el.className}: 0px 0px`);
    }
  }

  const stack = body.querySelector<HTMLElement>(".acc-stack")!;
  expect(px(getComputedStyle(stack).rowGap)).toBe(gap);
  for (const card of stack.querySelectorAll<HTMLElement>(".row-link")) {
    expect(px(getComputedStyle(card).minHeight)).toBeGreaterThanOrEqual(48);
    expect(getComputedStyle(card).paddingTop).toBe("16px");
  }
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("WWD-42 Home rhythm in every Home state", () => {
  it("no alert: the Use my location / Change area row never touches the Download maps card", async () => {
    const area = await areaState();
    const root = mount(homeTabScreen({ frame: false, mockPill: false }, {
      alert: noAlert, arrival: null, scenario: "safe", practice: false, homeRows,
      areaHtml: homeAreaHtml(chrome(area), "#/map"),
    }));
    expectHomeRhythm(root);
    const buttons = root.querySelector<HTMLElement>(".area-home-actions")!;
    expect(buttons.textContent).toContain("Use my location");
    // The button row is the last block of the area group, and the card stack is the next block.
    expect(buttons.parentElement!.nextElementSibling).toBe(root.querySelector(".acc-stack"));
    expect(getComputedStyle(buttons).marginBottom).toBe("0px");
    expect(getComputedStyle(root.querySelector(".acc-stack")!).marginTop).toBe("0px");
  });

  it("area suggestion (H4) card takes the same gap", async () => {
    const area = await areaState();
    const gearhart = course.at(-1)!;
    area.accept({ status: "granted", fix: { lat: gearhart[1], lon: gearhart[0], accuracyM: 5, heading: null, timestamp: 1, source: "device" } });
    area.suggestLive();
    const root = mount(homeTabScreen({ frame: false, mockPill: false }, {
      alert: noAlert, arrival: null, scenario: "safe", practice: false, homeRows,
      areaHtml: homeAreaHtml(chrome(area), "#/map"),
    }));
    expect(root.querySelector("[data-home-area] > .area-suggestion")).toBeTruthy();
    expectHomeRhythm(root);
  });

  it("official Warning takeover", async () => {
    const area = await areaState();
    const root = mount(homeTabScreen({ frame: false, mockPill: false }, {
      alert: warning, arrival: null, scenario: "go-now", practice: false, homeRows, warningDecision, areaName: "Seaside",
      areaHtml: homeAreaHtml(chrome(area, { official: true }), "#/map", true),
    }));
    expect(root.querySelector(".h-decision")).toBeTruthy();
    expectHomeRhythm(root);
    expect(getComputedStyle(root.querySelector(".go-now-rows .guidance-label")!).marginTop).toBe("0px");
  });

  it("after arrival with an inline Warning banner, in Practice", async () => {
    const area = await areaState();
    const root = mount(homeTabScreen({ frame: false, mockPill: false }, {
      alert: warning, arrival: { pointName: "Hilltop", inHazardZone: false } as never, scenario: "go-now", practice: true, homeRows,
      areaHtml: homeAreaHtml(chrome(area), "#/map"),
    }));
    expect(root.querySelector(".arrival-block")).toBeTruthy();
    expect(root.querySelector(".practice-bar")).toBeTruthy();
    expectHomeRhythm(root);
    // The Practice bar still bleeds to both edges.
    const bar = getComputedStyle(root.querySelector(".practice-bar")!);
    expect(bar.marginLeft).toBe(bar.marginRight);
  });

  it("after a download and while finding the area", async () => {
    const area = await areaState();
    for (const areaHtml of [homeAreaHtml(chrome(area), "#/map"), homeAreaHtml(chrome(area, { busy: true }), "#/map")]) {
      const root = mount(homeTabScreen({ frame: false, mockPill: false }, {
        alert: noAlert, arrival: null, scenario: "safe", practice: false, homeRows: downloadedRows, areaHtml,
      }));
      expectHomeRhythm(root);
      root.remove();
    }
  });
});

describe("WWD-42 Home rhythm in the running app", () => {
  let root: HTMLElement;
  let app: AppHandle | undefined;
  const go = async (hash: string) => {
    history.replaceState(null, "", hash);
    await app?.render();
  };

  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
  });
  afterEach(async () => {
    app?.destroy();
    app = undefined;
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("first launch after an area is picked, then no alert and the Warning takeover", async () => {
    geoStub("prompt");
    root = document.createElement("div");
    document.body.append(root);
    app = createApp(root, fixtureAdapter(), { desktopMinWidth: 10_000 });
    await go("#/home");
    expect(location.hash).toBe("#/area");
    const seaside = [...root.querySelectorAll<HTMLButtonElement>("[data-area-pick]")].find((b) => b.textContent?.includes("Seaside, Oregon"))!;
    seaside.click();
    await vi.waitFor(() => expect(root.querySelector(".home-body")).toBeTruthy());
    expectHomeRhythm(root);
    await go("#/home?scenario=go-now");
    expect(root.querySelector(".btn.go[data-start-nav]")).toBeTruthy();
    expectHomeRhythm(root);
  });

  it("test build: an empty drive toast at the top of Home adds no extra gap", async () => {
    vi.stubEnv("VITE_TEST_TOOLS", "1");
    geoStub("prompt");
    localStorage.setItem(AREA_STORAGE_KEY, JSON.stringify({ packId, kind: "town", id: "4165950", name: "Seaside", source: "chosen" }));
    root = document.createElement("div");
    document.body.append(root);
    app = createApp(root, fixtureAdapter(), { desktopMinWidth: 10_000 });
    await go("#/home");
    const toast = root.querySelector<HTMLElement>("#stage > .body > .drive-toast");
    expect(toast).toBeTruthy();
    expect(toast!.querySelector("[data-drive-stopped]")!.textContent).toBe("");
    expect(toast!.querySelector("[data-drive-alert]")!.textContent).toBe("");
    const gap = getComputedStyle(root.querySelector("#stage > .body")!).getPropertyValue("--home-gap");
    expect(getComputedStyle(toast!).marginBottom).toBe(`-${px(gap)}px`);
  });
});
