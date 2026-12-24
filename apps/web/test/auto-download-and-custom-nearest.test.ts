// @vitest-environment-options { "url": "https://evacup.test/" }
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createCoreAdapter } from "../src/adapter/coreAdapter";
import { parsePackCatalog } from "../src/adapter/packAssets";
import { memoryPackSource } from "../src/adapter/packSource";
import { memoryStore } from "../src/adapter/storage";
import { AREA_V2_STORAGE_KEY } from "../src/area/areaRegistry";
import { bootstrapApp } from "../src/bootstrap";
import { ROUGH_LOCATION_OPTIONS } from "../src/location/locationSource";
import { alertFixtures } from "./area-test-pack";
import {
  buildSignedTestPack,
  createFakeFetch,
  encodeJson,
  FakeCacheStorage,
  generateTestSigningKey,
  mountPackRoutes,
  sha256Hex,
} from "./offline-helpers";
import type { LngLat } from "../src/adapter/types";

const BASE_URL = "https://evacup.test/";

const longBeachCatalog = {
  version: 3,
  areas: [
    {
      areaId: "wa-7f4c2b8a91e0",
      name: "Long Beach",
      region: "Long Beach, Washington",
      state: "WA",
      dir: "packs/long-beach-wa/",
      bounds: [-124.11, 46.27, -123.95, 46.68],
      pickablePlaces: [
        { placeId: "5333000", name: "Ilwaco", coordinates: [-124.026732, 46.312687] },
        { placeId: "5340070", name: "Long Beach", coordinates: [-124.057812, 46.361934] },
        { placeId: "5350535", name: "Ocean Park", coordinates: [-124.041381, 46.496743] },
        { placeId: "gnis:1512544", name: "Oysterville", coordinates: [-124.0282197, 46.5489871] },
      ],
      labelOnlyPlaces: [],
      counts: { far: 0, bridgeDependent: 0, tightTiming: 0 },
      zoneSemantics: "modeled-inundation",
      disclaimerSet: "wadnr-wa",
      alerts: {
        nwsAreas: ["WA"],
        alertZones: ["WAZ517", "WAC049"],
        ntwcSegments: [["Washington", "Pacific"]],
      },
      lineage: "long-beach-wa",
      bytes: 4096,
    },
  ],
} as const;

async function setupLongBeachServer(keyId: string) {
  const key = await generateTestSigningKey(keyId);
  // Real pack uses legacy packId "long-beach-wa" while v3 catalog uses areaId "wa-7f4c2b8a91e0" + lineage "long-beach-wa".
  const pack = await buildSignedTestPack({
    packId: "long-beach-wa",
    region: "Long Beach, Washington",
    builtAt: "2026-12-20T22:18:09Z",
    townName: "Long Beach",
    state: "WA",
    countyName: "Pacific County",
    signingKey: key,
    basemapSize: 128,
  });
  const routes = new Map<string, Uint8Array>();
  routes.set(new URL("packs/index.json", BASE_URL).href, encodeJson(longBeachCatalog));
  mountPackRoutes(routes, BASE_URL, "packs/long-beach-wa/", pack);
  return { key, pack, routes, parsedCatalog: parsePackCatalog(longBeachCatalog) };
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  history.replaceState(null, "", "#/home");
  document.body.innerHTML = "";
});

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

