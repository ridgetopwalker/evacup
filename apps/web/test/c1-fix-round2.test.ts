// @vitest-environment-options { "url": "https://evacup.test/" }
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { mapHandles, mountMapSpy } = vi.hoisted(() => {
  const mapHandles: Array<{ destroy: ReturnType<typeof vi.fn>; destroyed: boolean }> = [];
  const mountMapSpy = vi.fn(async () => {
    const record = {
      destroyed: false,
      destroy: vi.fn(() => {
        record.destroyed = true;
      }),
    };
    mapHandles.push(record);
    return {
      destroy: record.destroy,
      setVisibility: vi.fn(),
      resize: vi.fn(),
      setBearing: vi.fn(),
      setPitch: vi.fn(),
      easeToCenter: vi.fn(),
      showPosition: vi.fn(),
      setOutsideArea: vi.fn(),
      setDangerZoneShown: vi.fn(),
      setRoute: vi.fn(),
      focusPoint: vi.fn(),
      clearFocus: vi.fn(),
    };
  });
  return { mapHandles, mountMapSpy };
});

vi.mock("../src/ui/map", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/ui/map")>();
  return {
    ...actual,
    mountMap: mountMapSpy,
  };
});

import { AreaNotDownloadedError, createAreaPackAdapter, createBrowserCoreAdapter } from "../src/adapter/browserPack";
import { createCoreAdapter } from "../src/adapter/coreAdapter";
import { parsePackCatalog, type CatalogArea } from "../src/adapter/packAssets";
import { httpPackSource, memoryPackSource } from "../src/adapter/packSource";
import { memoryStore } from "../src/adapter/storage";
import { createApp } from "../src/app";
import { AREA_V2_STORAGE_KEY } from "../src/area/areaRegistry";
import { bootstrapApp } from "../src/bootstrap";
import { createAreaDownloads } from "../src/offline/areaDownloads";
import { endNavSession, isNavActive } from "../src/tabs/navSession";
import { geoStub } from "./area-geo-stub";
import { alertFixtures } from "./area-test-pack";
import {
  buildSignedTestPack,
  createFakeFetch,
  encodeJson,
  FakeCacheStorage,
  generateTestSigningKey,
  mountPackRoutes,
} from "./offline-helpers";

const here = path.dirname(fileURLToPath(import.meta.url));
const BASE_URL = "https://evacup.test/";
const mockIndexRaw = JSON.parse(
  readFileSync(path.join(here, "fixtures/c1/mock-areas-index.json"), "utf8"),
);

async function makeSignedAreaPacks(keyId: string) {
  const key = await generateTestSigningKey(keyId);
  const orPack = await buildSignedTestPack({
    packId: "or-111111111111",
    region: "Seaside, Oregon",
    builtAt: "2026-06-01T00:00:00Z",
    townName: "Seaside",
    state: "OR",
    countyName: "Clatsop County",
    signingKey: key,
    basemapSize: 64,
  });
  const orUpdatedPack = await buildSignedTestPack({
    packId: "or-111111111111",
    region: "Seaside, Oregon",
    builtAt: "2026-06-02T00:00:00Z",
    townName: "Seaside Updated",
    state: "OR",
    countyName: "Clatsop County",
    signingKey: key,
    basemapSize: 80,
  });
  const waPack = await buildSignedTestPack({
    packId: "wa-333333333333",
    region: "Long Beach, Washington",
    builtAt: "2026-06-01T00:00:00Z",
    townName: "Long Beach",
    state: "WA",
    countyName: "Pacific County",
    signingKey: key,
    basemapSize: 64,
  });
  return { key, orPack, orUpdatedPack, waPack };
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  document.body.innerHTML = "";
  endNavSession();
  mapHandles.length = 0;
  mountMapSpy.mockClear();
  history.replaceState(null, "", "#/home");
});

afterEach(() => {
  endNavSession();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
  sessionStorage.clear();
  document.body.innerHTML = "";
});

