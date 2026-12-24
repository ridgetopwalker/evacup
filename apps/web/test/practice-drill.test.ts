import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createCoreAdapter } from "../src/adapter/coreAdapter";
import { memoryPackSource } from "../src/adapter/packSource";
import { memoryStore } from "../src/adapter/storage";
import { createApp, type AppHandle } from "../src/app";
import { defaultDrillStartChoice, stepPositionAlongRoute } from "../src/practice/practiceDrill";
import { seedStoredArea } from "./area-setup";
import { geoStub } from "./area-geo-stub";

// Simplified 3-beat Practice evacuation drill (Sean, 2026-12-21):
// Start screen -> Beat 1 Practice Warning -> Beat 2 Live Practice Route -> Beat 3 Arrived Safe.

const mockCameraCalls: Array<Record<string, unknown>> = [];

vi.mock("../src/ui/map", () => ({
  mountMap: async () => ({
    destroy() {},
    setVisibility() {},
    setRoute() {},
    showPosition() {},
    easeToCenter() {},
    setPadding() {},
    setCamera(opts: Record<string, unknown>) {
      mockCameraCalls.push(opts);
    },
    onReady: (bind: (map: unknown, Marker: unknown) => void) => {
      const Marker = class {
        setLngLat() { return this; }
        addTo() { return this; }
        remove() { return this; }
      };
      bind({ on() {} }, Marker);
      return () => {};
    },
  }),
}));

const here = path.dirname(fileURLToPath(import.meta.url));
const lbDir = path.resolve(here, "../public/packs/long-beach-wa");

function longBeachAdapter() {
  const files: Record<string, Uint8Array> = {};
  for (const name of ["manifest.json", "attribution.json", "zones.json", "safe-points.json", "graph.json", "area-names.json", "routes.json"]) {
    files[name] = new Uint8Array(readFileSync(path.join(lbDir, name)));
  }
  return createCoreAdapter({ pack: memoryPackSource(files), pmtilesUrl: "packs/long-beach-wa/basemap.pmtiles", store: memoryStore() });
}

const catalog = JSON.parse(readFileSync(path.resolve(here, "../public/packs/index.json"), "utf8")) as { areas: unknown[] };

let root: HTMLElement;
let app: AppHandle | undefined;

async function open(hash: string) {
  history.replaceState(null, "", hash);
  app ??= createApp(root, longBeachAdapter(), { desktopMinWidth: 10_000, areaCatalog: catalog.areas as never });
  await app.render();
}

async function go(hash: string) {
  history.replaceState(null, "", hash);
  window.dispatchEvent(new HashChangeEvent("hashchange"));
  await app!.render();
}

const click = (selector: string) => {
  const el = root.querySelector<HTMLElement>(selector);
  expect(el, selector).toBeTruthy();
  el!.click();
};
const stage = () => root.querySelector<HTMLElement>("[data-drill-stage]")?.dataset.drillStage;
const text = (selector: string) => root.querySelector(selector)?.textContent?.trim() ?? "";

async function waitForStage(name: string) {
  await vi.waitFor(() => expect(stage()).toBe(name));
}

beforeEach(() => {
  document.body.innerHTML = "";
  localStorage.clear();
  sessionStorage.clear();
  mockCameraCalls.length = 0;
  seedStoredArea("long-beach-wa", "Long Beach, Washington");
  root = document.createElement("div");
  document.body.appendChild(root);
});

