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

import { parsePackCatalog } from "../src/adapter/packAssets";
import { memoryStore } from "../src/adapter/storage";
import type { LngLat } from "../src/adapter/types";
import { AREA_V2_STORAGE_KEY } from "../src/area/areaRegistry";
import { bootstrapApp } from "../src/bootstrap";
import { createAreaDownloads } from "../src/offline/areaDownloads";
import { endNavSession, isNavActive, startNavSession } from "../src/tabs/navSession";
import { geoStub } from "./area-geo-stub";
import { alertFixtures } from "./area-test-pack";
import {
  buildSignedTestPack,
  createFakeFetch,
  encodeJson,
  FakeCacheStorage,
  generateTestSigningKey,
  mountPackRoutes,
  type RecordedFetchCall,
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
  const cbPack = await buildSignedTestPack({
    packId: "or-222222222222",
    region: "Cannon Beach – Arch Cape, Oregon",
    builtAt: "2026-06-01T00:00:00Z",
    townName: "Cannon Beach",
    state: "OR",
    countyName: "Clatsop County",
    signingKey: key,
    basemapSize: 64,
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
  return { key, orPack, cbPack, waPack };
}

function stubCoarseGeolocation(point: LngLat, accuracyM: number) {
  let tick = 0;
  const makePos = (): GeolocationPosition => {
    const values = {
      longitude: point[0],
      latitude: point[1],
      accuracy: accuracyM,
      heading: null,
      speed: null,
      altitude: null,
      altitudeAccuracy: null,
    };
    const coords = { ...values, toJSON: () => values };
    const timestamp = Date.now() + ++tick;
    return { coords, timestamp, toJSON: () => ({ coords: values, timestamp }) };
  };
  const getCurrentPosition = vi.fn<Geolocation["getCurrentPosition"]>((ok) => {
    ok(makePos());
  });
  const watchPosition = vi.fn<Geolocation["watchPosition"]>(() => 1);
  const clearWatch = vi.fn();
  const geolocation = { getCurrentPosition, watchPosition, clearWatch };
  const permissions = { query: async () => ({ state: "granted" }) as PermissionStatus };
  vi.stubGlobal(
    "navigator",
    new Proxy(navigator, {
      get(target, key) {
        if (key === "geolocation") return geolocation;
        if (key === "permissions") return permissions;
        return Reflect.get(target, key, target);
      },
    }),
  );
  return { getCurrentPosition, watchPosition, clearWatch };
}

function assertPrivacyPackCalls(
  calls: readonly RecordedFetchCall[],
  areaId: string,
  coords: readonly LngLat[],
) {
  expect(calls.length).toBeGreaterThan(0);
  const expectedPrefix = `${BASE_URL}packs/${areaId}/`;
  for (const call of calls) {
    expect(call.url.startsWith(expectedPrefix)).toBe(true);
    expect(new URL(call.url).search).toBe("");
    expect(call.init?.credentials).toBe("same-origin");
    expect(call.init?.referrerPolicy).toBe("no-referrer");
    expect(call.init?.headers).toBeUndefined();
    expect(call.init?.body).toBeUndefined();
    const serialized = `${call.url} ${JSON.stringify(call.init ?? {})}`;
    expect(serialized).not.toMatch(/(?:lat|lon|lng)=/i);
    for (const [lon, lat] of coords) {
      expect(serialized).not.toContain(lat.toFixed(2));
      expect(serialized).not.toContain(lon.toFixed(2));
    }
  }
  const storageDump = JSON.stringify([...Object.entries(localStorage), ...Object.entries(sessionStorage)]);
  for (const [lon, lat] of coords) {
    expect(storageDump).not.toContain(lat.toFixed(2));
    expect(storageDump).not.toContain(lon.toFixed(2));
  }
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

describe("WWD-48 round 3 fixes: N1 and N2", () => {
  it("1. No stuck state after deleting the active area mid-trip: nav stays consistent and subsequent picker tap takes effect", async () => {
    const { key, orPack, waPack } = await makeSignedAreaPacks("k-r3-t1");
    const routes = new Map<string, Uint8Array>();
    routes.set(new URL("packs/index.json", BASE_URL).href, encodeJson(mockIndexRaw));
    mountPackRoutes(routes, BASE_URL, "packs/or-111111111111/", orPack);
    mountPackRoutes(routes, BASE_URL, "packs/wa-333333333333/", waPack);

    const { fetch: fakeFetch } = createFakeFetch(routes);
    const parsedCatalog = parsePackCatalog(mockIndexRaw);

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

    history.replaceState(null, "", "#/areas");
    await app.render();
    root.querySelector<HTMLButtonElement>("[data-toggle-catalog]")!.click();
    root.querySelector<HTMLButtonElement>('[data-start-download="or-111111111111"]')!.click();
    root.querySelector<HTMLButtonElement>('[data-start-download="wa-333333333333"]')!.click();
    await vi.waitFor(() => {
      expect(root.querySelector('[data-downloaded-row="or-111111111111"]')).toBeTruthy();
      expect(root.querySelector('[data-downloaded-row="wa-333333333333"]')).toBeTruthy();
    });

    history.replaceState(null, "", "#/area");
    await app.render();
    Array.from(root.querySelectorAll<HTMLButtonElement>("[data-area-pick]"))
      .find((btn) => btn.textContent?.includes("Long Beach, Washington"))!
      .click();
    await vi.waitFor(() => {
      expect(JSON.parse(localStorage.getItem(AREA_V2_STORAGE_KEY) ?? "null")?.areaId).toBe("wa-333333333333");
      expect(location.hash).toMatch(/^#\/home(?:\?|$)/);
      expect(root.querySelector('[data-tab="home"][aria-current="page"]')).toBeTruthy();
    });

    const waCacheName = (await caches.keys()).find((k) => k.startsWith("evacup-area-wa-333333333333__"))!;
    const geo = geoStub("granted", [-123.97, 45.82]);
    pauseDeletes = true;

    history.replaceState(null, "", "#/areas");
    await app.render();
    root.querySelector<HTMLButtonElement>('[data-delete-area="wa-333333333333"]')!.click();
    root.querySelector<HTMLButtonElement>("[data-delete-confirm]")!.click();
    await deleteStarted;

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
    });
    const navMap = mapHandles[mapHandles.length - 1]!;
    expect(isNavActive()).toBe(true);
    expect(geo.liveWatches()).toBe(1);

    releaseDelete();
    await vi.waitFor(async () => {
      expect(await caches.has(waCacheName)).toBe(false);
    });
    await new Promise((resolve) => setTimeout(resolve, 25));

    expect(isNavActive()).toBe(true);
    expect(location.hash.startsWith("#/nav")).toBe(true);
    expect(navMap.destroyed).toBe(false);
    expect(geo.liveWatches()).toBe(1);

    root.querySelector<HTMLElement>("[data-arrived]")!.click();
    await vi.waitFor(() => {
      expect(isNavActive()).toBe(false);
      expect(location.hash.startsWith("#/area")).toBe(true);
      expect(root.querySelector("[data-area-deleted-notice]")?.textContent).toContain("Long Beach was deleted");
    });

    Array.from(root.querySelectorAll<HTMLButtonElement>("[data-area-pick]"))
      .find((btn) => btn.textContent?.includes("Seaside, Oregon"))!
      .click();
    await vi.waitFor(() => {
      expect(JSON.parse(localStorage.getItem(AREA_V2_STORAGE_KEY) ?? "null")?.areaId).toBe("or-111111111111");
      expect(location.hash).toMatch(/^#\/home(?:\?|$)/);
      expect(root.querySelector('[data-tab="home"][aria-current="page"]')).toBeTruthy();
    });

    app.destroy();
  });

  it("2. No stuck state after a reload with a stale nav flag (empty selection, evicted area, and corrupt cache)", async () => {
    const { key, orPack, waPack } = await makeSignedAreaPacks("k-r3-t2");
    const routes = new Map<string, Uint8Array>();
    routes.set(new URL("packs/index.json", BASE_URL).href, encodeJson(mockIndexRaw));
    mountPackRoutes(routes, BASE_URL, "packs/or-111111111111/", orPack);
    mountPackRoutes(routes, BASE_URL, "packs/wa-333333333333/", waPack);

    const { fetch: fakeFetch } = createFakeFetch(routes);
    const parsedCatalog = parsePackCatalog(mockIndexRaw);
    const caches = new FakeCacheStorage();
    const store = memoryStore();

    const preDownloads = createAreaDownloads({
      fetch: fakeFetch,
      caches,
      store,
      baseUrl: BASE_URL,
      expectedOrigin: "https://evacup.test",
      verifySignature: key.verifySignature,
      activeAreaId: () => undefined,
      onActiveRemoved: () => {},
    });
    await preDownloads.download({
      areaId: "or-111111111111",
      name: "Seaside",
      dir: "packs/or-111111111111/",
    });

    startNavSession();
    expect(isNavActive()).toBe(true);
    const root1 = document.createElement("div");
    document.body.appendChild(root1);
    const app1 = await bootstrapApp(root1, {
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
    expect(isNavActive()).toBe(false);
    expect(location.hash.startsWith("#/area")).toBe(true);
    Array.from(root1.querySelectorAll<HTMLButtonElement>("[data-area-pick]"))
      .find((btn) => btn.textContent?.includes("Seaside, Oregon"))!
      .click();
    await vi.waitFor(() => {
      expect(JSON.parse(localStorage.getItem(AREA_V2_STORAGE_KEY) ?? "null")?.areaId).toBe("or-111111111111");
      expect(location.hash).toMatch(/^#\/home(?:\?|$)/);
    });
    app1.destroy();

    await preDownloads.download({
      areaId: "wa-333333333333",
      name: "Long Beach",
      dir: "packs/wa-333333333333/",
    });
    const waCacheName = (await caches.keys()).find((k) => k.startsWith("evacup-area-wa-333333333333__"))!;
    caches.peek(waCacheName)!.tamper(new URL("packs/wa-333333333333/zones.json", BASE_URL).href, (b) => {
      b[0] = (b[0]! + 1) & 0xff;
      return b;
    });
    localStorage.setItem(
      AREA_V2_STORAGE_KEY,
      JSON.stringify({ areaId: "wa-333333333333", placeId: "5340070", source: "chosen" }),
    );
    startNavSession();
    expect(isNavActive()).toBe(true);

    const root2 = document.createElement("div");
    document.body.appendChild(root2);
    history.replaceState(null, "", "#/home");
    const app2 = await bootstrapApp(root2, {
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
    expect(isNavActive()).toBe(false);
    expect(localStorage.getItem(AREA_V2_STORAGE_KEY)).toBeNull();

    history.replaceState(null, "", "#/area");
    await app2.render();
    Array.from(root2.querySelectorAll<HTMLButtonElement>("[data-area-pick]"))
      .find((btn) => btn.textContent?.includes("Seaside, Oregon"))!
      .click();
    await vi.waitFor(() => {
      expect(JSON.parse(localStorage.getItem(AREA_V2_STORAGE_KEY) ?? "null")?.areaId).toBe("or-111111111111");
      expect(location.hash).toMatch(/^#\/home(?:\?|$)/);
    });
    app2.destroy();
  });

  it("3. Location-picked auto-download (including coarse signal), privacy/dedup/deferral, and manual pick keeps zero fetch to #/areas", async () => {
    const { key, orPack, cbPack, waPack } = await makeSignedAreaPacks("k-r3-t3");
    const routes = new Map<string, Uint8Array>();
    routes.set(new URL("packs/index.json", BASE_URL).href, encodeJson(mockIndexRaw));
    mountPackRoutes(routes, BASE_URL, "packs/or-111111111111/", orPack);
    mountPackRoutes(routes, BASE_URL, "packs/or-222222222222/", cbPack);
    mountPackRoutes(routes, BASE_URL, "packs/wa-333333333333/", waPack);

    const parsedCatalog = parsePackCatalog(mockIndexRaw);
    const waCoord: LngLat = [-124.054, 46.352];
    const cbCoord: LngLat = [-123.9615, 45.8918];

    const { fetch: fakeFetch1, calls: calls1 } = createFakeFetch(routes);
    const coarseGeo = stubCoarseGeolocation(waCoord, 5_000);
    const root1 = document.createElement("div");
    document.body.appendChild(root1);
    const app1 = await bootstrapApp(root1, {
      fetch: fakeFetch1,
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
    await vi.waitFor(() => {
      expect(JSON.parse(localStorage.getItem(AREA_V2_STORAGE_KEY) ?? "null")?.areaId).toBe("wa-333333333333");
      expect(location.hash).toMatch(/^#\/home(?:\?|$)/);
    });
    expect(coarseGeo.getCurrentPosition).toHaveBeenCalled();
    assertPrivacyPackCalls(calls1, "wa-333333333333", [waCoord]);
    app1.destroy();

    localStorage.clear();
    sessionStorage.clear();
    history.replaceState(null, "", "#/home");
    const promptGeo = geoStub("prompt");
    const { fetch: fakeFetch2, calls: calls2 } = createFakeFetch(routes);
    const root2 = document.createElement("div");
    document.body.appendChild(root2);
    const app2 = await bootstrapApp(root2, {
      fetch: fakeFetch2,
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
    expect(promptGeo.read).not.toHaveBeenCalled();
    expect(location.hash.startsWith("#/area")).toBe(true);
    expect(calls2).toHaveLength(0);

    Array.from(root2.querySelectorAll<HTMLButtonElement>("[data-area-pick]"))
      .find((btn) => btn.textContent?.includes("Cannon Beach, Oregon"))!
      .click();
    await vi.waitFor(() => {
      expect(JSON.parse(localStorage.getItem(AREA_V2_STORAGE_KEY) ?? "null")?.areaId).toBe("or-222222222222");
      expect(location.hash).toMatch(/^#\/home(?:\?|$)/);
    });
    assertPrivacyPackCalls(calls2, "or-222222222222", []);
    app2.destroy();

    localStorage.clear();
    sessionStorage.clear();
    history.replaceState(null, "", "#/area");
    let releaseBasemap!: () => void;
    const basemapGate = new Promise<void>((resolve) => {
      releaseBasemap = resolve;
    });
    let markBasemapHeld!: () => void;
    const basemapHeld = new Promise<void>((resolve) => {
      markBasemapHeld = resolve;
    });
    const baseFetch3 = createFakeFetch(routes);
    const heldFetch3: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith("/packs/wa-333333333333/basemap.pmtiles")) {
        markBasemapHeld();
        await basemapGate;
      }
      return baseFetch3.fetch(input, init);
    };
    const caches3 = new FakeCacheStorage();
    const store3 = memoryStore();
    const preDownloads3 = createAreaDownloads({
      fetch: baseFetch3.fetch,
      caches: caches3,
      store: store3,
      baseUrl: BASE_URL,
      expectedOrigin: "https://evacup.test",
      verifySignature: key.verifySignature,
      activeAreaId: () => undefined,
      onActiveRemoved: () => {},
    });
    await preDownloads3.download({
      areaId: "or-111111111111",
      name: "Seaside",
      dir: "packs/or-111111111111/",
    });
    baseFetch3.calls.length = 0;

    const geo3 = geoStub("granted", waCoord);
    const root3 = document.createElement("div");
    document.body.appendChild(root3);
    const app3 = await bootstrapApp(root3, {
      fetch: heldFetch3,
      caches: caches3,
      store: store3,
      storage: localStorage,
      baseUrl: BASE_URL,
      expectedOrigin: "https://evacup.test",
      verifySignature: key.verifySignature,
      alerts: alertFixtures,
      fetchCatalog: async () => parsedCatalog,
      desktopMinWidth: 10_000,
    });

    root3.querySelector<HTMLButtonElement>('[data-area-action="read"]')!.click();
    await basemapHeld;
    await vi.waitFor(() => {
      expect(root3.querySelector('[data-area-download-progress="wa-333333333333"]')).toBeTruthy();
    });
    root3.querySelector<HTMLButtonElement>('[data-area-action="read"]')!.click();
    await new Promise((resolve) => setTimeout(resolve, 25));
    const manifestCalls = baseFetch3.calls.filter((c) => c.url.endsWith("/packs/wa-333333333333/manifest.json"));
    expect(manifestCalls).toHaveLength(1);

    releaseBasemap();
    await vi.waitFor(() => {
      expect(JSON.parse(localStorage.getItem(AREA_V2_STORAGE_KEY) ?? "null")?.areaId).toBe("wa-333333333333");
      expect(location.hash).toMatch(/^#\/home(?:\?|$)/);
    });
    assertPrivacyPackCalls(baseFetch3.calls, "wa-333333333333", [waCoord]);

    let releaseCb!: () => void;
    const cbGate = new Promise<void>((resolve) => {
      releaseCb = resolve;
    });
    let markCbHeld!: () => void;
    const cbHeld = new Promise<void>((resolve) => {
      markCbHeld = resolve;
    });
    const baseFetch4 = createFakeFetch(routes);
    const heldFetch4: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith("/packs/or-222222222222/basemap.pmtiles")) {
        markCbHeld();
        await cbGate;
      }
      return baseFetch4.fetch(input, init);
    };
    app3.destroy();

    localStorage.setItem(
      AREA_V2_STORAGE_KEY,
      JSON.stringify({ areaId: "or-111111111111", placeId: "4165950", source: "chosen" }),
    );
    history.replaceState(null, "", "#/home");
    geo3.setAutomatic(cbCoord);
    const root4 = document.createElement("div");
    document.body.appendChild(root4);
    const app4 = await bootstrapApp(root4, {
      fetch: heldFetch4,
      caches: caches3,
      store: store3,
      storage: localStorage,
      baseUrl: BASE_URL,
      expectedOrigin: "https://evacup.test",
      verifySignature: key.verifySignature,
      alerts: alertFixtures,
      fetchCatalog: async () => parsedCatalog,
      desktopMinWidth: 10_000,
    });
    await vi.waitFor(() => {
      expect(root4.querySelector<HTMLButtonElement>('[data-area-action="read"]')).toBeTruthy();
    });
    root4.querySelector<HTMLButtonElement>('[data-area-action="read"]')!.click();
    await vi.waitFor(() => {
      expect(root4.querySelector('[data-area-action="switch"]')).toBeTruthy();
    });
    root4.querySelector<HTMLButtonElement>('[data-area-action="switch"]')!.click();
    await cbHeld;

    geo3.setAutomatic([-123.97, 45.82]);
    history.replaceState(null, "", "#/nav?start=1");
    await app4.render();
    await vi.waitFor(() => {
      expect(mapHandles.length).toBeGreaterThan(0);
      expect(isNavActive()).toBe(true);
    });
    const navMap = mapHandles[mapHandles.length - 1]!;
    releaseCb();
    await vi.waitFor(() => {
      const reg = JSON.parse(store3.get("evacup.downloads.v1") ?? "[]") as Array<{ areaId: string }>;
      expect(reg.some((e) => e.areaId === "or-222222222222")).toBe(true);
    });
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(navMap.destroyed).toBe(false);
    expect(isNavActive()).toBe(true);
    expect(JSON.parse(localStorage.getItem(AREA_V2_STORAGE_KEY) ?? "null")?.areaId).toBe("or-111111111111");

    endNavSession();
    history.replaceState(null, "", "#/home");
    await app4.render();
    await vi.waitFor(() => {
      expect(JSON.parse(localStorage.getItem(AREA_V2_STORAGE_KEY) ?? "null")?.areaId).toBe("or-222222222222");
    });
    assertPrivacyPackCalls(baseFetch4.calls, "or-222222222222", [cbCoord]);
    app4.destroy();
  });

  it("4. Delete guard (N2): active area delete mid-trip defers until nav ends, and works immediately when no trip is on screen", async () => {
    const { key, orPack, waPack } = await makeSignedAreaPacks("k-r3-t4");
    const routes = new Map<string, Uint8Array>();
    routes.set(new URL("packs/index.json", BASE_URL).href, encodeJson(mockIndexRaw));
    mountPackRoutes(routes, BASE_URL, "packs/or-111111111111/", orPack);
    mountPackRoutes(routes, BASE_URL, "packs/wa-333333333333/", waPack);

    const { fetch: fakeFetch } = createFakeFetch(routes);
    const parsedCatalog = parsePackCatalog(mockIndexRaw);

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

    history.replaceState(null, "", "#/areas");
    await app.render();
    root.querySelector<HTMLButtonElement>("[data-toggle-catalog]")!.click();
    root.querySelector<HTMLButtonElement>('[data-start-download="or-111111111111"]')!.click();
    root.querySelector<HTMLButtonElement>('[data-start-download="wa-333333333333"]')!.click();
    await vi.waitFor(() => {
      expect(root.querySelector('[data-downloaded-row="or-111111111111"]')).toBeTruthy();
      expect(root.querySelector('[data-downloaded-row="wa-333333333333"]')).toBeTruthy();
    });

    history.replaceState(null, "", "#/area");
    await app.render();
    Array.from(root.querySelectorAll<HTMLButtonElement>("[data-area-pick]"))
      .find((btn) => btn.textContent?.includes("Long Beach, Washington"))!
      .click();
    await vi.waitFor(() => {
      expect(JSON.parse(localStorage.getItem(AREA_V2_STORAGE_KEY) ?? "null")?.areaId).toBe("wa-333333333333");
      expect(location.hash).toMatch(/^#\/home(?:\?|$)/);
      expect(root.querySelector('[data-tab="home"][aria-current="page"]')).toBeTruthy();
    });

    const geo = geoStub("granted", [-123.97, 45.82]);
    pauseDeletes = true;
    history.replaceState(null, "", "#/areas");
    await app.render();
    root.querySelector<HTMLButtonElement>('[data-delete-area="wa-333333333333"]')!.click();
    root.querySelector<HTMLButtonElement>("[data-delete-confirm]")!.click();
    await deleteStarted;

    history.replaceState(null, "", "#/nav?start=1");
    await app.render();
    await vi.waitFor(() => {
      expect(mapHandles.length).toBeGreaterThan(0);
      expect(isNavActive()).toBe(true);
    });
    const navMap = mapHandles[mapHandles.length - 1]!;
    expect(geo.liveWatches()).toBe(1);

    releaseDelete();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(navMap.destroyed).toBe(false);
    expect(geo.liveWatches()).toBe(1);
    expect(isNavActive()).toBe(true);
    expect(location.hash.startsWith("#/nav")).toBe(true);

    history.replaceState(null, "", "#/details");
    await app.render();
    root.querySelector<HTMLButtonElement>("[data-stop-open]")!.click();
    root.querySelector<HTMLButtonElement>("[data-stop-confirm]")!.click();
    await vi.waitFor(() => {
      expect(isNavActive()).toBe(false);
      expect(location.hash.startsWith("#/area")).toBe(true);
      expect(root.querySelector("[data-area-deleted-notice]")?.textContent).toContain("Long Beach was deleted");
    });

    Array.from(root.querySelectorAll<HTMLButtonElement>("[data-area-pick]"))
      .find((btn) => btn.textContent?.includes("Seaside, Oregon"))!
      .click();
    await vi.waitFor(() => {
      expect(JSON.parse(localStorage.getItem(AREA_V2_STORAGE_KEY) ?? "null")?.areaId).toBe("or-111111111111");
      expect(location.hash).toMatch(/^#\/home(?:\?|$)/);
      expect(root.querySelector('[data-tab="home"][aria-current="page"]')).toBeTruthy();
    });

    pauseDeletes = false;
    history.replaceState(null, "", "#/areas");
    await app.render();
    root.querySelector<HTMLButtonElement>('[data-delete-area="or-111111111111"]')!.click();
    root.querySelector<HTMLButtonElement>("[data-delete-confirm]")!.click();
    await vi.waitFor(() => {
      expect(location.hash.startsWith("#/area")).toBe(true);
      expect(root.querySelector("[data-area-deleted-notice]")?.textContent).toContain("Seaside was deleted");
    });
    expect(isNavActive()).toBe(false);
    expect(localStorage.getItem(AREA_V2_STORAGE_KEY)).toBeNull();

    app.destroy();
  });

  it("5. A picker tap never silently does nothing, including when swaps are held during a real trip", async () => {
    const { key, orPack, waPack } = await makeSignedAreaPacks("k-r3-t5");
    const routes = new Map<string, Uint8Array>();
    routes.set(new URL("packs/index.json", BASE_URL).href, encodeJson(mockIndexRaw));
    mountPackRoutes(routes, BASE_URL, "packs/or-111111111111/", orPack);
    mountPackRoutes(routes, BASE_URL, "packs/wa-333333333333/", waPack);

    const { fetch: fakeFetch, calls } = createFakeFetch(routes);
    const parsedCatalog = parsePackCatalog(mockIndexRaw);
    const caches = new FakeCacheStorage();
    const store = memoryStore();

    const preDownloads = createAreaDownloads({
      fetch: fakeFetch,
      caches,
      store,
      baseUrl: BASE_URL,
      expectedOrigin: "https://evacup.test",
      verifySignature: key.verifySignature,
      activeAreaId: () => undefined,
      onActiveRemoved: () => {},
    });
    await preDownloads.download({
      areaId: "or-111111111111",
      name: "Seaside",
      dir: "packs/or-111111111111/",
    });
    await preDownloads.download({
      areaId: "wa-333333333333",
      name: "Long Beach",
      dir: "packs/wa-333333333333/",
    });
    calls.length = 0;

    localStorage.setItem(
      AREA_V2_STORAGE_KEY,
      JSON.stringify({ areaId: "or-111111111111", placeId: "4165950", source: "chosen" }),
    );
    geoStub("granted", [-123.97, 45.82]);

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

    history.replaceState(null, "", "#/nav?start=1");
    await app.render();
    await vi.waitFor(() => {
      expect(isNavActive()).toBe(true);
      expect(mapHandles.length).toBeGreaterThan(0);
    });

    history.replaceState(null, "", "#/area");
    await app.render();
    Array.from(root.querySelectorAll<HTMLButtonElement>("[data-area-pick]"))
      .find((btn) => btn.textContent?.includes("Long Beach, Washington"))!
      .click();

    await vi.waitFor(() => {
      const notice = root.querySelector("[data-area-pending-notice]");
      expect(notice).toBeTruthy();
      expect(notice?.textContent).toContain("Long Beach, Washington");
      expect(notice?.textContent).toContain("after directions end");
    });
    expect(isNavActive()).toBe(true);
    expect(JSON.parse(localStorage.getItem(AREA_V2_STORAGE_KEY) ?? "null")?.areaId).toBe("or-111111111111");

    history.replaceState(null, "", "#/nav");
    await app.render();
    const gotItBtn = root.querySelector<HTMLButtonElement>("[data-start-card-gotit]");
    if (gotItBtn) {
      gotItBtn.click();
      await vi.waitFor(() => {
        expect(root.querySelector("[data-start-card]")).toBeNull();
        expect(root.querySelector("[data-arrived]")).toBeTruthy();
      });
    }
    root.querySelector<HTMLElement>("[data-arrived]")!.click();
    await vi.waitFor(() => {
      expect(isNavActive()).toBe(false);
      expect(JSON.parse(localStorage.getItem(AREA_V2_STORAGE_KEY) ?? "null")?.areaId).toBe("wa-333333333333");
      expect(location.hash).toMatch(/^#\/home(?:\?|$)/);
      expect(root.querySelector('[data-tab="home"][aria-current="page"]')).toBeTruthy();
    });

    history.replaceState(null, "", "#/area");
    await app.render();
    let cbBtn: HTMLButtonElement | undefined;
    await vi.waitFor(() => {
      expect(root.querySelector("[data-area-pending-notice]")).toBeNull();
      cbBtn = Array.from(root.querySelectorAll<HTMLButtonElement>("[data-area-pick]")).find((btn) =>
        btn.textContent?.includes("Cannon Beach, Oregon"),
      );
      expect(cbBtn).toBeTruthy();
    });
    // Cannon Beach is not mounted on the test server, so auto-download surfaces a visible error notice
    // rather than silently doing nothing.
    cbBtn!.click();
    await vi.waitFor(() => {
      expect(root.querySelector("[data-area-error-notice]")).toBeTruthy();
    });
    expect(calls.length).toBeGreaterThan(0);

    app.destroy();
  });
});