describe("WWD-48 round 2 fixes: NB1, NM1, Nm1, Nm2, Nm3", () => {
  it("NB1: finishing a download of the active area while navigating keeps GPS watch and map running and defers swap until nav ends", async () => {
    const { key, orPack, orUpdatedPack } = await makeSignedAreaPacks("k-nb1-dl");
    const geo = geoStub("granted", [-123.97, 45.82]);

    const routes = new Map<string, Uint8Array>();
    mountPackRoutes(routes, BASE_URL, "packs/or-111111111111/", orUpdatedPack);

    let releaseDownload!: () => void;
    const downloadGate = new Promise<void>((resolve) => {
      releaseDownload = resolve;
    });
    let markDownloadHeld!: () => void;
    const downloadHeld = new Promise<void>((resolve) => {
      markDownloadHeld = resolve;
    });

    const baseFetch = createFakeFetch(routes).fetch;
    const heldFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith("/basemap.pmtiles")) {
        markDownloadHeld();
        await downloadGate;
      }
      return baseFetch(input, init);
    };

    const caches = new FakeCacheStorage();
    const store = memoryStore();
    const downloads = createAreaDownloads({
      fetch: heldFetch,
      caches,
      store,
      baseUrl: BASE_URL,
      expectedOrigin: "https://evacup.test",
      verifySignature: key.verifySignature,
      activeAreaId: () => "or-111111111111",
      onActiveRemoved: () => {},
    });

    const initialAdapter = createCoreAdapter({
      pack: memoryPackSource(orPack.files),
      alerts: alertFixtures,
      pmtilesUrl: "/packs/or-111111111111/basemap.pmtiles",
      store: memoryStore(),
      verifySignature: key.verifySignature,
      allowUnsigned: false,
    });

    const catalog = parsePackCatalog(mockIndexRaw);
    if (catalog.version !== 3) throw new Error("expected v3 catalog");

    let markReloaded!: () => void;
    const reloadedReady = new Promise<void>((resolve) => {
      markReloaded = resolve;
    });
    const loadAreaAdapter = vi.fn(async (areaId: string) => {
      const adapter = await createAreaPackAdapter({
        areaId,
        dir: `packs/${areaId}/`,
        downloads,
        verifySignature: key.verifySignature,
        alerts: alertFixtures,
        baseUrl: BASE_URL,
        store,
      });
      markReloaded();
      return adapter;
    });

    localStorage.setItem(
      AREA_V2_STORAGE_KEY,
      JSON.stringify({ areaId: "or-111111111111", placeId: "4165950", source: "chosen" }),
    );

    const root = document.createElement("div");
    document.body.appendChild(root);
    const app = createApp(root, initialAdapter, {
      desktopMinWidth: 10_000,
      areaDownloads: downloads,
      areaCatalog: catalog.areas,
      loadAreaAdapter,
    });

    // Start downloading the active area in #/areas.
    history.replaceState(null, "", "#/areas");
    await app.render();
    root.querySelector<HTMLButtonElement>("[data-toggle-catalog]")!.click();
    root.querySelector<HTMLButtonElement>('[data-start-download="or-111111111111"]')?.click();
    await downloadHeld;

    // Leave #/areas and start active navigation.
    history.replaceState(null, "", "#/nav?start=1");
    await app.render();
    const gotItBtn = root.querySelector<HTMLButtonElement>("[data-start-card-gotit]");
    if (gotItBtn) {
      gotItBtn.click();
      await vi.waitFor(() => {
        expect(root.querySelector("[data-start-card]")).toBeNull();
        expect(root.querySelector("[data-arrived]")).toBeTruthy();
      });
    }
    await vi.waitFor(() => {
      expect(root.querySelector("[data-arrived]")).toBeTruthy();
      expect(mapHandles.length).toBeGreaterThan(0);
      expect(mapHandles[mapHandles.length - 1]!.destroyed).toBe(false);
    });
    expect(isNavActive()).toBe(true);
    expect(geo.liveWatches()).toBe(1);
    const navMap = mapHandles[mapHandles.length - 1]!;
    expect(navMap.destroyed).toBe(false);

    // Finish the download while navigating -> must NOT destroy map or stop GPS watch.
    releaseDownload();
    await reloadedReady;
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(loadAreaAdapter).toHaveBeenCalledWith("or-111111111111");

    expect(isNavActive()).toBe(true);
    expect(navMap.destroy).not.toHaveBeenCalled();
    expect(navMap.destroyed).toBe(false);
    expect(geo.liveWatches()).toBe(1);
    expect(geo.clearWatch).not.toHaveBeenCalled();

    // End navigation via "I've arrived" -> deferred swap applies and new pack renders.
    const arrivedBtn = root.querySelector<HTMLElement>("[data-arrived]")!;
    arrivedBtn.click();
    await vi.waitFor(() => {
      expect(isNavActive()).toBe(false);
      expect(location.hash).toMatch(/^#\/home(?:\?|$)/);
      expect(root.querySelector('[data-tab="home"][aria-current="page"]')).toBeTruthy();
    });
    expect(navMap.destroyed).toBe(true);
    expect(geo.liveWatches()).toBe(0);

    history.replaceState(null, "", "#/points");
    await app.render();
    await vi.waitFor(() => {
      expect(location.hash).toMatch(/^#\/points(?:\?|$)/);
      expect(root.querySelector('[data-tab="points"][aria-current="page"]')).toBeTruthy();
      expect(root.textContent).toContain("Seaside Updated High Ground");
    });

    app.destroy();
  });

  it("NB1: selectAndLoadArea resolving mid-navigation defers swap until nav ends, and non-nav download swap triggers a re-render on Map", async () => {
    const { key, orPack, orUpdatedPack, waPack } = await makeSignedAreaPacks("k-nb1-swap");
    const geo = geoStub("granted", [-123.97, 45.82]);

    const routes = new Map<string, Uint8Array>();
    mountPackRoutes(routes, BASE_URL, "packs/or-111111111111/", orUpdatedPack);
    const caches = new FakeCacheStorage();
    const store = memoryStore();
    const downloads = createAreaDownloads({
      fetch: createFakeFetch(routes).fetch,
      caches,
      store,
      baseUrl: BASE_URL,
      expectedOrigin: "https://evacup.test",
      verifySignature: key.verifySignature,
      activeAreaId: () => "or-111111111111",
      onActiveRemoved: () => {},
    });

    const initialAdapter = createCoreAdapter({
      pack: memoryPackSource(orPack.files),
      alerts: alertFixtures,
      pmtilesUrl: "/packs/or-111111111111/basemap.pmtiles",
      store: memoryStore(),
      verifySignature: key.verifySignature,
      allowUnsigned: false,
    });
    const waAdapter = createCoreAdapter({
      pack: memoryPackSource(waPack.files),
      alerts: alertFixtures,
      pmtilesUrl: "/packs/wa-333333333333/basemap.pmtiles",
      store: memoryStore(),
      verifySignature: key.verifySignature,
      allowUnsigned: false,
    });

    let resolveWaLoad!: (adapter: typeof waAdapter) => void;
    const pendingWaLoad = new Promise<typeof waAdapter>((resolve) => {
      resolveWaLoad = resolve;
    });

    const catalog = parsePackCatalog(mockIndexRaw);
    if (catalog.version !== 3) throw new Error("expected v3 catalog");

    const loadAreaAdapter = vi.fn(async (areaId: string) => {
      if (areaId === "wa-333333333333") return pendingWaLoad;
      return createAreaPackAdapter({
        areaId,
        dir: `packs/${areaId}/`,
        downloads,
        verifySignature: key.verifySignature,
        alerts: alertFixtures,
        baseUrl: BASE_URL,
        store,
      });
    });

    localStorage.setItem(
      AREA_V2_STORAGE_KEY,
      JSON.stringify({ areaId: "or-111111111111", placeId: "4165950", source: "chosen" }),
    );

    const root = document.createElement("div");
    document.body.appendChild(root);
    const app = createApp(root, initialAdapter, {
      desktopMinWidth: 10_000,
      areaDownloads: downloads,
      areaCatalog: catalog.areas,
      loadAreaAdapter,
    });

    // 1. Trigger a switch to WA whose loadAreaAdapter resolves after navigation starts.
    history.replaceState(null, "", "#/home");
    await app.render();
    const switchBtn = document.createElement("button");
    switchBtn.type = "button";
    switchBtn.dataset.farAction = "switch";
    switchBtn.dataset.farAreaId = "wa-333333333333";
    root.appendChild(switchBtn);
    switchBtn.click();

    history.replaceState(null, "", "#/nav?start=1");
    await app.render();
    const navMap = mapHandles[mapHandles.length - 1]!;
    expect(isNavActive()).toBe(true);
    expect(geo.liveWatches()).toBe(1);

    resolveWaLoad(waAdapter);
    await new Promise((resolve) => setTimeout(resolve, 25));

    // Must not disrupt active navigation or swap label mid-nav.
    expect(navMap.destroy).not.toHaveBeenCalled();
    expect(geo.liveWatches()).toBe(1);
    expect(JSON.parse(localStorage.getItem(AREA_V2_STORAGE_KEY) ?? "null")?.areaId).toBe("or-111111111111");

    // End nav -> deferred switch commits and renders WA points.
    endNavSession();
    history.replaceState(null, "", "#/points");
    await app.render();
    expect(JSON.parse(localStorage.getItem(AREA_V2_STORAGE_KEY) ?? "null")?.areaId).toBe("wa-333333333333");
    expect(root.textContent).toContain("Long Beach High Ground");

    // 2. Non-nav download swap on #/map must immediately re-render (re-mounting the map).
    localStorage.setItem(
      AREA_V2_STORAGE_KEY,
      JSON.stringify({ areaId: "or-111111111111", placeId: "4165950", source: "chosen" }),
    );
    app.destroy();

    const root2 = document.createElement("div");
    document.body.appendChild(root2);
    mapHandles.length = 0;
    mountMapSpy.mockClear();

    const app2 = createApp(root2, initialAdapter, {
      desktopMinWidth: 10_000,
      areaDownloads: downloads,
      areaCatalog: catalog.areas,
      loadAreaAdapter,
    });

    history.replaceState(null, "", "#/areas");
    await app2.render();
    root2.querySelector<HTMLButtonElement>("[data-toggle-catalog]")!.click();
    const dlClick = root2.querySelector<HTMLButtonElement>('[data-start-download="or-111111111111"]')!;

    // Switch to #/map before starting or let download finish while on #/map.
    let holdMapDl!: () => void;
    const mapDlGate = new Promise<void>((resolve) => {
      holdMapDl = resolve;
    });
    const origDownload = downloads.download.bind(downloads);
    vi.spyOn(downloads, "download").mockImplementation(async (area, opts) => {
      await mapDlGate;
      return origDownload(area, opts);
    });

    dlClick.click();
    history.replaceState(null, "", "#/map");
    await app2.render();
    expect(mountMapSpy).toHaveBeenCalledTimes(1);
    const firstMap = mapHandles[0]!;
    expect(firstMap.destroyed).toBe(false);

    holdMapDl();
    await vi.waitFor(() => {
      expect(mountMapSpy).toHaveBeenCalledTimes(2);
    });
    expect(firstMap.destroyed).toBe(true);
    expect(mapHandles[1]!.destroyed).toBe(false);

    app2.destroy();
  });

  it("NM1: manual pick and stored detected choice make ZERO network fetches for not-downloaded areas; location-picked areas auto-download with privacy headers", async () => {
    const { key, orPack, waPack } = await makeSignedAreaPacks("k-nm1-zero");

    const routes = new Map<string, Uint8Array>();
    routes.set(new URL("packs/index.json", BASE_URL).href, encodeJson(mockIndexRaw));
    mountPackRoutes(routes, BASE_URL, "packs/or-111111111111/", orPack);
    mountPackRoutes(routes, BASE_URL, "packs/wa-333333333333/", waPack);

    const { fetch: fakeFetch, calls } = createFakeFetch(routes);
    const parsedCatalog = parsePackCatalog(mockIndexRaw);

    // 1. Stored `detected` choice at bootstrap for not-downloaded WA area -> 0 fetches, lands on #/areas.
    localStorage.setItem(
      AREA_V2_STORAGE_KEY,
      JSON.stringify({ areaId: "wa-333333333333", placeId: "5340070", source: "detected" }),
    );
    const rootBoot = document.createElement("div");
    document.body.appendChild(rootBoot);
    const bootApp = await bootstrapApp(rootBoot, {
      fetch: fakeFetch,
      caches: new FakeCacheStorage(),
      store: memoryStore(),
      storage: localStorage,
      baseUrl: BASE_URL,
      expectedOrigin: "https://evacup.test",
      verifySignature: key.verifySignature,
      alerts: alertFixtures,
      fetchCatalog: async () => parsedCatalog,
      desktopMinWidth: 10_000,
    });
    expect(calls).toHaveLength(0);
    expect(location.hash).toBe("#/areas");
    expect(rootBoot.querySelector("[data-downloads-screen]")).toBeTruthy();
    expect(localStorage.getItem(AREA_V2_STORAGE_KEY)).toBeNull();
    bootApp.destroy();

    // 2. Manual pick of not-downloaded OR area -> auto-downloads pack & evac zones with privacy headers.
    const caches = new FakeCacheStorage();
    const store = memoryStore();
    const root = document.createElement("div");
    document.body.appendChild(root);
    const app = await bootstrapApp(root, {
      fetch: fakeFetch,
      caches,
      store,
      storage: localStorage,
      baseUrl: BASE_URL,
      expectedOrigin: "https://evacup.test",
      verifySignature: key.verifySignature,
      alerts: alertFixtures,
      fetchCatalog: async () => parsedCatalog,
      desktopMinWidth: 10_000,
    });
    expect(calls).toHaveLength(0);

    history.replaceState(null, "", "#/area");
    await app.render();
    const manualOrPick = Array.from(root.querySelectorAll<HTMLButtonElement>("[data-area-pick]")).find((btn) =>
      btn.textContent?.includes("Seaside, Oregon"),
    )!;
    manualOrPick.click();
    await vi.waitFor(() => {
      expect(JSON.parse(localStorage.getItem(AREA_V2_STORAGE_KEY) ?? "null")?.areaId).toBe("or-111111111111");
      expect(location.hash).toMatch(/^#\/home(?:\?|$)/);
    });
    expect(calls.length).toBeGreaterThan(0);
    for (const call of calls) {
      expect(new URL(call.url).search).toBe("");
      expect(call.init?.credentials).toBe("same-origin");
      expect(call.init?.referrerPolicy).toBe("no-referrer");
    }
    calls.length = 0;

    // 3. GPS "Use my location" returning fix in not-downloaded WA area -> suggests switching and auto-downloads WA pack with privacy headers.
    const geo = geoStub("granted", [-124.054, 46.352]);
    history.replaceState(null, "", "#/area");
    await app.render();
    root.querySelector<HTMLButtonElement>('[data-area-action="read"]')!.click();
    await vi.waitFor(() => {
      expect(root.querySelector<HTMLButtonElement>('[data-area-action="switch"]')).toBeTruthy();
    });
    root.querySelector<HTMLButtonElement>('[data-area-action="switch"]')!.click();
    await vi.waitFor(() => {
      expect(JSON.parse(localStorage.getItem(AREA_V2_STORAGE_KEY) ?? "null")?.areaId).toBe("wa-333333333333");
      expect(location.hash).toMatch(/^#\/home(?:\?|$)/);
    });
    expect(geo.read).toHaveBeenCalled();
    expect(calls.length).toBeGreaterThan(0);
    for (const call of calls) {
      expect(call.url).toContain("/packs/wa-333333333333/");
      expect(new URL(call.url).search).toBe("");
      expect(call.init?.credentials).toBe("same-origin");
      expect(call.init?.referrerPolicy).toBe("no-referrer");
    }

    // 4. Switch suggestion for not-downloaded WA area (while OR is downloaded & selected) -> 0 fetches until Switch, then auto-downloads WA.
    history.replaceState(null, "", "#/areas");
    await app.render();
    if (root.querySelector("[data-downloads-catalog]")?.hasAttribute("hidden")) {
      root.querySelector<HTMLButtonElement>("[data-toggle-catalog]")!.click();
    }
    root.querySelector<HTMLButtonElement>('[data-start-download="or-111111111111"]')?.click();
    await vi.waitFor(() => {
      expect(root.querySelector('[data-downloaded-row="or-111111111111"]')).toBeTruthy();
    });

    // Pick downloaded OR area, remove WA so it is not downloaded, then verify switch suggestion.
    history.replaceState(null, "", "#/area");
    await app.render();
    const orPick = Array.from(root.querySelectorAll<HTMLButtonElement>("[data-area-pick]")).find((btn) =>
      btn.textContent?.includes("Seaside, Oregon"),
    )!;
    orPick.click();
    await vi.waitFor(() => {
      expect(JSON.parse(localStorage.getItem(AREA_V2_STORAGE_KEY) ?? "null")?.areaId).toBe("or-111111111111");
    });

    history.replaceState(null, "", "#/areas");
    await app.render();
    root.querySelector<HTMLButtonElement>('[data-delete-area="wa-333333333333"]')!.click();
    root.querySelector<HTMLButtonElement>("[data-delete-confirm]")!.click();
    await vi.waitFor(() => {
      expect(root.querySelector('[data-downloaded-row="wa-333333333333"]')).toBeNull();
    });

    calls.length = 0;
    geo.setAutomatic([-124.054, 46.352]);
    history.replaceState(null, "", "#/home");
    await app.render();
    await vi.waitFor(() => {
      expect(root.querySelector<HTMLButtonElement>('[data-area-action="read"]')).toBeTruthy();
    });
    root.querySelector<HTMLButtonElement>('[data-area-action="read"]')!.click();
    await vi.waitFor(() => {
      expect(root.querySelector('[data-area-action="switch"]')).toBeTruthy();
    });
    expect(calls).toHaveLength(0);

    root.querySelector<HTMLButtonElement>('[data-area-action="switch"]')!.click();
    await vi.waitFor(() => {
      expect(JSON.parse(localStorage.getItem(AREA_V2_STORAGE_KEY) ?? "null")?.areaId).toBe("wa-333333333333");
    });
    expect(calls.length).toBeGreaterThan(0);
    for (const call of calls) {
      expect(call.url).toContain("/packs/wa-333333333333/");
      expect(new URL(call.url).search).toBe("");
      expect(call.init?.credentials).toBe("same-origin");
      expect(call.init?.referrerPolicy).toBe("no-referrer");
    }

    app.destroy();
  });

  it("NM1: downloaded and bundled areas load without network, and remaining pack fetches omit credentials/referrer and reject queries", async () => {
    const { key, orPack, waPack } = await makeSignedAreaPacks("k-nm1-offline");
    const bundledIndex = { ...mockIndexRaw, bundledDir: "packs/or-111111111111/" };
    const routes = new Map<string, Uint8Array>();
    routes.set(new URL("packs/index.json", BASE_URL).href, encodeJson(bundledIndex));
    mountPackRoutes(routes, BASE_URL, "packs/or-111111111111/", orPack);
    mountPackRoutes(routes, BASE_URL, "packs/wa-333333333333/", waPack);

    let offline = false;
    const { fetch: fakeFetch, calls } = createFakeFetch(routes, {
      onRequest() {
        if (offline) throw new TypeError("Offline");
        return undefined;
      },
    });

    const caches = new FakeCacheStorage();
    const store = memoryStore();
    const root = document.createElement("div");
    document.body.appendChild(root);
    const app = await bootstrapApp(root, {
      fetch: fakeFetch,
      caches,
      store,
      storage: localStorage,
      baseUrl: BASE_URL,
      expectedOrigin: "https://evacup.test",
      verifySignature: key.verifySignature,
      alerts: alertFixtures,
      desktopMinWidth: 10_000,
    });

    // Verify all bootstrap pack fetches used credentials: "omit", referrerPolicy: "no-referrer", and no query string.
    expect(calls.length).toBeGreaterThan(0);
    for (const call of calls) {
      expect(new URL(call.url).search).toBe("");
      expect(call.init?.credentials).toBe("same-origin");
      expect(call.init?.referrerPolicy).toBe("no-referrer");
    }

    // Download WA while online, then go completely offline and verify selecting BOTH WA (downloaded) and OR (bundled) uses 0 network calls.
    history.replaceState(null, "", "#/areas");
    await app.render();
    root.querySelector<HTMLButtonElement>("[data-toggle-catalog]")!.click();
    root.querySelector<HTMLButtonElement>('[data-start-download="wa-333333333333"]')!.click();
    await vi.waitFor(() => {
      expect(root.querySelector('[data-downloaded-row="wa-333333333333"]')).toBeTruthy();
    });

    offline = true;
    calls.length = 0;

    // Select downloaded WA offline -> 0 network calls.
    history.replaceState(null, "", "#/area");
    await app.render();
    const waPick = Array.from(root.querySelectorAll<HTMLButtonElement>("[data-area-pick]")).find((btn) =>
      btn.textContent?.includes("Long Beach, Washington"),
    )!;
    waPick.click();
    await vi.waitFor(() => {
      expect(JSON.parse(localStorage.getItem(AREA_V2_STORAGE_KEY) ?? "null")?.areaId).toBe("wa-333333333333");
    });
    history.replaceState(null, "", "#/points");
    await app.render();
    expect(root.textContent).toContain("Long Beach High Ground");
    expect(calls).toHaveLength(0);

    // Select bundled OR offline -> 0 network calls.
    history.replaceState(null, "", "#/area");
    await app.render();
    const orPick = Array.from(root.querySelectorAll<HTMLButtonElement>("[data-area-pick]")).find((btn) =>
      btn.textContent?.includes("Seaside, Oregon"),
    )!;
    orPick.click();
    await vi.waitFor(() => {
      expect(JSON.parse(localStorage.getItem(AREA_V2_STORAGE_KEY) ?? "null")?.areaId).toBe("or-111111111111");
    });
    history.replaceState(null, "", "#/points");
    await app.render();
    expect(root.textContent).toContain("Seaside High Ground");
    expect(calls).toHaveLength(0);

    // Direct loader guards: createAreaPackAdapter & createBrowserCoreAdapter reject non-downloaded areas without fetch.
    await expect(
      createAreaPackAdapter({
        areaId: "or-222222222222",
        dir: "packs/or-222222222222/",
        alerts: alertFixtures,
        verifySignature: key.verifySignature,
        fetch: fakeFetch,
        baseUrl: BASE_URL,
      }),
    ).rejects.toBeInstanceOf(AreaNotDownloadedError);
    await expect(
      createBrowserCoreAdapter({
        areaId: "or-222222222222",
        catalog: parsePackCatalog(mockIndexRaw),
        alerts: alertFixtures,
        verifySignature: key.verifySignature,
        fetch: fakeFetch,
        baseUrl: BASE_URL,
      }),
    ).rejects.toBeInstanceOf(AreaNotDownloadedError);
    expect(calls).toHaveLength(0);

    // httpPackSource enforces privacy init and rejects query strings.
    offline = false;
    const src = httpPackSource(new URL("packs/or-111111111111/", BASE_URL).href, fakeFetch);
    await src.getBytes("manifest.json");
    expect(calls[0]?.init?.credentials).toBe("same-origin");
    expect(calls[0]?.init?.referrerPolicy).toBe("no-referrer");
    await expect(src.getBytes("manifest.json?lat=45.99")).rejects.toThrow(/query/i);

    app.destroy();
  });

  it("Nm1 + Nm3: deleting the active area still swaps core off the deleted cache (never mock Seaside) even if the screen controller unmounts mid-remove", async () => {
    const { key, waPack } = await makeSignedAreaPacks("k-nm1-nm3");
    const routes = new Map<string, Uint8Array>();
    routes.set(new URL("packs/index.json", BASE_URL).href, encodeJson(mockIndexRaw));
    mountPackRoutes(routes, BASE_URL, "packs/wa-333333333333/", waPack);

    let offline = false;
    const { fetch: fakeFetch } = createFakeFetch(routes, {
      onRequest() {
        if (offline) throw new TypeError("Offline");
        return undefined;
      },
    });

    let releaseDelete!: () => void;
    const deleteGate = new Promise<void>((resolve) => {
      releaseDelete = resolve;
    });
    let markDeleteStarted!: () => void;
    const deleteStarted = new Promise<void>((resolve) => {
      markDeleteStarted = resolve;
    });

    let pauseDeletes = false;
    const caches = new FakeCacheStorage({
      async onDelete(cacheName) {
        if (pauseDeletes && cacheName.startsWith("evacup-area-wa-333333333333__")) {
          markDeleteStarted();
          await deleteGate;
        }
      },
    });

    const root = document.createElement("div");
    document.body.appendChild(root);
    const app = await bootstrapApp(root, {
      fetch: fakeFetch,
      caches,
      store: memoryStore(),
      storage: localStorage,
      baseUrl: BASE_URL,
      expectedOrigin: "https://evacup.test",
      verifySignature: key.verifySignature,
      alerts: alertFixtures,
      fetchCatalog: async () => parsePackCatalog(mockIndexRaw),
      desktopMinWidth: 10_000,
    });

    // Download and select WA area.
    history.replaceState(null, "", "#/areas");
    await app.render();
    root.querySelector<HTMLButtonElement>("[data-toggle-catalog]")!.click();
    root.querySelector<HTMLButtonElement>('[data-start-download="wa-333333333333"]')!.click();
    await vi.waitFor(() => {
      expect(root.querySelector('[data-downloaded-row="wa-333333333333"]')).toBeTruthy();
    });

    history.replaceState(null, "", "#/area");
    await app.render();
    Array.from(root.querySelectorAll<HTMLButtonElement>("[data-area-pick]"))
      .find((btn) => btn.textContent?.includes("Long Beach, Washington"))!
      .click();
    await vi.waitFor(() => {
      expect(JSON.parse(localStorage.getItem(AREA_V2_STORAGE_KEY) ?? "null")?.areaId).toBe("wa-333333333333");
    });

    const waCacheName = (await caches.keys()).find((k) => k.startsWith("evacup-area-wa-333333333333__"))!;
    offline = true;
    pauseDeletes = true;

    history.replaceState(null, "", "#/areas");
    await app.render();
    root.querySelector<HTMLButtonElement>('[data-delete-area="wa-333333333333"]')!.click();
    root.querySelector<HTMLButtonElement>("[data-delete-confirm]")!.click();
    await deleteStarted;

    // Leave #/areas before remove() resolves -> destroys the DownloadManager controller.
    history.replaceState(null, "", "#/home");
    await app.render();

    const openSpy = vi.spyOn(caches, "open");
    releaseDelete();

    await vi.waitFor(() => {
      expect(location.hash).toBe("#/area");
      expect(root.querySelector("[data-area-deleted-notice]")?.textContent).toContain("Long Beach was deleted");
    });
    expect(localStorage.getItem(AREA_V2_STORAGE_KEY)).toBeNull();
    expect(await caches.has(waCacheName)).toBe(false);

    openSpy.mockClear();
    await app.render();
    expect(openSpy.mock.calls.some(([name]) => name === waCacheName)).toBe(false);
    expect(root.textContent).not.toContain("No active official alert");
    expect(root.textContent).not.toContain("Seaside, OR");

    app.destroy();
  });

  it("Nm2: switching to a catalog area with no pickablePlaces fails closed to the picker without swapping core", async () => {
    const { key, orPack } = await makeSignedAreaPacks("k-nm2");
    const catalog = parsePackCatalog(mockIndexRaw);
    if (catalog.version !== 3) throw new Error("expected v3 catalog");

    const noPlacesArea: CatalogArea = {
      ...catalog.areas[2]!,
      areaId: "wa-no-places",
      name: "No Places Area",
      pickablePlaces: [],
    };
    const areas = [catalog.areas[0]!, noPlacesArea];

    const initialAdapter = createCoreAdapter({
      pack: memoryPackSource(orPack.files),
      alerts: alertFixtures,
      pmtilesUrl: "/packs/or-111111111111/basemap.pmtiles",
      store: memoryStore(),
      verifySignature: key.verifySignature,
      allowUnsigned: false,
    });
    const loadAreaAdapter = vi.fn(async () => initialAdapter);

    localStorage.setItem(
      AREA_V2_STORAGE_KEY,
      JSON.stringify({ areaId: "or-111111111111", placeId: "4165950", source: "chosen" }),
    );

    const root = document.createElement("div");
    document.body.appendChild(root);
    const app = createApp(root, initialAdapter, {
      desktopMinWidth: 10_000,
      areaCatalog: areas,
      loadAreaAdapter,
    });

    history.replaceState(null, "", "#/home");
    await app.render();

    const switchBtn = document.createElement("button");
    switchBtn.type = "button";
    switchBtn.dataset.farAction = "switch";
    switchBtn.dataset.farAreaId = "wa-no-places";
    root.appendChild(switchBtn);
    switchBtn.click();

    await vi.waitFor(() => {
      expect(location.hash.startsWith("#/area")).toBe(true);
    });
    expect(loadAreaAdapter).not.toHaveBeenCalled();
    expect(JSON.parse(localStorage.getItem(AREA_V2_STORAGE_KEY) ?? "null")?.areaId).toBe("or-111111111111");

    app.destroy();
  });
});
