import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as coreEngine from "@evacup/core";
import { haversineDistance, type LngLat } from "@evacup/core";
import { createApp, type AppHandle } from "../src/app";
import { getLastWalkRoute } from "../src/adapter/coreAdapter";
import { createBrowserCoreAdapter } from "../src/adapter/browserPack";
import { areaCopy as c } from "../src/area/areaCopy";
import { AREA_STORAGE_KEY, createAreaState, packAreas } from "../src/area/areaState";
import { homeAreaHtml, areaSuggestionHtml } from "../src/area/areaUi";
import { geoStub } from "./area-geo-stub";
import type { NavFixDetail } from "../src/nav/liveNav";
import { fillCopy, navCopy } from "../src/nav/navCopy";
import { maneuverBannerText } from "../src/nav/navProgress";
import { noticeCopy } from "../src/nav/navNotices";
import { driveCopy as d } from "../src/testing/driveCopy";
import { createDriveFeeder } from "../src/testing/driveFeeder";
import { practiceRoadLoop } from "../src/testing/driveRoads";
import { createFakeGeolocation, fakePosition } from "../src/testing/fakeGeolocation";
import { alertFixtures, areaFixture, areaBounds, course, fixtureAdapter, graph, outside, packId, places } from "./area-test-pack";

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
  const calls: Array<{ url: string; body?: string }> = [];
  const stringify = (body: unknown) => {
    if (typeof body === "string" || body instanceof URLSearchParams) return String(body);
    if (ArrayBuffer.isView(body)) return new TextDecoder().decode(body as Uint8Array);
    if (body instanceof FormData) return JSON.stringify([...body.entries()]);
    return JSON.stringify(body);
  };
  const record = (url: unknown, body?: unknown) => calls.push({ url: String(url), body: stringify(body) });
  const fetch = vi.fn(async (input: URL | string | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    record(url, init?.body ?? (input instanceof Request && input.body ? await input.clone().text() : undefined));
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
      expect(document.activeElement?.textContent).toBe(c.C15);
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
    expect(text(".area-list-title")).toBe(c.C19);
    expect(root.textContent).toContain("County area · no town within 15 miles on EvacUp's map");
    search("gEAr");
    expect(text(".area-list-title")).toBe("1 match");
    expect(text("mark")).toBe("Géar");
    expect(root.querySelectorAll("[data-area-pick]")).toHaveLength(1);
    search("<unmapped>");
    expect(text(".area-empty strong")).toBe('No supported area matches "<unmapped>"');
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
    geo.stream(course[3]!);
    geo.stream(course[3]!);
    expect(text(".nav-area-toast")).toBe("You're now near Géarhart, Oregon. Directions continue to Hilltop. You can change the area after you stop. Follow official instructions.");
    expect(root.querySelector("[data-area-action=switch]")).toBeNull();
    expect(getLastWalkRoute()).toBe(before);
    expect(storedArea().name).toBe("Seaside");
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
    expect(areaSuggestionHtml(options, "nav", "Hilltop")).toBe("");
  });
});

