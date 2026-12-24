// @vitest-environment-options { "url": "https://evacup.test/" }
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createBrowserCoreAdapter } from "../src/adapter/browserPack";
import { createCoreAdapter } from "../src/adapter/coreAdapter";
import { parsePackCatalog } from "../src/adapter/packAssets";
import { memoryPackSource } from "../src/adapter/packSource";
import { memoryStore } from "../src/adapter/storage";
import { AREA_V2_STORAGE_KEY, areaSemanticsPresentation } from "../src/area/areaRegistry";
import { AREA_STORAGE_KEY } from "../src/area/areaState";
import { bootstrapApp } from "../src/bootstrap";
import { pointCardHtml } from "../src/map/pointCard";
import { navPhoneScreen } from "../src/screens/nav";
import { mapTabScreen } from "../src/tabs/mapTab";
import { dangerZoneLegendHtml } from "../src/ui/dangerZoneToggle";
import { addDangerZoneLayers, addSafePointLayers } from "../src/ui/map";
import { alertFixtures } from "./area-test-pack";
import {
  buildSignedTestPack,
  createFakeFetch,
  encodeJson,
  FakeCacheStorage,
  generateTestSigningKey,
  mountPackRoutes,
  sha256Hex,
  type BuiltTestPack,
} from "./offline-helpers";
import { packSignaturePayload, type PackManifest } from "@evacup/core";

const here = path.dirname(fileURLToPath(import.meta.url));
const BASE_URL = "https://evacup.test/";
const PLAIN_FRAME = { frame: false, mockPill: false };
const mockIndexRaw = JSON.parse(
  readFileSync(path.join(here, "fixtures/c1/mock-areas-index.json"), "utf8"),
);

async function buildSignedWaPackWithTier2(
  key: Awaited<ReturnType<typeof generateTestSigningKey>>,
): Promise<BuiltTestPack> {
  const base = await buildSignedTestPack({
    packId: "wa-333333333333",
    region: "Long Beach, Washington",
    builtAt: "2026-06-05T00:00:00Z",
    townName: "Long Beach",
    state: "WA",
    countyName: "Pacific County",
    signingKey: key,
    basemapSize: 96,
  });

  const zonesBytes = encodeJson({
    zones: [
      {
        id: "z-wa-1",
        hazard: "tsunami",
        sourceId: "wadnr-ds22",
        tsunamiSource: "local",
        zoneSemantics: "modeled-inundation",
        geometry: {
          type: "Polygon",
          coordinates: [
            [
              [-124.08, 46.30],
              [-124.02, 46.30],
              [-124.02, 46.50],
              [-124.08, 46.50],
              [-124.08, 46.30],
            ],
          ],
        },
      },
      {
        id: "z-wa-out",
        hazard: "tsunami",
        sourceId: "wadnr-ds22",
        outsideHazard: true,
        zoneSemantics: "modeled-inundation",
        geometry: {
          type: "Polygon",
          coordinates: [
            [
              [-124.02, 46.30],
              [-123.99, 46.30],
              [-123.99, 46.50],
              [-124.02, 46.50],
              [-124.02, 46.30],
            ],
          ],
        },
      },
    ],
  });

  const safePointsBytes = encodeJson({
    safePoints: [
      {
        id: "wa-t1",
        sourceId: "wadnr-ds22",
        kind: "assembly-area",
        tier: 1,
        name: "Long Beach High Ground",
        coordinates: [-124.01, 46.35],
      },
      {
        id: "wa-t2",
        sourceId: "wadnr-brochure",
        kind: "published-local-assembly-area",
        tier: 2,
        name: "Ocean Park Published Area",
        attribution: "Washington DNR, Tsunami Evacuation, Ocean Park and Vicinity (2014)",
        // Outside the synthetic hazard square (lng -124.08..-124.02): official points deep inside
        // the hazard are no longer auto-added, and this test is about tier-2 marker styling.
        coordinates: [-124.01, 46.49],
      },
    ],
  });

  const graphBytes = encodeJson({
    nodes: [
      { id: "n1", coordinates: [-124.05, 46.35], elevationM: 4 },
      { id: "n2", coordinates: [-124.01, 46.35], elevationM: 38 },
    ],
    edges: [
      {
        id: "e1",
        from: "n1",
        to: "n2",
        lengthM: 320,
        modes: ["walk"],
        flags: [],
        name: "Pacific Ave",
      },
    ],
  });

  const filesMap: Record<string, Uint8Array> = {
    ...base.files,
    "zones.json": zonesBytes,
    "safe-points.json": safePointsBytes,
    "graph.json": graphBytes,
  };

  const manifestFiles = await Promise.all(
    base.manifest.files.map(async (f) => {
      const bytes = filesMap[f.path]!;
      return {
        ...f,
        bytes: bytes.byteLength,
        sha256: await sha256Hex(bytes),
      };
    }),
  );

  const unsignedManifest: PackManifest = {
    ...base.manifest,
    bounds: [-124.1, 46.28, -123.99, 46.56],
    sources: [
      {
        id: "wadnr-ds22",
        dataset: "WA DNR DS-22",
        version: "1",
        license: "Public Domain",
        attribution: "Washington Geological Survey DS-22",
        disclaimerSet: "wadnr-wa",
        zoneSemantics: "modeled-inundation",
      },
      {
        id: "wadnr-brochure",
        dataset: "WA DNR Published Local Assembly Areas",
        version: "1",
        license: "Public Domain",
        attribution: "Washington DNR, Tsunami Evacuation, Ocean Park and Vicinity (2014)",
        disclaimerSet: "wadnr-wa",
      },
    ],
    files: manifestFiles,
    signature: {
      algorithm: "Ed25519",
      keyId: key.keyId,
      value: "",
    },
  };

  const payload = Uint8Array.from(packSignaturePayload(unsignedManifest));
  const sig = new Uint8Array(
    await crypto.subtle.sign("Ed25519", key.keyPair.privateKey, payload),
  );
  const manifest: PackManifest = {
    ...unsignedManifest,
    signature: {
      ...unsignedManifest.signature,
      value: btoa(String.fromCharCode(...sig)),
    },
  };
  const manifestBytes = encodeJson(manifest);
  filesMap["manifest.json"] = manifestBytes;

  return { manifest, files: filesMap, manifestBytes: manifestBytes.byteLength };
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  document.body.innerHTML = "";
  history.replaceState(null, "", "#/home");
});

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
  sessionStorage.clear();
  document.body.innerHTML = "";
});

