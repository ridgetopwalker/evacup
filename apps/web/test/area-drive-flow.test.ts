import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as coreEngine from "@evacup/core";
import { haversineDistance, type LngLat } from "@evacup/core";
import { createApp, type AppHandle } from "../src/app";
import { getLastWalkRoute } from "../src/adapter/coreAdapter";
import { createBrowserCoreAdapter } from "../src/adapter/browserPack";
import { browserStore } from "../src/adapter/storage";
import { areaCopy as c } from "../src/area/areaCopy";
import { AREA_STORAGE_KEY, createAreaState, packAreas } from "../src/area/areaState";
import { homeAreaHtml, navAreaSuggestion } from "../src/area/areaUi";
import { geoStub } from "./area-geo-stub";
import { t } from "../src/i18n/en";
import { loadAlertState } from "../src/tabs/appTabs";
import { saveArrival } from "../src/tabs/arrival";
import { createDriveFeeder } from "../src/testing/driveFeeder";
import { createFakeGeolocation, fakePosition } from "../src/testing/fakeGeolocation";
import { alertFixtures, areaFixture, course, fixtureAdapter, outside, packId } from "./area-test-pack";

const map = vi.hoisted(() => ({
  position: vi.fn(),
  center: vi.fn(),
  replace: vi.fn(),
}));
vi.mock("../src/ui/map", () => ({
  mountMap: async () => ({ destroy() {}, setVisibility() {}, setRoute: map.replace, showPosition: map.position, easeToCenter: map.center }),
}));

let root: HTMLElement;
let app: AppHandle | undefined;
const firstPoint = course[0]!;
const gearhart = course.at(-1)!;
const storedArea = () => JSON.parse(localStorage.getItem(AREA_STORAGE_KEY) ?? "null");
const text = (selector: string) => root.querySelector(selector)?.textContent?.trim();
const click = (selector: string) => {
  const node = root.querySelector<HTMLElement>(selector);
  expect(node, selector).toBeTruthy();
  node!.click();
};
const search = (value: string) => {
  const input = root.querySelector<HTMLInputElement>("[data-area-search]")!;
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
};
const advance = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function chooseSeaside() {
  const select = [...root.querySelectorAll<HTMLButtonElement>("[data-area-pick]")]
    .find((row) => row.textContent?.includes("Seaside, Oregon"));
  expect(select).toBeTruthy();
  select!.click();
}

async function savePoint(name: string) {
  click("[data-add-point]");
  const form = root.querySelector<HTMLFormElement>("#add-point-form")!;
  form.querySelector("input")!.value = name;
  form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  await vi.waitFor(() => expect(text("[data-points-list]")).toContain(name));
}

async function go(hash: string) {
  history.replaceState(null, "", hash);
  await app?.render();
}

async function open(hash: string, core = fixtureAdapter()) {
  root = document.createElement("div");
  document.body.appendChild(root);
  app = createApp(root, core, { desktopMinWidth: 10_000 });
  await go(hash);
}

function preselect(source: "chosen" | "detected" = "chosen") {
  localStorage.setItem(AREA_STORAGE_KEY, JSON.stringify({ packId, kind: "town", id: "4165950", name: "Seaside", source }));
}

function noCoordinates(value: string, points: readonly LngLat[]) {
  expect(value).not.toMatch(/(?:^|[?&\s]|%26|%3[fF])(?:lat|lon|lng)(?:=|%3[dD])/i);
  for (const point of points) {
    for (const coordinate of point) {
      for (let precision = 2; precision <= 6; precision += 1) {
        expect(value).not.toContain(coordinate.toFixed(precision));
      }
    }
  }
}

function noCoordinateStorage(points: readonly LngLat[]) {
  noCoordinates(JSON.stringify(Object.entries(localStorage)), points);
  noCoordinates(JSON.stringify(Object.entries(sessionStorage)), points);
}

