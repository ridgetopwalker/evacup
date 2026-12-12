import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp, type AppHandle } from "../src/app";
import { AREA_STORAGE_KEY } from "../src/area/areaState";
import { navCopy } from "../src/nav/navCopy";
import { noticeCopy } from "../src/nav/navNotices";
import { CoreNavProgress } from "../src/nav/navProgress";
import { geoStub } from "./area-geo-stub";
import { course, fixtureAdapter, packId } from "./area-test-pack";

// WWD-42: the nav compass during a real-app Simulate drive (Practice test tools on).

const map = vi.hoisted(() => ({
  bearing: vi.fn(),
  pitch: vi.fn(),
  center: vi.fn(),
  source: { setData: vi.fn() },
  enableReady: false,
}));
vi.mock("../src/ui/map", () => ({
  mountMap: async () => ({
    destroy() {}, setVisibility() {}, setRoute() {}, showPosition() {},
    setBearing: map.bearing, setPitch: map.pitch, easeToCenter: map.center,
    onReady: map.enableReady ? (bind: (map: unknown, Marker: unknown) => (() => void) | undefined) => bind({
      on: vi.fn(), off: vi.fn(), addSource: vi.fn(), addLayer: vi.fn(), getSource: () => map.source,
    }, class {
      setLngLat() { return this; }
      setRotation() { return this; }
      addTo() { return this; }
      remove() {}
    }) : undefined,
  }),
}));

let root: HTMLElement;
let app: AppHandle | undefined;
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const click = (selector: string) => {
  const node = root.querySelector<HTMLElement>(selector);
  expect(node, selector).toBeTruthy();
  node!.click();
};
const recenter = () => root.querySelector<HTMLButtonElement>("[data-recenter]")!;
const pan = () => {
  const target = root.querySelector("[data-map]")!;
  for (const [type, clientX] of [["pointerdown", 0], ["pointermove", 25], ["pointerup", 25]] as const) {
    target.dispatchEvent(Object.assign(new Event(type, { bubbles: true }), { clientX, clientY: 0, pointerId: 1 }));
  }
};

function mountApp() {
  localStorage.setItem(AREA_STORAGE_KEY, JSON.stringify({ packId, kind: "town", id: "4165950", name: "Seaside", source: "chosen" }));
  root = document.createElement("div");
  document.body.appendChild(root);
  app = createApp(root, fixtureAdapter(), { desktopMinWidth: 10_000 });
}

async function go(hash: string) {
  history.replaceState(null, "", hash);
  await app?.render();
}

beforeEach(() => {
  document.body.innerHTML = "";
  localStorage.clear();
  sessionStorage.clear();
  map.bearing.mockClear();
  map.pitch.mockClear();
  map.center.mockClear();
  map.source.setData.mockClear();
  map.enableReady = false;
});

afterEach(async () => {
  app?.destroy();
  app = undefined;
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  delete (globalThis as { DeviceOrientationEvent?: unknown }).DeviceOrientationEvent;
  await flush();
});

describe("WWD-42 compass in the app during Simulate drive", () => {
  it("shows one demo location line in the app slot when test tools are enabled", async () => {
    vi.stubEnv("MODE", "production");
    vi.stubEnv("VITE_TEST_TOOLS", "1");
    geoStub("granted", course[0]!);
    mountApp();
    await go("#/nav?scenario=safe&practice=1");
    click("[data-use-demo-location]");
    expect(root.querySelectorAll("[data-demo-line]")).toHaveLength(1);
    await app?.render();
    const line = root.querySelector<HTMLElement>("[data-practice-demo] [data-demo-line]");
    expect(line?.textContent).toBe(noticeCopy.demoActive);
    expect(line?.hidden).toBe(false);
  });

  it("turns heading up on the simulated course without orientation, and Stop returns to north up", async () => {
    vi.stubEnv("VITE_TEST_TOOLS", "1");
    const requestPermission = vi.fn(async () => "granted");
    (globalThis as { DeviceOrientationEvent?: unknown }).DeviceOrientationEvent = Object.assign(class extends Event {}, { requestPermission });
    const orientationListeners = vi.fn();
    const add = window.addEventListener.bind(window);
    vi.spyOn(window, "addEventListener").mockImplementation(((type: string, ...rest: unknown[]) => {
      if (type === "deviceorientation") orientationListeners(type);
      return (add as (...args: unknown[]) => void)(type, ...rest);
    }) as typeof window.addEventListener);
    geoStub("granted", course[0]!);
    mountApp();
    await go("#/nav?scenario=safe&practice=1");
    await go("#/practice?practice=1");
    vi.useFakeTimers();
    click("[data-drive-action=start]");
    await vi.waitFor(() => expect(root.querySelector(".drive-panel-compact")).toBeTruthy());
    await go("#/nav?scenario=safe&practice=1");
    expect(root.querySelector("[data-drive-panel]")?.getAttribute("data-state")).toBe("running");
    await vi.waitFor(() => expect(root.querySelector("[data-compass-toggle]")).toBeTruthy());
    expect(root.querySelector("[data-demo-line]")?.textContent?.trim()).toBe(noticeCopy.demoActive);
    const compass = () => root.querySelector<HTMLButtonElement>("[data-compass-toggle]")!;
    await vi.waitFor(() => expect(compass().getAttribute("aria-label")).toBe(navCopy.compassNorth));
    expect(compass().hidden).toBe(false);

    expect(root.querySelector("[data-start-card]")).toBeTruthy();
    const firstButton = compass();
    compass().click();
    await vi.advanceTimersByTimeAsync(0);
    expect(compass().getAttribute("aria-pressed")).toBe("true");
    expect(compass().getAttribute("aria-label")).toBe(navCopy.compassHeading);
    // After 50 m the start card closes and the nav screen re-renders: heading up stays on.
    await vi.waitFor(async () => {
      await vi.advanceTimersByTimeAsync(1000);
      expect(root.querySelector("[data-start-card]")).toBeNull();
    });
    expect(compass()).not.toBe(firstButton);
    expect(compass().getAttribute("aria-pressed")).toBe("true");
    expect(compass().getAttribute("aria-label")).toBe(navCopy.compassHeading);
    // The fixture course starts due north (bearing 0), then turns east: drive until it turns.
    for (let s = 0; s < 120 && !map.bearing.mock.calls.some(([b]) => b !== 0); s += 1) await vi.advanceTimersByTimeAsync(1000);
    const turned = map.bearing.mock.calls.find(([b]) => b !== 0)?.[0] as number;
    expect(turned).toBeGreaterThan(80);
    expect(turned).toBeLessThan(100);
    expect(root.querySelector("[data-drive-panel]")?.getAttribute("data-state")).toBe("running");
    expect(compass().getAttribute("aria-pressed")).toBe("true");
    expect(requestPermission).not.toHaveBeenCalled();
    expect(orientationListeners).not.toHaveBeenCalled();

    // Pause keeps the bearing.
    click("[data-drive-action=pause]");
    const held = map.bearing.mock.calls.at(-1)?.[0];
    await vi.advanceTimersByTimeAsync(3000);
    expect(map.bearing.mock.calls.at(-1)?.[0]).toBe(held);
    expect(compass().getAttribute("aria-pressed")).toBe("true");

    click("[data-drive-action=stop]");
    expect(map.bearing).toHaveBeenLastCalledWith(0);
    expect(map.pitch).toHaveBeenLastCalledWith(0);
    expect(compass().getAttribute("aria-pressed")).toBe("false");
    expect(compass().getAttribute("aria-label")).toBe(navCopy.compassNorth);
  });
});