describe("B1 production bootstrap, M4 pack switching/delete, m5 unknown areaId, and M5 WA wiring", () => {
  it("main.ts delegates to bootstrapApp", () => {
    const mainSource = readFileSync(path.resolve(here, "../src/main.ts"), "utf8");
    expect(mainSource).toContain("bootstrapApp");
  });

  it("B1 + M4: bootstrapApp wires real AreaDownloads, catalog, pack switching, and active-area deletion", async () => {
    const key = await generateTestSigningKey("k-b1-m4");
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
    const waPack = await buildSignedWaPackWithTier2(key);

    const routes = new Map<string, Uint8Array>();
    routes.set(new URL("packs/index.json", BASE_URL).href, encodeJson(mockIndexRaw));
    mountPackRoutes(routes, BASE_URL, "packs/or-111111111111/", orPack);
    mountPackRoutes(routes, BASE_URL, "packs/wa-333333333333/", waPack);

    const caches = new FakeCacheStorage();
    await caches.open("evacup-area-staging__or-stale__0000111122223333");
    const store = memoryStore();
    const { fetch: fakeFetch } = createFakeFetch(routes);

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

    // Startup cleanup() ran and removed the orphaned staging cache.
    await vi.waitFor(async () => {
      expect(await caches.has("evacup-area-staging__or-stale__0000111122223333")).toBe(false);
    });

    // Open #/areas: catalog is wired and downloading both areas updates list and total.
    history.replaceState(null, "", "#/areas");
    await app.render();
    root.querySelector<HTMLButtonElement>("[data-toggle-catalog]")!.click();
    expect(root.querySelector('[data-start-download="or-111111111111"]')).toBeTruthy();
    expect(root.querySelector('[data-start-download="wa-333333333333"]')).toBeTruthy();

    root.querySelector<HTMLButtonElement>('[data-start-download="or-111111111111"]')!.click();
    await vi.waitFor(() => {
      expect(root.querySelector('[data-downloaded-row="or-111111111111"]')).toBeTruthy();
    });
    root.querySelector<HTMLButtonElement>('[data-start-download="wa-333333333333"]')!.click();
    await vi.waitFor(() => {
      expect(root.querySelector('[data-downloaded-row="wa-333333333333"]')).toBeTruthy();
    });
    expect(root.querySelector("[data-downloads-total]")?.textContent).not.toContain("0 areas");

    // Pick Seaside in #/area -> points screen shows Seaside's point.
    history.replaceState(null, "", "#/area");
    await app.render();
    const seasidePick = Array.from(root.querySelectorAll<HTMLButtonElement>("[data-area-pick]")).find(
      (btn) => btn.textContent?.includes("Seaside, Oregon"),
    )!;
    seasidePick.click();
    await vi.waitFor(() => {
      expect(JSON.parse(localStorage.getItem(AREA_V2_STORAGE_KEY) ?? "null")?.areaId).toBe("or-111111111111");
    });

    history.replaceState(null, "", "#/points");
    await app.render();
    expect(root.textContent).toContain("Seaside High Ground");
    expect(root.textContent).not.toContain("Long Beach High Ground");

    // Switch to Long Beach in #/area -> core adapter swaps and points screen shows Long Beach's points.
    history.replaceState(null, "", "#/area");
    await app.render();
    const waPick = Array.from(root.querySelectorAll<HTMLButtonElement>("[data-area-pick]")).find(
      (btn) => btn.textContent?.includes("Long Beach, Washington"),
    )!;
    waPick.click();
    await vi.waitFor(() => {
      expect(JSON.parse(localStorage.getItem(AREA_V2_STORAGE_KEY) ?? "null")?.areaId).toBe("wa-333333333333");
    });

    history.replaceState(null, "", "#/points");
    await app.render();
    expect(root.textContent).toContain("Long Beach High Ground");
    expect(root.textContent).not.toContain("Seaside High Ground");

    // Delete active WA area -> clears BOTH v1 and v2 choices via real clearStoredAreaChoiceV2 wiring,
    // routes to #/area, and never reads the deleted cache again.
    localStorage.setItem(AREA_STORAGE_KEY, JSON.stringify({ packId: "wa-333333333333", kind: "town", name: "Long Beach", source: "chosen" }));
    history.replaceState(null, "", "#/areas");
    await app.render();
    expect(root.querySelector('[data-downloaded-row="wa-333333333333"] [data-area-in-use]')).toBeTruthy();

    const waCacheName = (await caches.keys()).find((k) => k.startsWith("evacup-area-wa-333333333333__"))!;
    expect(waCacheName).toBeTruthy();
    const openSpy = vi.spyOn(caches, "open");

    root.querySelector<HTMLButtonElement>('[data-delete-area="wa-333333333333"]')!.click();
    root.querySelector<HTMLButtonElement>("[data-delete-confirm]")!.click();

    await vi.waitFor(() => {
      expect(location.hash).toBe("#/area");
    });
    expect(localStorage.getItem(AREA_V2_STORAGE_KEY)).toBeNull();
    expect(localStorage.getItem(AREA_STORAGE_KEY)).toBeNull();
    expect(await caches.has(waCacheName)).toBe(false);

    openSpy.mockClear();
    await app.render();
    expect(openSpy.mock.calls.some(([name]) => name === waCacheName)).toBe(false);

    // Picking an area whose pack is unavailable surfaces an error without selecting it (fail-closed).
    const cannonPick = Array.from(root.querySelectorAll<HTMLButtonElement>("[data-area-pick]")).find(
      (btn) => btn.textContent?.includes("Cannon Beach, Oregon"),
    )!;
    cannonPick.click();
    await vi.waitFor(() => {
      expect(root.querySelector("[data-area-error-notice]")).toBeTruthy();
    });
    expect(localStorage.getItem(AREA_V2_STORAGE_KEY)).toBeNull();

    // M4 far-from banner "Switch to {areaName}" swaps core adapter and changes points/routes.
    // Re-download WA, select OR, then trigger Switch to Long Beach from the far-from banner.
    history.replaceState(null, "", "#/areas");
    await app.render();
    if (root.querySelector("[data-downloads-catalog]")?.hasAttribute("hidden")) {
      root.querySelector<HTMLButtonElement>("[data-toggle-catalog]")!.click();
    }
    root.querySelector<HTMLButtonElement>('[data-start-download="wa-333333333333"]')!.click();
    await vi.waitFor(() => {
      expect(root.querySelector('[data-downloaded-row="wa-333333333333"]')).toBeTruthy();
    });

    history.replaceState(null, "", "#/area");
    await app.render();
    const seasidePick2 = Array.from(root.querySelectorAll<HTMLButtonElement>("[data-area-pick]")).find(
      (btn) => btn.textContent?.includes("Seaside, Oregon"),
    )!;
    seasidePick2.click();
    await vi.waitFor(() => {
      expect(JSON.parse(localStorage.getItem(AREA_V2_STORAGE_KEY) ?? "null")?.areaId).toBe("or-111111111111");
    });

    // Inject a synthetic switch button matching the far-from banner action and click it to verify pack swap.
    history.replaceState(null, "", "#/home");
    await app.render();
    const switchBtn = document.createElement("button");
    switchBtn.type = "button";
    switchBtn.dataset.farAction = "switch";
    switchBtn.dataset.farAreaId = "wa-333333333333";
    root.appendChild(switchBtn);
    switchBtn.click();
    await vi.waitFor(() => {
      expect(JSON.parse(localStorage.getItem(AREA_V2_STORAGE_KEY) ?? "null")?.areaId).toBe("wa-333333333333");
    });

    history.replaceState(null, "", "#/points");
    await app.render();
    expect(root.textContent).toContain("Long Beach High Ground");
    expect(root.textContent).not.toContain("Seaside High Ground");

    app.destroy();
  });

  it("B1: catalog fetch failure does not break startup when bundled pack is available, and total failure lands on #/no-data", async () => {
    const key = await generateTestSigningKey("k-b1-fallback");
    const bundledPack = await buildSignedTestPack({
      packId: "or-111111111111",
      region: "Seaside, Oregon",
      builtAt: "2026-06-01T00:00:00Z",
      townName: "Seaside",
      state: "OR",
      countyName: "Clatsop County",
      signingKey: key,
    });
    const routes = new Map<string, Uint8Array>();
    mountPackRoutes(routes, BASE_URL, "packs/or-111111111111/", bundledPack);
    const { fetch: fakeFetch } = createFakeFetch(routes);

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
      env: { VITE_PACK_DIR: "packs/or-111111111111/" },
      fetchCatalog: async () => {
        throw new Error("catalog 500");
      },
      desktopMinWidth: 10_000,
    });

    expect(location.hash).not.toBe("#/no-data");
    expect(root.querySelector('[data-route-state="maps-check-failed"]')).toBeNull();
    app.destroy();

    // Total failure (no catalog, no bundled pack) -> #/no-data, never an all-clear.
    const rootFail = document.createElement("div");
    document.body.appendChild(rootFail);
    const failApp = await bootstrapApp(rootFail, {
      fetch: async () => {
        throw new Error("offline");
      },
      caches: new FakeCacheStorage(),
      store: memoryStore(),
      storage: localStorage,
      baseUrl: BASE_URL,
      verifySignature: key.verifySignature,
      alerts: alertFixtures,
      desktopMinWidth: 10_000,
    });
    expect(location.hash === "#/no-data" || location.hash.startsWith("#/area")).toBe(true);
    expect(rootFail.textContent).not.toContain("No active official alert");
    failApp.destroy();
  });

  it("m5: createBrowserCoreAdapter rejects unknown areaId instead of silently loading catalog.areas[0]", async () => {
    const key = await generateTestSigningKey("k-m5");
    const parsedCatalog = parsePackCatalog(mockIndexRaw);
    await expect(
      createBrowserCoreAdapter({
        areaId: "or-nonexistent-id",
        catalog: parsedCatalog,
        alerts: alertFixtures,
        verifySignature: key.verifySignature,
        baseUrl: BASE_URL,
      }),
    ).rejects.toThrow(/Unknown areaId/);
  });

  it("M5: wires areaSemanticsPresentation and tier2PointPresentation into legend, zone tint, map markers, and point card", async () => {
    const key = await generateTestSigningKey("k-m5-wa");
    const waPack = await buildSignedWaPackWithTier2(key);
    const waAdapter = createCoreAdapter({
      pack: memoryPackSource(waPack.files),
      alerts: alertFixtures,
      pmtilesUrl: "/packs/wa-333333333333/basemap.pmtiles",
      store: memoryStore(),
      verifySignature: key.verifySignature,
      allowUnsigned: false,
    });

    const layers = await waAdapter.getMapLayers();
    expect(layers.zoneSemantics).toBe("modeled-inundation");
    expect(layers.disclaimerSet).toBe("wadnr-wa");

    const waSem = areaSemanticsPresentation({
      zoneSemantics: layers.zoneSemantics!,
      disclaimerSet: layers.disclaimerSet!,
    });
    expect(waSem.showOutsideHazardGreenTint).toBe(false);

    // 1. Legend omits green outside-hazard swatch and uses WA modeled-inundation label (never "evacuation zone")
    const waLegend = dangerZoneLegendHtml(false, waSem);
    expect(waLegend).toContain("Modeled flooding area");
    expect(waLegend.toLowerCase()).not.toContain("evacuation zone");
    expect(waLegend).not.toContain("zl-outside");
    expect(waLegend).toContain('data-zone-semantics="modeled-inundation"');

    const mapHtml = mapTabScreen(PLAIN_FRAME, {
      scenario: "safe",
      practice: false,
      alert: { kind: "none-fresh", fresh: true, alertId: null, eventName: "", issuerLine: "" },
      zoneSemantics: waSem,
    });
    expect(mapHtml).toContain("Modeled flooding area");
    expect(mapHtml).not.toContain("zl-outside");

    const navRoute = await waAdapter.getRoute("go-now");
    const navHtml = navPhoneScreen(navRoute, PLAIN_FRAME, { zoneSemantics: waSem });
    expect(navHtml).toContain("Modeled flooding area");
    expect(navHtml).not.toContain("zl-outside");

    // 2. Map zone tint: WA does NOT add zones-outside-fill (no green tint), while OR DOES.
    const waAddedLayers: Array<{ id: string; paint?: Record<string, unknown> }> = [];
    const fakeWaMap = {
      addSource: () => {},
      addLayer: (l: { id: string; paint?: Record<string, unknown> }) => {
        waAddedLayers.push(l);
      },
      getLayer: (id: string) => waAddedLayers.find((l) => l.id === id),
      setLayoutProperty: () => {},
    };
    addDangerZoneLayers(fakeWaMap, layers.zones, waSem);
    expect(waAddedLayers.map((l) => l.id)).not.toContain("zones-outside-fill");
    expect(waAddedLayers.map((l) => l.id)).toContain("zones-fill");

    const orSem = areaSemanticsPresentation({ zoneSemantics: "evacuation-zone", disclaimerSet: "dogami-or" });
    const orAddedLayers: Array<{ id: string }> = [];
    const fakeOrMap = {
      addSource: () => {},
      addLayer: (l: { id: string }) => {
        orAddedLayers.push(l);
      },
      getLayer: (id: string) => orAddedLayers.find((l) => l.id === id),
      setLayoutProperty: () => {},
    };
    addDangerZoneLayers(fakeOrMap, layers.zones, orSem);
    expect(orAddedLayers.map((l) => l.id)).toContain("zones-outside-fill");

    // 3. Map safe-point markers: distinct layer for tier-2 with markerVariant filtering.
    const t1Feat = layers.safePoints.features.find((f) => f.properties.id === "wa-t1")!;
    const t2Feat = layers.safePoints.features.find((f) => f.properties.id === "wa-t2")!;
    expect(t1Feat.properties.markerVariant).toBe("tier-1");
    expect(t2Feat.properties.markerVariant).toBe("tier-2");

    const pointLayers: Array<{ id: string; paint?: Record<string, unknown>; filter?: unknown }> = [];
    addSafePointLayers(
      {
        addSource: () => {},
        addLayer: (l: { id: string; paint?: Record<string, unknown>; filter?: unknown }) => {
          pointLayers.push(l);
        },
      },
      layers.safePoints,
    );
    const tier1Layer = pointLayers.find((l) => l.id === "safe-points-dot")!;
    const tier2Layer = pointLayers.find((l) => l.id === "safe-points-tier2-dot")!;
    expect(tier1Layer).toBeTruthy();
    expect(tier2Layer).toBeTruthy();
    expect(tier1Layer.paint?.["circle-color"]).not.toBe(tier2Layer.paint?.["circle-color"]);

    // 4. Point card: tier-2 shows Approximate location. (never DOGAMI). "wa-t2" has no
    // source-ID point profile, so its free-text pack attribution is NOT promoted to a
    // source line (LAW-1: only Lawyer-controlled profile text goes on the card; the
    // attribution stays in credits/About).
    const points = await waAdapter.listPoints();
    const t2Point = points.find((p) => p.id === "wa-t2")!;
    const card = pointCardHtml(t2Point, "0.2 mi east");
    expect(card).toContain('data-point-tier="tier-2"');
    expect(card).toContain("Approximate location.");
    expect(card).not.toContain("data-point-source");
    expect(card).not.toContain("Washington DNR, Tsunami Evacuation, Ocean Park and Vicinity (2014)");
    expect(card).not.toContain("DOGAMI");
  });
});