function captureTransport(respond?: (url: string) => Response) {
  const calls: Array<{ url: string; body?: string; headers?: string }> = [];
  const stringify = (body: unknown) => {
    if (typeof body === "string" || body instanceof URLSearchParams) return String(body);
    if (ArrayBuffer.isView(body)) return new TextDecoder().decode(body as Uint8Array);
    if (body instanceof FormData) return JSON.stringify([...body.entries()]);
    return JSON.stringify(body);
  };
  const record = (url: unknown, body?: unknown, headers?: HeadersInit) => calls.push({
    url: String(url), body: stringify(body), headers: headers && stringify([...new Headers(headers)]),
  });
  const fetch = vi.fn(async (input: URL | string | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    record(url, init?.body ?? (input instanceof Request && input.body ? await input.clone().text() : undefined),
      init?.headers ?? (input instanceof Request ? input.headers : undefined));
    if (!respond) throw new Error("Unexpected fetch");
    return respond(url);
  });
  vi.stubGlobal("fetch", fetch);
  const beacon = vi.fn((url: string | URL, data?: unknown) => { record(url, data); return true; });
  vi.stubGlobal("navigator", new Proxy(navigator, { get: (target, key) => key === "sendBeacon" ? beacon : Reflect.get(target, key, target) }));
  const open = XMLHttpRequest.prototype.open;
  const urls = new WeakMap<XMLHttpRequest, string>();
  vi.spyOn(XMLHttpRequest.prototype, "open").mockImplementation(function (this: XMLHttpRequest, method, url) {
    urls.set(this, String(url));
    open.call(this, method, url, true);
  });
  vi.spyOn(XMLHttpRequest.prototype, "setRequestHeader").mockImplementation(function (this: XMLHttpRequest, name, value) {
    record(urls.get(this), undefined, [[name, value]]);
  });
  vi.spyOn(XMLHttpRequest.prototype, "send").mockImplementation(function (this: XMLHttpRequest, body) {
    record(urls.get(this), body);
  });
  if (typeof WebSocket !== "undefined") {
    vi.stubGlobal("WebSocket", class { constructor(url: string) { record(url); } send(body: unknown) { record("WebSocket", body); } });
  }
  if (typeof EventSource !== "undefined") {
    vi.stubGlobal("EventSource", class { constructor(url: string) { record(url); } });
  }
  const logs = (["log", "debug", "warn", "error", "info"] as const)
    .map((level) => vi.spyOn(console, level).mockImplementation(() => {}));
  return { calls, logs };
}

beforeEach(() => {
  app = undefined;
  document.body.innerHTML = "";
  localStorage.clear();
  sessionStorage.clear();
  map.position.mockClear();
  map.center.mockClear();
});

afterEach(async () => {
  app?.destroy();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await flush();
});