afterEach(() => {
  app?.destroy();
  app = undefined;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const DEBUG_UI = "[data-practice-tools], [data-drive-action], [data-drive-panel], [data-practice-demo], [data-use-demo-location], [data-demo-line], .drive-tools-card, .drive-panel";

describe("Simplified 3-beat Practice evacuation drill", () => {
  it("picks current location when available, else town matching area name, else first place", () => {
    const places = [
      { id: "bay-center", name: "Bay Center", coordinates: [-123.95, 46.63] as const },
      { id: "long-beach", name: "Long Beach", coordinates: [-124.05, 46.35] as const },
    ];
    expect(defaultDrillStartChoice([-124.04, 46.49], places, "Long Beach, Washington")).toBe("current");
    expect(defaultDrillStartChoice(undefined, places, "Long Beach, Washington")).toBe("long-beach");
    expect(defaultDrillStartChoice(undefined, places, "Unknown Town")).toBe("bay-center");
  });

  it("interpolates simulated marker positions along route steps", () => {
    const pos = stepPositionAlongRoute(
      {
        start: [-124.05, 46.35],
        geometry: [[-124.05, 46.35], [-124.04, 46.36], [-124.03, 46.37]],
        steps: [
          { instruction: "Head north", distanceM: 100 },
          { instruction: "Turn right", distanceM: 100 },
          { instruction: "Arrive", distanceM: 0 },
        ],
      },
      1,
    );
    expect(pos).toEqual([-124.04, 46.36]);
  });

  it("walks cleanly through Start -> Warning -> Live Practice Route (Next turn + Heading-Up/North-Up) -> Arrived Safe -> Practice again & Done", async () => {
    geoStub("denied");
    await open("#/home");
    expect(root.querySelector('.home-body a[href^="#/practice"]')).toBeTruthy();
    await go("#/practice");

    // Start screen: clean single header, compact dropdown defaulting to Long Beach, Walk/Drive toggle.
    expect(stage()).toBe("setup");
    expect(text("[data-practice-drill-banner]")).toContain("PRACTICE");
    expect(text("[data-practice-drill-banner]")).toContain("NOT A REAL ALERT");
    expect(text(".practice-drill-title")).toBe("Practice");
    expect(text(".practice-lede")).toBe("Try a practice drill. Not a real alert.");
    const select = root.querySelector<HTMLSelectElement>("[data-drill-start-select]")!;
    expect(select).toBeTruthy();
    expect(select.selectedOptions[0]?.textContent?.trim()).toBe("Long Beach");

    // Switch to Ocean Park and Drive mode on Start screen.
    const oceanParkOption = Array.from(select.options).find((o) => o.textContent?.trim() === "Ocean Park");
    expect(oceanParkOption).toBeTruthy();
    select.value = oceanParkOption!.value;
    select.dispatchEvent(new Event("change"));
    click('[data-drill-mode="drive"]');
    expect(root.querySelector('[data-drill-mode="drive"]')?.getAttribute("aria-pressed")).toBe("true");

    // Beat 1 — Practice Warning
    click("[data-drill-begin]");
    await waitForStage("warning");
    expect(text("[data-practice-drill-banner]")).toContain("NOT A REAL ALERT");
    expect(root.textContent).toContain("Tsunami Warning");
    expect(root.textContent).toContain("Drop, Cover, and Hold On");
    expect(root.textContent).toContain("Ocean Park");
    expect(root.textContent).toContain("Drive");

    // Beat 2 — Live Practice Route (mirrors real Navigation mode)
    click("[data-drill-evacuate]");
    await waitForStage("route");
    await vi.waitFor(() => expect(root.querySelector("[data-drill-turn-banner]")).toBeTruthy());
    expect(root.querySelector("[data-drill-map]")).toBeTruthy();
    expect(text("[data-drill-orientation]")).toBe("Heading up");
    expect(mockCameraCalls.some((c) => c.pitch === 50)).toBe(true);

    // Toggle North-Up and back to Heading-Up
    click("[data-drill-orientation]");
    expect(text("[data-drill-orientation]")).toBe("North up");
    expect(mockCameraCalls[mockCameraCalls.length - 1]?.pitch).toBe(0);
    expect(mockCameraCalls[mockCameraCalls.length - 1]?.bearing).toBe(0);
    click("[data-drill-orientation]");
    expect(text("[data-drill-orientation]")).toBe("Heading up");

    // Step progression via Next turn and Previous
    const meta1 = text("[data-drill-destination]");
    const total = Number(/Step 1 of (\d+)/.exec(meta1)?.[1]);
    expect(total).toBeGreaterThan(1);
    expect((root.querySelector("[data-drill-prev]") as HTMLButtonElement).disabled).toBe(true);

    click("[data-drill-next]");
    expect(text("[data-drill-destination]")).toContain("Step 2 of " + total);
    expect((root.querySelector("[data-drill-prev]") as HTMLButtonElement).disabled).toBe(false);

    click("[data-drill-prev]");
    expect(text("[data-drill-destination]")).toContain("Step 1 of " + total);

    // Advance all the way to the final step -> transitions cleanly into Beat 3 (Arrived Safe)
    for (let i = 1; i < total; i += 1) {
      click("[data-drill-next]");
    }
    expect(text("[data-drill-next]")).toBe("Finish");
    click("[data-drill-next]");
    await waitForStage("arrival");
    expect(root.textContent).toContain("You reached high ground");
    expect(text("[data-drill-arrival-dest]").length).toBeGreaterThan(0);

    // Practice again restarts cleanly at Start screen
    click("[data-drill-again]");
    await waitForStage("setup");
    expect(root.querySelector('[data-drill-mode="walk"]')?.getAttribute("aria-pressed")).toBe("true");

    // Quick path to arrival via Finish button, then Done exits cleanly to Home with zero leftover state
    click("[data-drill-begin]");
    await waitForStage("warning");
    click("[data-drill-evacuate]");
    await waitForStage("route");
    click("[data-drill-finish]");
    await waitForStage("arrival");
    click("[data-drill-done]");
    await vi.waitFor(() => expect(location.hash).toBe("#/home"));
    await vi.waitFor(() => expect(root.querySelector(".home-body")).toBeTruthy());
    expect(root.querySelector("[data-drill-stage], [data-practice-drill-banner], .practice-bar")).toBeNull();
  }, 30_000);

  it("defaults the start dropdown to My current location when inside area bounds", async () => {
    geoStub("granted", [-124.041381, 46.496743]);
    await open("#/home");
    await go("#/practice");
    await vi.waitFor(() => {
      const sel = root.querySelector<HTMLSelectElement>("[data-drill-start-select]");
      expect(sel?.value).toBe("current");
    });
    expect(root.querySelector<HTMLSelectElement>("[data-drill-start-select]")?.selectedOptions[0]?.textContent?.trim()).toBe("My current location");
  }, 30_000);

  it("Exit leaves at any beat and returns to normal Home with no practice state", async () => {
    geoStub("denied");
    await open("#/practice");
    click("[data-drill-begin]");
    await waitForStage("warning");
    click("[data-drill-exit]");
    await vi.waitFor(() => expect(location.hash).toBe("#/home"));
    await vi.waitFor(() => expect(root.querySelector(".home-body")).toBeTruthy());
    expect(root.querySelector("[data-drill-stage], .practice-bar")).toBeNull();
  });

  it("shows no debug-only tools on Home, Map, Points, More or Practice", async () => {
    geoStub("denied");
    await open("#/home");
    for (const hash of ["#/home", "#/map", "#/points", "#/more", "#/practice"]) {
      await go(hash);
      expect(root.querySelector(DEBUG_UI), hash).toBeNull();
      expect(root.textContent, hash).not.toContain("Test tools");
      expect(root.textContent, hash).not.toContain("Simulate drive");
    }
  });
});