describe("Practice and privacy", () => {
  it("never renders test tools when the build flag is off, even with a stale Practice flag", async () => {
    vi.stubEnv("VITE_TEST_TOOLS", "0");
    preselect();
    sessionStorage.setItem("evacup.nav.demoLocation.v1", "1");
    await open("#/practice?practice=1");
    expect(root.textContent).not.toContain(d.C47);
    await go("#/nav?scenario=safe&practice=1");
    expect(root.querySelector("[data-use-demo-location], [data-demo-line]")).toBeNull();
  });

  it("stops for any official alert, announces it assertively, and does not prompt for real GPS", async () => {
    vi.stubEnv("VITE_TEST_TOOLS", "1");
    const geo = geoStub("prompt");
    preselect();
    await open("#/practice?scenario=stay");
    expect(root.querySelectorAll(".drive-tools-row[aria-disabled=true]")).toHaveLength(2);
    expect(text(".drive-tools-alert")).toBe(d.C52);
    expect(root.querySelector<HTMLButtonElement>("[data-drive-action=start]")?.disabled).toBe(true);
    expect(root.querySelector(".practice-body .btn.primary")?.getAttribute("href")).toBe("#/home?scenario=stay&practice=1");
    await go("#/practice");
    click("[data-drive-action=start]");
    await vi.waitFor(() => expect(text("[data-demo-line]")).toBe(noticeCopy.demoActive));
    await vi.waitFor(() => expect(location.hash).toBe("#/map?practice=1"));
    await go("#/map?scenario=stay&practice=1");
    expect(text(".drive-toast")).toBe(d.C66);
    expect(root.querySelector(".drive-toast")?.getAttribute("aria-live")).toBe("assertive");
    expect(root.querySelector("[data-demo-line],.drive-panel")).toBeNull();
    expect(sessionStorage.getItem("evacup.nav.demoLocation.v1")).toBeNull();
    expect(geo.read).not.toHaveBeenCalled();
    expect(geo.watch).not.toHaveBeenCalled();
  });

  it("keeps the demo position after Stop, manages pause and resume, and clears when Practice ends", async () => {
    vi.stubEnv("VITE_TEST_TOOLS", "1");
    preselect();
    await open("#/practice");
    click("[data-drive-action=demo]");
    await vi.waitFor(() => expect(text("[data-demo-line]")).toBe(noticeCopy.demoActive));
    vi.useFakeTimers();
    click("[data-drive-action=start]");
    await vi.waitFor(() => expect(root.querySelector(".drive-panel")).toBeTruthy());
    await advance(3000);
    click("[data-area-action=locate]");
    const lastPoint = map.center.mock.calls.at(-1)?.[0];
    click("[data-drive-action=pause]");
    expect(root.querySelector("[data-drive-action=resume]")).toBeTruthy();
    click("[data-drive-action=resume]");
    expect(root.querySelector("[data-drive-action=pause]")).toBeTruthy();
    Object.defineProperty(document, "hidden", { configurable: true, value: true });
    try {
      document.dispatchEvent(new Event("visibilitychange"));
      expect(root.querySelector("[data-drive-action=resume]")).toBeTruthy();
    } finally {
      Reflect.deleteProperty(document, "hidden");
    }
    click("[data-drive-action=stop]");
    expect(text(".drive-toast")).toBe(d.C65);
    expect(text("[data-demo-line]")).toBe(noticeCopy.demoActive);
    const start = (await fixtureAdapter().getDefaultLocation());
    const roads = practiceRoadLoop(graph, start, await fixtureAdapter().getAreaPack!());
    expect(lastPoint).not.toEqual(roads[0]);
    await advance(8000);
    click("[data-area-action=locate]");
    expect(map.center).toHaveBeenLastCalledWith(lastPoint);
    click("[data-drive-action=close]");
    expect(root.querySelector(".drive-panel")).toBeNull();
    expect(text("[data-demo-line]")).toBe(noticeCopy.demoActive);
    await go("#/home");
    expect(root.querySelector("[data-demo-line]")).toBeNull();
    expect(sessionStorage.getItem("evacup.nav.demoLocation.v1")).toBeNull();
    noCoordinateStorage(course);
  });

  it("renders the compact controls during desktop Practice navigation and receives a simulated nav fix", async () => {
    vi.stubEnv("VITE_TEST_TOOLS", "1");
    geoStub("granted", firstPoint);
    preselect();
    await open("#/nav?scenario=safe&practice=1&desktop=1");
    expect(root.querySelector(".desktop[data-nav-route]")).toBeTruthy();
    await go("#/practice?practice=1");
    click("[data-drive-action=start]");
    await vi.waitFor(() => expect(root.querySelector(".drive-panel-compact")).toBeTruthy());
    await go("#/nav?scenario=safe&practice=1&desktop=1");
    expect(root.querySelector(".desktop .drive-panel-compact")).toBeTruthy();
    expect(text("[data-demo-line]")).toBe(noticeCopy.demoActive);
    await vi.waitFor(() => expect(text("[data-desktop-turn]")).toContain("Road 2"));
  });

  it("does not put any fix in URLs, request bodies, storage or logs through first launch, switch, drive, nav and alert fixtures", async () => {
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
    await go("#/points");
    click("[data-add-point]");
    const form = root.querySelector<HTMLFormElement>("#add-point-form")!;
    form.querySelector("input")!.value = "Test point";
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(root.textContent).toContain("Test point"));
    expect((await adapter.listPoints()).find(({ name }) => name === "Test point")?.location).toBeUndefined();
    geo.setAutomatic(firstPoint);
    await go("#/map?practice=1");
    await vi.waitFor(() => expect(map.position).toHaveBeenLastCalledWith(firstPoint));
    await go("#/nav?scenario=safe&practice=1&start=1");
    expect(getLastWalkRoute()?.coordinates[0]).toEqual(firstPoint);
    await go("#/practice?practice=1");
    const beforeDrive = transport.calls.length;
    click("[data-drive-action=start]");
    await vi.waitFor(() => expect(root.querySelector(".drive-panel-compact")).toBeTruthy());
    expect(text("[data-demo-line]")).toBe(noticeCopy.demoActive);
    await go("#/map?scenario=stay");
    expect(text(".drive-toast")).toBe(d.C66);
    expect(transport.calls).toHaveLength(beforeDrive);
    expect(transport.calls.filter(({ url }) => url.includes("/alerts/")).map(({ url }) => new URL(url, location.href).pathname))
      .toEqual(["/packs/alerts/warning.xml", "/packs/alerts/advisory.xml", "/packs/alerts/exercise.xml", "/packs/alerts/flash-flood-warning.xml"]);
    expect(transport.calls.some(({ url }) => url.endsWith("/area-names.json"))).toBe(true);
    for (const call of transport.calls) noCoordinates(decodeURIComponent(call.url + (call.body ?? "")), course);
    for (const log of transport.logs) expect(log).not.toHaveBeenCalled();
    noCoordinateStorage(course);
  });
});