describe("required picker, Home, Map and routing", () => {
  it("requires first-run choice, holds system Back, and requests GPS only on a tap", async () => {
    const geo = geoStub("prompt");
    await open("#/nav?scenario=safe&start=1");
    expect(location.hash).toBe("#/area");
    expect(text("h1")).toBe(c.C1);
    expect(root.querySelector(".area-back, [data-area-action=close], .tab-bar")).toBeNull();
    expect(text(".area-intro")).toBe(c.C2);
    expect(text(".area-note")).toBe(c.C4);
    expect(root.textContent).toContain(c.C18);
    expect(storedArea()).toBeNull();
    expect(geo.read).not.toHaveBeenCalled();
    expect(geo.watch).not.toHaveBeenCalled();
    const pop = new Promise((resolve) => window.addEventListener("popstate", resolve, { once: true }));
    history.back();
    await pop;
    expect(location.hash).toContain("#/area");
    expect(text("h1")).toBe(c.C1);
    click("[data-area-action=read]");
    await vi.waitFor(() => expect(text("[data-area-action=read]")).toBe(c.C5));
    expect(root.querySelector("[role=searchbox]")).toBeTruthy();
    expect(root.querySelector("[data-area-pick]")).toBeTruthy();
    geo.permission("granted");
    geo.answer(firstPoint);
    await vi.waitFor(() => expect(text(".area-home-row")).toContain(c.C34));
    expect(storedArea()).toEqual({ name: "Seaside", id: "4165950", kind: "town", packId, source: "detected" });
    expect(location.hash).toMatch(/^#\/home/);
    expect(geo.watch).not.toHaveBeenCalled();
    noCoordinateStorage(course);
  });

  it.each([
    ["denied", c.C6], ["unavailable", c.C8], ["timeout", c.C10], ["outside", c.C12],
  ] as const)("renders the %s reason with a working retry", async (reason, title) => {
    const geo = geoStub("prompt");
    await open("#/home");
    click("[data-area-action=read]");
    if (reason === "outside") geo.answer(outside);
    else geo.fail(({ denied: 1, unavailable: 2, timeout: 3 })[reason]);
    await vi.waitFor(() => expect(text(".area-reason strong")).toBe(title));
    expect(root.querySelector(".area-back")).toBeNull();
    expect(text("[data-area-action=read]")).toBe(reason === "outside" ? c.C16 : c.C15);
    if (reason === "denied") {
      click("[data-area-action=instructions]");
      expect(text("dialog h2")).toBe(c.C26);
      expect(text("dialog p")).toBe("EvacUp doesn't send your location anywhere. It's checked on this device.");
      expect(document.activeElement).toBe(root.querySelector("dialog h2[tabindex='-1']"));
      expect(text("dialog [data-area-action=read]")).toBe(c.C15);
      expect(root.querySelector("dialog")?.scrollTop).toBe(0);
      document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      expect(root.querySelector("dialog")).toBeNull();
      expect(document.activeElement).toBe(root.querySelector("[data-area-action=instructions]"));
      click("[data-area-action=instructions]");
      click("dialog [data-area-action=close-instructions]");
      expect(root.querySelector("dialog")).toBeNull();
    }
    click("[data-area-action=read]");
    geo.answer(firstPoint);
    await vi.waitFor(() => expect(storedArea()?.source).toBe("detected"));
    expect(geo.read).toHaveBeenCalledTimes(2);
  });

  it("matches accent-insensitive names, highlights, clears, and chooses with no GPS", async () => {
    const geo = geoStub("prompt");
    await open("#/area");
    const status = root.querySelector("[data-area-search-status]");
    expect(status?.getAttribute("role")).toBe("status");
    expect(status?.getAttribute("aria-live")).toBe("polite");
    expect(text(".area-list-title")).toBe(c.C19);
    expect(root.textContent).toContain("County area · no town within 15 miles on EvacUp's map");
    search("gEAr");
    expect(text(".area-list-title")).toBe("1 match");
    expect(status?.textContent).toBe("1 match");
    expect(root.querySelector("[data-area-search-status]")).toBe(status);
    expect(text("mark")).toBe("Géar");
    expect(root.querySelectorAll("[data-area-pick]")).toHaveLength(1);
    search("<unmapped>");
    expect(text(".area-empty strong")).toBe('No supported area matches "<unmapped>"');
    expect(status?.textContent).toContain('No supported area matches "<unmapped>"');
    expect(root.querySelector("[data-area-search-status]")).toBe(status);
    click(".area-empty [data-area-action=clear]");
    expect((root.querySelector("[role=searchbox]") as HTMLInputElement).value).toBe("");
    chooseSeaside();
    await vi.waitFor(() => expect(text(".area-home-row")).toContain(c.C35));
    expect(storedArea().source).toBe("chosen");
    expect(geo.read).not.toHaveBeenCalled();
    await go("#/map");
    expect(text(".area-chip")).toContain(c.C35);
    expect(root.querySelector("[data-area-action=locate]")?.getAttribute("aria-label")).toBe(c.C3);
    click(".area-chip");
    await vi.waitFor(() => expect(text(".area-current-tag")).toBe(c.C21));
    expect(root.querySelector(".area-back")?.getAttribute("href")).toBe("#/map");
  });

  it("does not call GPS on stored-area load, tab changes, or after time passes with prompt permission", async () => {
    const geo = geoStub("prompt");
    preselect();
    await open("#/home");
    await go("#/map");
    await go("#/points");
    await go("#/start");
    await go("#/area");
    await flush();
    expect(geo.read).not.toHaveBeenCalled();
    expect(geo.watch).not.toHaveBeenCalled();
    await go("#/nav?scenario=safe&start=1");
    expect(geo.watch).toHaveBeenCalledTimes(1);
  });

  it("keeps the Home detection row inactive and lets a user choose while a fix is pending", async () => {
    const geo = geoStub("granted");
    preselect();
    await open("#/home");
    await vi.waitFor(() => expect(text(".area-home-row")).toContain(c.C5));
    expect(root.querySelector(".area-home-row")?.getAttribute("aria-disabled")).toBe("true");
    expect(root.querySelector(".area-home-row")?.getAttribute("href")).toBeNull();
    expect(text("[data-area-action=open]")).toBe(c.C33);
    click("[data-area-action=open]");
    await vi.waitFor(() => expect(text("h1")).toBe(c.C1));
    chooseSeaside();
    geo.answer(gearhart);
    await vi.waitFor(() => expect(text(".area-home-row")).toContain(c.C35));
    expect(storedArea().name).toBe("Seaside");
  });

  it("allows browsing a manually chosen pack after an outside fix without offering a route", async () => {
    geoStub("granted", outside);
    await open("#/area");
    click("[data-area-action=read]");
    await vi.waitFor(() => expect(text(".area-reason strong")).toBe(c.C12));
    chooseSeaside();
    await vi.waitFor(() => expect(location.hash).toBe("#/home"));
    await go("#/map");
    expect(root.querySelector("[data-map-screen]")).toBeTruthy();
    await go("#/nav?scenario=safe&start=1");
    expect(root.querySelector(".route-view")?.getAttribute("data-outside-area")).toBe("1");
    expect(root.querySelector("[data-outside-notice]")?.hasAttribute("hidden")).toBe(false);
    expect(root.querySelector("[data-no-route-chip]")).toBeNull();
  });

  it("uses a granted-only read for Map detection and recenters only when Locate is tapped", async () => {
    const geo = geoStub("granted");
    preselect("detected");
    await open("#/map");
    await vi.waitFor(() => expect(text(".area-chip")).toBe(c.C5));
    expect(root.querySelector("[data-area-action=locate]")).toBeNull();
    geo.answer(firstPoint);
    await vi.waitFor(() => expect(text(".area-chip")).toContain(c.C34));
    expect(map.position).toHaveBeenLastCalledWith(firstPoint);
    expect(map.center).not.toHaveBeenCalled();
    click("[data-area-action=locate]");
    expect(map.center).toHaveBeenCalledExactlyOnceWith(firstPoint);
    expect(geo.watch).not.toHaveBeenCalled();
  });

  it.each([
    ["#/home", "[data-area-action=read]"],
    ["#/map", "[data-area-action=locate]"],
  ])("suggests a different area after one explicit tap on %s", async (hash, control) => {
    const geo = geoStub("prompt");
    preselect();
    await open(hash);
    click(control);
    geo.answer(gearhart);
    await vi.waitFor(() => expect(text("[data-area-action=switch]")).toBe("Switch to Géarhart"));
    expect(location.hash).toBe(hash);
    expect(geo.read).toHaveBeenCalledTimes(1);
    expect(storedArea().name).toBe("Seaside");
    click("[data-area-action=switch]");
    expect(storedArea().name).toBe("Géarhart");
  });

  it("shows a previously kept suggestion after Try again and leaves the picker open", async () => {
    const geo = geoStub("prompt");
    preselect();
    await open("#/home");
    click("[data-area-action=read]");
    geo.answer(gearhart);
    await vi.waitFor(() => expect(text("[data-area-action=keep]")).toBe("Keep Seaside"));
    click("[data-area-action=keep]");
    click("[data-area-action=read]");
    geo.fail(2);
    await vi.waitFor(() => expect(text(".area-reason strong")).toBe(c.C8));
    expect(root.querySelector(".area-back")?.getAttribute("href")).toBe("#/home");
    click("[data-area-action=read]");
    geo.answer(gearhart);
    await vi.waitFor(() => expect(text("[data-area-picker-suggestion] [data-area-action=switch]")).toBe("Switch to Géarhart"));
    expect(location.hash).toMatch(/^#\/area/);
    expect(storedArea().name).toBe("Seaside");
    click("[data-area-action=switch]");
    await vi.waitFor(() => expect(location.hash).toBe("#/home"));
    expect(storedArea().name).toBe("Géarhart");
  });

  describe.each(["#/home?scenario=go-now", "#/go-now", "#/map?scenario=go-now"])("Warning at %s", (hash) => {
    it.each(["timeout", "unavailable", "outside"])("stays on screen after a silent %s", async (failure) => {
      vi.useFakeTimers();
      const geo = geoStub("granted");
      preselect();
      await open(hash);
      expect(geo.read).toHaveBeenCalledTimes(1);
      const warning = hash.includes("/map") ? ".tab-map" : "[data-warning-kicker]";
      const goNow = hash.includes("/map") ? ".gonow-bar" : ".btn.go[data-start-nav]";
      expect(root.querySelector(warning)).toBeTruthy();
      expect(root.querySelector(goNow)).toBeTruthy();
      if (failure === "timeout") await advance(15_000);
      else if (failure === "outside") geo.answer(outside);
      else geo.fail(2);
      await advance();
      expect(location.hash).toBe(hash);
      expect(root.querySelector(warning)).toBeTruthy();
      expect(root.querySelector(goNow)).toBeTruthy();
      expect(root.querySelector(".area-picker")).toBeNull();
    });
  });

  it("still opens the picker with Back on an explicit Warning location failure", async () => {
    const geo = geoStub("prompt");
    preselect();
    await open("#/home?scenario=go-now");
    click("[data-area-action=read]");
    geo.fail(2);
    await vi.waitFor(() => expect(text(".area-reason strong")).toBe(c.C8));
    expect(root.querySelector(".area-back")?.getAttribute("href")).toBe("#/home?scenario=go-now");
  });

  it("uses the ordinary area row when arrival matches the active Warning", async () => {
    const adapter = fixtureAdapter();
    const alert = await loadAlertState(adapter, "go-now", false);
    saveArrival({ pointId: "end", pointName: "Hilltop", alertKind: alert.kind, warningId: alert.alertId, inHazardZone: false });
    geoStub("prompt");
    preselect("detected");
    await open("#/home?scenario=go-now", adapter);
    expect(root.querySelector("[data-home-arrival=alert]")).toBeTruthy();
    expect(text(".area-home-row")).toContain(c.C34);
    expect(root.querySelector(".area-warning-source")).toBeNull();
  });

  it.each([
    ["Got it", "missing"],
    ["50 m", "missing"],
    ["Details", "missing"],
    ["Got it", "prompt"],
  ] as const)("keeps receiving fixes after %s when permission reports %s", async (action, permission) => {
    const geo = geoStub(permission);
    const adapter = fixtureAdapter();
    const route = vi.spyOn(adapter, "getRoute");
    preselect();
    await open("#/nav?scenario=safe&start=1", adapter);
    expect(geo.watch).toHaveBeenCalledTimes(1);
    expect(geo.liveWatches()).toBe(1);
    const firstView = root.querySelector(".route-view");
    geo.stream(firstPoint);
    await vi.waitFor(() => expect(route).toHaveBeenLastCalledWith("safe", firstPoint));
    await vi.waitFor(() => expect(root.querySelector(".route-view")).not.toBe(firstView));
    const view = root.querySelector(".route-view");
    expect(root.querySelector("[data-start-card]")).toBeTruthy();
    if (action === "Got it") {
      click("[data-start-card-gotit]");
    } else if (action === "50 m") {
      geo.stream(firstPoint);
      geo.stream(course[1]!);
    } else {
      click("[data-details-link]");
      await vi.waitFor(() => expect(root.querySelector(".details-header .back")).toBeTruthy());
      expect(geo.liveWatches()).toBe(1);
      click(".details-header .back");
    }
    await vi.waitFor(() => {
      expect(root.querySelector(".route-view")).toBeTruthy();
      expect(root.querySelector(".route-view")).not.toBe(view);
      if (action !== "Details") expect(root.querySelector("[data-start-card]")).toBeNull();
    });
    const fixes = vi.fn();
    root.querySelector(".route-view")!.addEventListener("evacup:nav-fix", fixes);
    geo.stream(course[2]!);
    expect(fixes).toHaveBeenCalledTimes(1);
    expect(fixes.mock.calls[0]?.[0].detail).toMatchObject({ lon: course[2]![0], lat: course[2]![1] });
    expect(geo.watch).toHaveBeenCalledTimes(1);
    expect(geo.liveWatches()).toBe(1);
    expect(geo.read).not.toHaveBeenCalled();
    app?.destroy();
    app = undefined;
    expect(geo.clearWatch).toHaveBeenCalledExactlyOnceWith(1);
    expect(geo.liveWatches()).toBe(0);
  });

  it("passes the fix to nearest and navigation, even with another area selected", async () => {
    const geo = geoStub("granted", firstPoint);
    const adapter = fixtureAdapter();
    const route = vi.spyOn(adapter, "getRoute");
    const nearest = vi.spyOn(adapter, "getNearestPoint");
    await open("#/area", adapter);
    click('[data-area-pick="1"]');
    await vi.waitFor(() => expect(text(".area-home-row")).toContain("Géarhart"));
    await go("#/start");
    expect(nearest).toHaveBeenCalledWith(firstPoint);
    await go("#/nav?scenario=safe&start=1");
    expect(route).toHaveBeenCalledWith("safe", firstPoint);
    expect(getLastWalkRoute()?.coordinates[0]).toEqual(firstPoint);
    expect(storedArea().name).toBe("Géarhart");
    expect(geo.watch).toHaveBeenCalledTimes(1);
    expect((await adapter.getRoute("safe", outside)).outsideArea).toBe(true);
    expect(await adapter.getNearestPoint(outside)).toBeUndefined();
  });

  it("keeps a different-area suggestion during official alerts and Keep suppresses it for the session", async () => {
    const geo = geoStub("granted", gearhart);
    preselect("detected");
    await open("#/home?scenario=go-now");
    await vi.waitFor(() => expect(geo.read).toHaveBeenCalled());
    expect(root.querySelector(".area-suggestion")).toBeNull();
    await go("#/map?scenario=go-now");
    await vi.waitFor(() => expect(text(".area-suggestion")).toContain("You seem to be near Géarhart, Oregon."));
    expect(text(".area-suggestion")).toContain("You seem to be near Géarhart, Oregon. Your map and points are still for Seaside.");
    expect(storedArea().name).toBe("Seaside");
    geo.setAutomatic(firstPoint);
    await go("#/home?scenario=go-now");
    expect(text(".area-warning-source")).toBe(c.C37);
    expect(text(".area-suggestion")).toContain("Switch to Géarhart");
    click("[data-area-action=keep]");
    expect(root.querySelector(".area-suggestion")).toBeNull();
    geo.setAutomatic(gearhart);
    await go("#/map?scenario=go-now");
    await go("#/home?scenario=go-now");
    expect(root.querySelector(".area-suggestion")).toBeNull();
    expect(storedArea().name).toBe("Seaside");
  });

  it("shows only the official nav information toast and keeps the original destination", async () => {
    const geo = geoStub("granted", firstPoint);
    preselect();
    await open("#/nav?scenario=go-now");
    const before = getLastWalkRoute();
    const status = root.querySelector("[data-area-nav-info]");
    expect(status?.textContent).toBe("");
    expect(status?.getAttribute("role")).toBe("status");
    geo.stream(course[3]!);
    geo.stream(course[3]!);
    expect(text(".nav-area-toast")).toBe("You're now near Géarhart, Oregon. Directions continue to Hilltop. You can change the area after you stop. Follow official instructions.");
    expect(root.querySelector("[data-area-nav-info]")).toBe(status);
    expect(root.querySelector("[data-area-action=switch]")).toBeNull();
    expect(getLastWalkRoute()).toBe(before);
    expect(storedArea().name).toBe("Seaside");
  });

  it("switches to a retained device suggestion after losing GPS during an official alert", async () => {
    vi.stubEnv("VITE_TEST_TOOLS", undefined);
    const geo = geoStub("granted", gearhart);
    preselect("detected");
    await open("#/home?scenario=stay");
    await go("#/map?scenario=stay");
    await vi.waitFor(() => expect(text("[data-area-action=switch]")).toBe("Switch to Géarhart"));
    geo.setAutomatic(undefined);
    await go("#/home?scenario=stay");
    geo.fail(2);
    await vi.waitFor(() => expect(text(".area-home-row")).toContain("Seaside"));
    expect(root.querySelector("[data-official-alert-banner]")).toBeTruthy();
    expect(root.querySelector("[data-practice-demo]")).toBeNull();
    click("[data-area-action=switch]");
    await vi.waitFor(() => expect(text(".area-home-row")).toContain(c.C34));
    expect(storedArea()).toMatchObject({ name: "Géarhart", source: "detected" });
  });

  it("uses county when no town is within 15 miles and preserves the manifest-region fallback", async () => {
    const remote: LngLat = [course[0]![0], 46.22];
    const pack = (await fixtureAdapter().getAreaPack!());
    const area = createAreaState(pack);
    const fix = { lat: remote[1], lon: remote[0], accuracyM: 5, timestamp: 1, heading: null, source: "device" as const };
    area.accept({ status: "granted", fix });
    expect(area.live()?.display).toBe("Clatsop County, Oregon");
    const fallback = { ...pack, names: undefined, region: "Old pack manifest region" };
    expect(packAreas(fallback)[0]?.display).toBe(fallback.region);
    const plain = createAreaState(fallback);
    plain.accept({ status: "granted", fix });
    expect(plain.live()?.display).toBe(fallback.region);
  });

  it("uses C36 for a demo source in both ordinary Home and the Warning takeover", async () => {
    const area = createAreaState(await fixtureAdapter().getAreaPack!());
    area.select(area.options.find((x) => x.name === "Seaside")!, "demo");
    const options = { area: area.current()!, setup: area, busy: false, demo: true, located: undefined, official: true };
    expect(homeAreaHtml(options, "#/map")).toContain(c.C36);
    expect(homeAreaHtml(options, "#/map", true)).toContain(c.C36);
    expect(navAreaSuggestion(options, "Hilltop")).toBe("");
  });
});

describe("custom point locations", () => {
  it("saves the granted device fix only with the point and sends no coordinates", async () => {
    const geo = geoStub("granted", gearhart);
    const transport = captureTransport();
    const adapter = fixtureAdapter(undefined, browserStore());
    preselect();
    await open("#/points", adapter);
    await savePoint("Meeting place");
    const point = (await adapter.listPoints()).find(({ name }) => name === "Meeting place");
    expect(point?.location).toEqual(gearhart);
    const key = "evacup.points.custom.v1";
    expect(JSON.parse(localStorage.getItem(key)!)).toEqual([expect.objectContaining({ name: "Meeting place", location: gearhart })]);
    noCoordinates(JSON.stringify(Object.entries(localStorage).filter(([name]) => name !== key)), course);
    noCoordinates(JSON.stringify(Object.entries(sessionStorage)), course);
    noCoordinates(location.href, course);
    expect(transport.calls).toEqual([]);
    for (const log of transport.logs) expect(log).not.toHaveBeenCalled();
    expect(geo.watch).not.toHaveBeenCalled();
    expect(text("[data-points-list]")).not.toContain(t("pointNoLocation"));
  });

  it.each(["prompt", "denied", "unsupported", "missing"] as const)("saves without a location or GPS request when permission is %s", async (permission) => {
    const geo = geoStub(permission);
    const adapter = fixtureAdapter();
    preselect();
    await open("#/points", adapter);
    await savePoint("Meeting place");
    const point = (await adapter.listPoints()).find(({ name }) => name === "Meeting place");
    expect(point?.location).toBeUndefined();
    expect(text("[data-points-list]")).toContain(t("pointNoLocation"));
    await go(`#/map?focus=${point!.id}&from=points`);
    expect(text("[data-map-point-card]")).toContain(t("pointNoLocation"));
    expect(root.querySelector("[data-point-go]")).toBeNull();
    click("[data-point-card-close]");
    expect(root.querySelector("[data-map-point-card]")).toBeNull();
    expect(geo.read).not.toHaveBeenCalled();
    expect(geo.watch).not.toHaveBeenCalled();
  });

});

describe("Practice and privacy", () => {
  it.each(["0", "1"])("never renders debug-only test tools (build flag %s), even with a stale demo flag", async (flag) => {
    // Sean, 2026-12-20: remove all the debug-only system. The tools are gone from every build.
    vi.stubEnv("VITE_TEST_TOOLS", flag);
    preselect();
    sessionStorage.setItem("evacup.nav.demoLocation.v1", "1");
    await open("#/practice?practice=1");
    expect(root.textContent).not.toContain("Test tools");
    expect(root.textContent).not.toContain("Simulate drive");
    expect(root.querySelector("[data-practice-tools], [data-drive-action], .drive-tools-card")).toBeNull();
    expect(root.querySelector("[data-drill-stage=setup]")).toBeTruthy();
    await go("#/nav?scenario=safe&practice=1");
    expect(root.querySelector("[data-use-demo-location], [data-demo-line], [data-drive-panel]")).toBeNull();
  });





  it("does not put any fix in URLs, request bodies, storage or logs through first launch, switch, nav and alert fixtures", async () => {
    vi.stubEnv("VITE_TEST_TOOLS", "1");
    const geo = geoStub("prompt", firstPoint);
    const { files, manifest } = areaFixture();
    const { publicKey, privateKey } = await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"]);
    const signature = await crypto.subtle.sign("Ed25519", privateKey, Uint8Array.from(coreEngine.packSignaturePayload(manifest)));
    const signed = { ...manifest, signature: { ...manifest.signature, value: Buffer.from(signature).toString("base64") } };
    files["manifest.json"] = new TextEncoder().encode(JSON.stringify(signed));
    vi.spyOn(coreEngine, "loadTrustedPackKeys").mockResolvedValue(new Map([[manifest.signature.keyId, publicKey]]));
    const transport = captureTransport((url) => {
      const path = new URL(url, location.href).pathname.split("/").at(-1)!;
      const file = files[path];
      const asset = {
        "index.json": JSON.stringify({ bundledDir: "packs/fixture/" }),
        "warning.xml": alertFixtures.warningXml,
        "advisory.xml": alertFixtures.advisoryXml,
        "exercise.xml": alertFixtures.exerciseXml,
        "flash-flood-warning.xml": alertFixtures.flashFloodXml,
      }[path];
      return new Response(file ? Uint8Array.from(file) : asset, { status: file || asset ? 200 : 404 });
    });
    const adapter = await createBrowserCoreAdapter();
    await open("#/home", adapter);
    click("[data-area-action=read]");
    await vi.waitFor(() => expect(storedArea()?.source).toBe("detected"));
    geo.permission("granted");
    geo.setAutomatic(gearhart);
    await go("#/map");
    await go("#/home");
    await vi.waitFor(() => expect(text(".area-suggestion")).toContain("Géarhart"));
    click("[data-area-action=switch]");
    expect(storedArea().name).toBe("Géarhart");
    geo.permission("prompt");
    await go("#/points");
    await savePoint("Test point");
    expect((await adapter.listPoints()).find(({ name }) => name === "Test point")?.location).toBeUndefined();
    geo.permission("granted");
    geo.setAutomatic(firstPoint);
    await go("#/map?practice=1");
    await vi.waitFor(() => expect(map.position).toHaveBeenLastCalledWith(firstPoint));
    await go("#/nav?scenario=safe&practice=1&start=1");
    expect(getLastWalkRoute()?.coordinates[0]).toEqual(firstPoint);
    const beforeDrive = transport.calls.length;
    expect(transport.calls).toHaveLength(beforeDrive);
    expect(transport.calls.filter(({ url }) => url.includes("/alerts/")).map(({ url }) => new URL(url, location.href).pathname))
      .toEqual(["/packs/alerts/warning.xml", "/packs/alerts/advisory.xml", "/packs/alerts/exercise.xml", "/packs/alerts/flash-flood-warning.xml"]);
    expect(transport.calls.some(({ url }) => url.endsWith("/area-names.json"))).toBe(true);
    for (const { url, body, headers } of transport.calls) noCoordinates(decodeURIComponent(url + (body ?? "") + (headers ?? "")), course);
    for (const log of transport.logs) expect(log).not.toHaveBeenCalled();
    noCoordinateStorage(course);
  });
});

describe("deterministic road drives", () => {
  it("accounts for time at both speeds when changing speed between ticks", async () => {
    vi.useFakeTimers();
    const positions = vi.fn();
    const drive = createDriveFeeder(course, positions);
    drive.setSpeed(15);
    drive.start();
    await advance(400);
    drive.setSpeed(55);
    await advance(600);
    const expected = (15 * 0.4 + 55 * 0.6) * 0.44704;
    expect(drive.progress().meters).toBeCloseTo(expected, 6);
    const position = positions.mock.lastCall?.[0].coords;
    expect(haversineDistance(firstPoint, [position.longitude, position.latitude])).toBeCloseTo(expected, 6);
    drive.stop();
  });


  it("keeps a clean route through reproducible ±8 m GPS noise at 10 m accuracy", async () => {
    vi.useFakeTimers();
    const adapter = fixtureAdapter();
    await adapter.getRoute("safe", firstPoint);
    const route = getLastWalkRoute()!;
    const tracker = coreEngine.createRouteProgressTracker(route);
    let seed = 42;
    const samples: ReturnType<typeof tracker.update>[] = [];
    const feeder = createDriveFeeder(route.coordinates, (position) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const metres = seed / 0x100000000 * 16 - 8;
      samples.push(tracker.update({ lat: position.coords.latitude + metres / 111_195,
        lon: position.coords.longitude, accuracyM: 10 }));
    });
    feeder.setSpeed(30);
    feeder.start();
    await advance(400_000);
    expect(samples.length).toBeGreaterThan(200);
    expect(samples.every((sample) => !sample.offRoute)).toBe(true);
    expect(samples.at(-1)?.arrived).toBe(true);
  });

  it("the fake geolocation shim gives reads and watches the same fix and clears watchers", async () => {
    const fake = createFakeGeolocation(fakePosition(firstPoint, 0));
    const reader = vi.fn();
    const watcher = vi.fn();
    fake.geolocation.getCurrentPosition(reader);
    const id = fake.geolocation.watchPosition(watcher);
    await Promise.resolve();
    expect(reader.mock.calls[0]?.[0]).toEqual(watcher.mock.calls[0]?.[0]);
    const last = fakePosition(gearhart, 1000);
    fake.move(last);
    expect(watcher).toHaveBeenLastCalledWith(last);
    fake.geolocation.clearWatch(id);
    fake.move(fakePosition(firstPoint, 2000));
    expect(watcher).toHaveBeenCalledTimes(2);
  });
});