describe("Practice navigation in non-test builds", () => {
  it.each([
    { layout: "phone", suffix: "" },
    { layout: "desktop", suffix: "&desktop=1" },
  ])("keeps the Practice banner and onward links on $layout without demo tools", async ({ layout, suffix }) => {
    vi.stubEnv("MODE", "production");
    vi.stubEnv("VITE_TEST_TOOLS", "0");
    geoStub("granted", course[0]!);
    mountApp();
    await go(`#/nav?practice=1${suffix}`);

    expect(root.querySelector(`#stage.${layout} .practice-bar strong`)?.textContent).toBe("PRACTICE");
    expect(root.querySelector("[data-practice-demo], [data-demo-line], [data-use-demo-location]")).toBeNull();
    const about = root.querySelector("[data-map-credit]")?.getAttribute("href");
    expect(about).toBe(`#/about?from=nav&practice=1${suffix}`);

    if (layout === "phone") {
      const details = root.querySelector("[data-details-link]")?.getAttribute("href");
      expect(details).toBe("#/details?practice=1");
      await go(details!);
      expect(root.querySelector("[data-dest-change]")?.getAttribute("href")).toBe("#/choose?practice=1&from=details");
    }

    await go(about!);
    expect(root.querySelector(".header .back")?.getAttribute("href")).toBe(`#/nav?practice=1${suffix}`);
  });
});

describe("WWD-49 follow in the app", () => {
  it("passes route data from the app and keeps north-up follow and Recenter through a re-render", async () => {
    vi.stubEnv("VITE_TEST_TOOLS", "0");
    const geo = geoStub("granted", course[0]!);
    const progress = vi.spyOn(CoreNavProgress.prototype, "getProgress");
    mountApp();
    await go("#/nav");
    geo.stream(course[0]!);
    const inputs = progress.mock.calls.map(([input]) => input).filter((input) => input.position);
    expect(inputs[0]!.steps.length).toBeGreaterThan(0);
    expect(inputs[0]!.routeGeometry.length).toBeGreaterThan(1);
    expect(map.center).toHaveBeenCalled();
    await app?.render();
    expect(recenter().hidden).toBe(true);
    map.center.mockClear();
    geo.stream(course[0]!);
    expect(map.center).toHaveBeenCalled();
    pan();
    await app?.render();
    expect(recenter().hidden).toBe(false);
    map.center.mockClear();
    geo.stream(course[0]!);
    expect(map.center).not.toHaveBeenCalled();
  });

  it("uses one Practice nav camera so a pan stops drive follow and Recenter resumes it", async () => {
    vi.stubEnv("VITE_TEST_TOOLS", "1");
    map.enableReady = true;
    geoStub("granted", course[0]!);
    mountApp();
    await go("#/nav?practice=1");
    await go("#/practice?practice=1");
    vi.useFakeTimers();
    click("[data-drive-action=start]");
    await vi.waitFor(() => expect(root.querySelector(".drive-panel-compact")).toBeTruthy());
    await go("#/nav?practice=1");
    await vi.advanceTimersByTimeAsync(0);
    expect(map.center).toHaveBeenCalled();
    expect(recenter().hidden).toBe(true);
    pan();
    expect(recenter().hidden).toBe(false);
    map.center.mockClear();
    map.source.setData.mockClear();
    await vi.advanceTimersByTimeAsync(1000);
    expect(map.source.setData).toHaveBeenCalled();
    expect(map.center).not.toHaveBeenCalled();
    recenter().click();
    expect(recenter().hidden).toBe(true);
    expect(map.center).toHaveBeenCalledTimes(1);
    map.center.mockClear();
    await vi.advanceTimersByTimeAsync(1000);
    expect(map.center).toHaveBeenCalledTimes(1);
  });
});