describe("deterministic road drives", () => {
  it.each([15, 30, 55] as const)("drives the real routing path at %i mph through navigation, turns and arrival", async (speed) => {
    vi.stubEnv("VITE_TEST_TOOLS", "1");
    const geo = geoStub("prompt");
    preselect("detected");
    localStorage.setItem("evacup.settings.distanceUnits.v1", "imperial");
    const adapter = fixtureAdapter();
    // Begin the active Practice route at the start of the fixture road.
    geo.answerOnWatch(firstPoint);
    await open("#/nav?practice=1&scenario=safe", adapter);
    await vi.waitFor(() => expect(getLastWalkRoute()?.coordinates[0]).toEqual(firstPoint));
    sessionStorage.setItem("evacup.nav.startCard.v1", "closed");
    await go("#/practice?practice=1");
    const transport = captureTransport();
    click("[data-drive-action=start]");
    await vi.waitFor(() => expect(root.querySelector(".drive-panel-compact")).toBeTruthy());
    while (!text("[data-drive-action=cycle]")?.includes(String(speed))) click("[data-drive-action=cycle]");
    vi.useFakeTimers();
    // Restart under fake time so identical one-second ticks drive the same route.
    click("[data-drive-action=stop]");
    click("[data-drive-action=start]");
    await advance();
    const view = root.querySelector(".route-view")!;
    const events: NavFixDetail[] = [];
    const turns: Array<{ fix: NavFixDetail; card: string }> = [];
    const liveLabels = new Set<string>();
    const reroute = vi.fn();
    const arrive = vi.fn();
    view.addEventListener("evacup:nav-fix", (event) => {
      const fix = (event as CustomEvent<NavFixDetail>).detail;
      events.push(fix);
      turns.push({ fix, card: text("[data-nav-live]") ?? "" });
      const suggestion = text(".nav-area-toast");
      if (suggestion) liveLabels.add(suggestion.split(".")[0]!);
      expect(text("[data-demo-line]")).toBe(noticeCopy.demoActive);
    });
    view.addEventListener("evacup:arrived", arrive);
    view.addEventListener("evacup:reroute", reroute);
    const route = getLastWalkRoute()!;
    const duration = Math.ceil(route.distanceM / (speed * 0.44704));
    for (let tick = 0; tick <= duration + 5; tick += 1) await advance(1000);
    expect(arrive).toHaveBeenCalledTimes(1);
    expect(reroute).not.toHaveBeenCalled();
    expect([...liveLabels]).toEqual(["You're now near Géarhart, Oregon"]);
    expect(events.length).toBeGreaterThanOrEqual(Math.floor((route.distanceM - 25) / (speed * 0.44704)));
    expect(events.at(-1)?.arrived).toBe(true);
    expect(text("[data-instr-text]")).toBe(fillCopy(navCopy.arrived, { "point name": "Hilltop" }));
    const steps = [...new Set(events.map(({ currentStepIndex }) => currentStepIndex))];
    expect(steps).toEqual(route.steps.slice(1).map((_step, index) => index + 1));
    for (const [index, fix] of events.entries()) {
      const prev = events[index - 1];
      if (prev) {
        expect(fix.alongRouteDistanceM!).toBeGreaterThanOrEqual(prev.alongRouteDistanceM!);
        expect(fix.distanceRemainingM!).toBeLessThanOrEqual(prev.distanceRemainingM!);
        if (fix.currentStepIndex === prev.currentStepIndex) expect(fix.distanceToManeuverM!).toBeLessThanOrEqual(prev.distanceToManeuverM!);
      }
      expect(haversineDistance([fix.lon, fix.lat], fix.snappedPosition!)).toBeLessThan(30);
    }
    for (const { fix, card } of turns.filter(({ fix }) => !fix.arrived)) {
      const index = fix.currentStepIndex!;
      const next = route.steps[index]!;
      const step = next.maneuver === "arrive"
        ? { ...next, maneuver: "continue" as const, name: route.steps[index - 1]!.name }
        : next;
      expect(card).toBe(maneuverBannerText(step, fix.distanceToManeuverM!));
    }
    expect(storedArea().name).toBe("Seaside");
    expect(text("[data-demo-line]")).toBe(noticeCopy.demoActive);
    expect(transport.calls).toEqual([]);
    for (const log of transport.logs) expect(log).not.toHaveBeenCalled();
    noCoordinateStorage(events.map(({ lat, lon }) => [lon, lat]));
  }, 30_000);

  it("replays the same fixes, crosses the pack edge, and uses hysteresis at the naming boundary", async () => {
    vi.useFakeTimers();
    const run = async () => {
      vi.setSystemTime(10_000);
      const area = createAreaState({ packId, bounds: areaBounds, names: places, region: "Seaside, Oregon" });
      const log: Array<[number, number, string]> = [];
      const feeder = createDriveFeeder([outside, ...course], (position) => {
        const fix = { lon: position.coords.longitude, lat: position.coords.latitude, accuracyM: position.coords.accuracy,
          source: "sim" as const, heading: position.coords.heading, timestamp: position.timestamp };
        area.accept({ status: fix.lat < areaBounds[1] ? "outside" : "granted", fix });
        log.push([fix.timestamp, fix.lat, area.live()?.name ?? "outside"]);
      });
      feeder.setSpeed(55);
      feeder.start();
      await advance(180_000);
      return log;
    };
    const first = await run();
    expect(first).toEqual(await run());
    expect([...new Set(first.map((entry) => entry[2]))]).toEqual(["outside", "Seaside", "Géarhart"]);

    const area = createAreaState({ packId, bounds: areaBounds, names: places, region: "Seaside, Oregon" });
    const nearBoundary = [45.984, 45.985, 45.984, 45.986, 45.985, 45.991];
    const names = nearBoundary.map((lat, tick) => {
      area.accept({ status: "granted", fix: { lat, lon: -123.916, source: "sim", accuracyM: 5, heading: null, timestamp: tick } });
      return area.live()?.name;
    });
    expect(names).toEqual(["Seaside", "Seaside", "Seaside", "Seaside", "Seaside", "Géarhart"]);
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