describe("EvacUp auto-download (GPS/rough & entered location) + evac zones", () => {
  it("auto-selects and auto-downloads the matching area pack and zones.json from a rough cell-tower location", async () => {
    const { key, routes, parsedCatalog } = await setupLongBeachServer("k-auto-rough");
    const { fetch: fakeFetch, calls } = createFakeFetch(routes);
    const oceanParkCoord: LngLat = [-124.041381, 46.496743];
    const getCurrentPosition = vi.fn<Geolocation["getCurrentPosition"]>((ok) => {
      ok({
        coords: {
          latitude: oceanParkCoord[1],
          longitude: oceanParkCoord[0],
          accuracy: 4_500,
          altitude: null,
          altitudeAccuracy: null,
          heading: null,
          speed: null,
          toJSON() { return this; },
        },
        timestamp: Date.now(),
        toJSON() { return this; },
      } as GeolocationPosition);
    });
    vi.stubGlobal("navigator", {
      ...navigator,
      permissions: { query: async () => ({ state: "granted" }) as PermissionStatus },
      geolocation: { getCurrentPosition, watchPosition: vi.fn(() => 1), clearWatch: vi.fn() },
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
      fetchCatalog: async () => parsedCatalog,
      desktopMinWidth: 10_000,
    });

    await vi.waitFor(() => {
      const saved = JSON.parse(localStorage.getItem(AREA_V2_STORAGE_KEY) ?? "null");
      expect(saved?.areaId).toBe("wa-7f4c2b8a91e0");
      expect(saved?.placeId).toBe("5350535");
      expect(saved?.source).toBe("detected");
      expect(location.hash).toMatch(/^#\/home(?:\?|$)/);
    });

    // Area detection requests rough location (enableHighAccuracy: false) so cell-tower fixes work indoors.
    expect(getCurrentPosition).toHaveBeenCalled();
    expect(getCurrentPosition.mock.calls[0]?.[2]).toEqual(ROUGH_LOCATION_OPTIONS);

    // Pack + evacuation zones (zones.json) were downloaded and verified, with zero coordinates leaked.
    expect(calls.some((c) => c.url.endsWith("/packs/long-beach-wa/zones.json"))).toBe(true);
    expect(calls.some((c) => c.url.endsWith("/packs/long-beach-wa/safe-points.json"))).toBe(true);
    for (const call of calls) {
      expect(new URL(call.url).search).toBe("");
      expect(call.url).not.toContain("46.49");
      expect(call.url).not.toContain("-124.04");
      expect(call.init?.credentials).toBe("same-origin");
      expect(call.init?.referrerPolicy).toBe("no-referrer");
    }

    app.destroy();
  });

  it("entering a location in search (e.g. Oysterville) and pressing Enter auto-downloads the area pack and evac zones", async () => {
    const { key, routes, parsedCatalog } = await setupLongBeachServer("k-auto-enter");
    const { fetch: fakeFetch, calls } = createFakeFetch(routes);
    vi.stubGlobal("navigator", {
      ...navigator,
      permissions: { query: async () => ({ state: "denied" }) as PermissionStatus },
      geolocation: { getCurrentPosition: vi.fn(), watchPosition: vi.fn(() => 1), clearWatch: vi.fn() },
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
      fetchCatalog: async () => parsedCatalog,
      desktopMinWidth: 10_000,
    });

    // Location denied -> stays cleanly on area picker without getting stuck or fetching any pack yet.
    expect(location.hash.startsWith("#/area")).toBe(true);
    expect(calls).toHaveLength(0);

    const input = root.querySelector<HTMLInputElement>("[data-area-search]")!;
    input.value = "Oysterville";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    expect(root.querySelectorAll("[data-area-results] [data-area-pick]")).toHaveLength(1);

    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));

    await vi.waitFor(() => {
      const saved = JSON.parse(localStorage.getItem(AREA_V2_STORAGE_KEY) ?? "null");
      expect(saved?.areaId).toBe("wa-7f4c2b8a91e0");
      expect(saved?.placeId).toBe("gnis:1512544");
      expect(saved?.source).toBe("chosen");
      expect(location.hash).toMatch(/^#\/home(?:\?|$)/);
    });

    expect(calls.some((c) => c.url.endsWith("/packs/long-beach-wa/zones.json"))).toBe(true);
    for (const call of calls) {
      expect(new URL(call.url).search).toBe("");
      expect(call.init?.credentials).toBe("same-origin");
      expect(call.init?.referrerPolicy).toBe("no-referrer");
    }

    app.destroy();
  });

  it("shows a clear out-of-coverage message when location is outside all covered areas without getting stuck", async () => {
    const { key, routes, parsedCatalog } = await setupLongBeachServer("k-auto-outside");
    const { fetch: fakeFetch, calls } = createFakeFetch(routes);
    // Seattle coordinates (outside Long Beach, WA bounds)
    const seattleCoord: LngLat = [-122.3321, 47.6062];
    vi.stubGlobal("navigator", {
      ...navigator,
      permissions: { query: async () => ({ state: "granted" }) as PermissionStatus },
      geolocation: {
        getCurrentPosition: vi.fn<Geolocation["getCurrentPosition"]>((ok) => {
          ok({
            coords: {
              latitude: seattleCoord[1],
              longitude: seattleCoord[0],
              accuracy: 100,
              altitude: null,
              altitudeAccuracy: null,
              heading: null,
              speed: null,
              toJSON() { return this; },
            },
            timestamp: Date.now(),
            toJSON() { return this; },
          } as GeolocationPosition);
        }),
        watchPosition: vi.fn(() => 1),
        clearWatch: vi.fn(),
      },
    });

    const root = document.createElement("div");
    document.body.appendChild(root);

    const app = await bootstrapApp(root, {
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

    await vi.waitFor(() => {
      expect(root.textContent).toContain("You're outside EvacUp's map areas");
    });
    expect(location.hash.startsWith("#/area")).toBe(true);
    expect(calls).toHaveLength(0);
    // User can still search/pick a covered area right away.
    expect(root.querySelector("[data-area-search]")).toBeTruthy();
    expect(root.querySelectorAll("[data-area-pick]").length).toBeGreaterThan(0);

    app.destroy();
  });
});

describe("GO NOW automatic nearest-point selection with custom evacuation points", () => {
  async function makeRoutingPack() {
    // Hazard zone covers lon [-124.08, -124.04], lat [46.34, 46.38].
    // Graph runs west-to-east along lat 46.36:
    //   nStart (-124.07, 46.36) -> nDanger (-124.05, 46.36) [in zone]
    //   -> nSafeCustom (-124.03, 46.36) [outside zone, closer]
    //   -> nOfficial (-124.00, 46.36) [outside zone, farther]
    const zones = {
      zones: [
        {
          id: "z-local",
          hazard: "tsunami",
          sourceId: "wadnr-ds22",
          tsunamiSource: "local",
          zoneSemantics: "modeled-inundation",
          geometry: {
            type: "Polygon",
            coordinates: [[
              [-124.08, 46.34],
              [-124.04, 46.34],
              [-124.04, 46.38],
              [-124.08, 46.38],
              [-124.08, 46.34],
            ]],
          },
        },
      ],
    };
    const safePoints = {
      safePoints: [
        {
          id: "official-far",
          sourceId: "wadnr-ds22",
          kind: "assembly-area",
          tier: 1,
          name: "Official High Ground",
          coordinates: [-124.00, 46.36],
        },
      ],
    };
    const graph = {
      nodes: [
        { id: "nStart", coordinates: [-124.07, 46.36], elevationM: 3 },
        { id: "nDanger", coordinates: [-124.05, 46.36], elevationM: 4 },
        { id: "nSafeCustom", coordinates: [-124.03, 46.36], elevationM: 25 },
        { id: "nOfficial", coordinates: [-124.00, 46.36], elevationM: 35 },
      ],
      edges: [
        { id: "e1", from: "nStart", to: "nDanger", lengthM: 1500, modes: ["walk", "drive"], flags: [], name: "Beach Rd" },
        { id: "e2", from: "nDanger", to: "nSafeCustom", lengthM: 1500, modes: ["walk", "drive"], flags: [], name: "Hill Rd" },
        { id: "e3", from: "nSafeCustom", to: "nOfficial", lengthM: 2500, modes: ["walk", "drive"], flags: [], name: "Ridge Rd" },
      ],
    };
    const zonesBytes = encodeJson(zones);
    const safePointsBytes = encodeJson(safePoints);
    const graphBytes = encodeJson(graph);
    const manifest = {
      schemaVersion: 2,
      packId: "test-custom-nearest",
      region: "Long Beach, Washington",
      builtAt: "2026-12-20T00:00:00Z",
      bounds: [-124.09, 46.33, -123.99, 46.39],
      files: [
        { path: "zones.json", sha256: await sha256Hex(zonesBytes), bytes: zonesBytes.byteLength, class: "S" },
        { path: "safe-points.json", sha256: await sha256Hex(safePointsBytes), bytes: safePointsBytes.byteLength, class: "S" },
        { path: "graph.json", sha256: await sha256Hex(graphBytes), bytes: graphBytes.byteLength, class: "S" },
      ],
      sources: [{ id: "wadnr-ds22", dataset: "WA DNR", version: "1", license: "Apache-2.0", attribution: "WA DNR" }],
      signature: { algorithm: "Ed25519", keyId: "unsigned-test", value: "" },
    };
    const files: Record<string, Uint8Array> = {
      "manifest.json": encodeJson(manifest),
      "zones.json": zonesBytes,
      "safe-points.json": safePointsBytes,
      "graph.json": graphBytes,
    };
    return memoryPackSource(files);
  }

  it("automatically routes GO NOW to a safe custom point when it is closer than official assembly areas", async () => {
    const store = memoryStore();
    const core = createCoreAdapter({
      pack: await makeRoutingPack(),
      pmtilesUrl: "",
      allowUnsigned: true,
      store,
    });
    const start: LngLat = [-124.07, 46.36];

    // Before adding a custom point, GO NOW picks the official assembly area.
    const initialRoute = await core.getRoute("go-now", start);
    expect(initialRoute.destinationId).toBe("official-far");
    expect(initialRoute.destinationCustom).toBe(false);

    // Add a safe custom point outside the tsunami hazard zone, closer than the official point.
    const safeCustom = await core.addCustomPoint({
      name: "Family Hilltop",
      location: [-124.03, 46.36],
    });

    const route = await core.getRoute("go-now", start);
    expect(route.destinationId).toBe(safeCustom.id);
    expect(route.destinationName).toBe("Family Hilltop");
    expect(route.destinationCustom).toBe(true);

    const nearest = await core.getNearestPoint(start);
    expect(nearest?.id).toBe(safeCustom.id);
  });

  it("excludes a danger-zone custom point from automatic GO NOW selection even if closer (and even with a stale inZone=false flag)", async () => {
    const store = memoryStore();
    const core = createCoreAdapter({
      pack: await makeRoutingPack(),
      pmtilesUrl: "",
      allowUnsigned: true,
      store,
    });
    const start: LngLat = [-124.07, 46.36];

    // Add a custom point INSIDE the tsunami hazard zone, much closer than the official point.
    const dangerCustom = await core.addCustomPoint({
      name: "Beach Parking Lot",
      location: [-124.05, 46.36],
    });
    // Tamper with stored inZone flag to prove defaultWalkRoute checks live zone polygons, not stale flags.
    const raw = JSON.parse(store.get("evacup.points.custom.v1") ?? "[]");
    raw[0].inZone = false;
    store.set("evacup.points.custom.v1", JSON.stringify(raw));

    // Automatic GO NOW routing must ignore the danger-zone custom point and route to the official safe point.
    const autoRoute = await core.getRoute("go-now", start);
    expect(autoRoute.destinationId).toBe("official-far");
    expect(autoRoute.destinationCustom).toBe(false);

    const nearest = await core.getNearestPoint(start);
    expect(nearest?.id).toBe("official-far");

    // Manual "Go here" routing to that custom point still works when explicitly chosen by the user.
    const manualRoute = await core.getRouteTo(dangerCustom.id, start);
    expect(manualRoute.destinationId).toBe(dangerCustom.id);
    expect(manualRoute.destinationInHazardZone).toBe(true);
  });
});
