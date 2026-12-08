import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp, type AppHandle } from "../src/app";
import { AREA_STORAGE_KEY } from "../src/area/areaState";
import { navCopy } from "../src/nav/navCopy";
import { noticeCopy } from "../src/nav/navNotices";
import { geoStub } from "./area-geo-stub";
import { course, fixtureAdapter, packId } from "./area-test-pack";

// WWD-42: the nav compass during a real-app Simulate drive (Practice test tools on).

const map = vi.hoisted(() => ({
  bearing: vi.fn(),
  pitch: vi.fn(),
  center: vi.fn(),
}));
vi.mock("../src/ui/map", () => ({
  mountMap: async () => ({
    destroy() {}, setVisibility() {}, setRoute() {}, showPosition() {},
    setBearing: map.bearing, setPitch: map.pitch, easeToCenter: map.center,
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
    localStorage.setItem(AREA_STORAGE_KEY, JSON.stringify({ packId, kind: "town", id: "4165950", name: "Seaside", source: "chosen" }));
    root = document.createElement("div");
    document.body.appendChild(root);
    app = createApp(root, fixtureAdapter(), { desktopMinWidth: 10_000 });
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
