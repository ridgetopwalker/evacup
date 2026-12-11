// @vitest-environment-options { "url": "https://evacup.test/" }
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { mountMapSpy } = vi.hoisted(() => {
  const mountMapSpy = vi.fn(async (..._args: unknown[]) => ({
    destroy: vi.fn(),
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
  }));
  return { mountMapSpy };
});

vi.mock("../src/ui/map", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/ui/map")>();
  return { ...actual, mountMap: mountMapSpy };
});

import { createCoreAdapter } from "../src/adapter/coreAdapter";
import { parsePackCatalog } from "../src/adapter/packAssets";
import { memoryPackSource } from "../src/adapter/packSource";
import { memoryStore } from "../src/adapter/storage";
import type { EvacCoreAdapter, MapLayerData } from "../src/adapter/types";
import { createApp } from "../src/app";
import { AREA_V2_STORAGE_KEY, resolveAreaSemantics } from "../src/area/areaRegistry";
import { endNavSession } from "../src/tabs/navSession";
import { addDangerZoneLayers, mapZonePresentation } from "../src/ui/map";
import { geoStub } from "./area-geo-stub";
import { alertFixtures } from "./area-test-pack";
import { buildSignedTestPack, generateTestSigningKey } from "./offline-helpers";

/**
 * MAP-1 (WWD-34a fix loop 1): the legend, the map zone layers (Oregon's green
 * outside-hazard tint) and navigation use ONE resolved zone presentation. A
 * Washington catalog area whose pack declares dogami-or but omits zone semantics
 * normalizes to WA semantics (as 3bc5b92 did): no green tint, WA legend label.
 */

const here = path.dirname(fileURLToPath(import.meta.url));
const catalog = parsePackCatalog(
  JSON.parse(readFileSync(path.join(here, "fixtures/c1/mock-areas-index.json"), "utf8")),
);

/** Layer ids the real map.ts zone drawing adds for these layers (same call as mountMap). */
function zoneLayerIds(layers: MapLayerData): string[] {
  const ids: string[] = [];
  const fakeMap = {
    addSource: () => {},
    addLayer: (l: { id: string }) => {
      ids.push(l.id);
    },
    getLayer: (id: string) => ids.find((x) => x === id),
    setLayoutProperty: () => {},
  };
  addDangerZoneLayers(fakeMap, layers.zones, mapZonePresentation(layers));
  return ids;
}

function lastMountedLayers(): MapLayerData {
  const call = mountMapSpy.mock.calls[mountMapSpy.mock.calls.length - 1]!;
  return (call[2] as { layers: MapLayerData }).layers;
}

async function adapterWith(
  packId: string,
  region: string,
  state: "OR" | "WA",
  town: string,
  override: (layers: MapLayerData) => MapLayerData,
): Promise<EvacCoreAdapter> {
  const key = await generateTestSigningKey(`k-map1-${packId}`);
  const pack = await buildSignedTestPack({
    packId,
    region,
    builtAt: "2026-06-01T00:00:00Z",
    townName: town,
    state,
    countyName: state === "WA" ? "Pacific County" : "Clatsop County",
    signingKey: key,
    basemapSize: 64,
  });
  const core = createCoreAdapter({
    pack: memoryPackSource(pack.files),
    alerts: alertFixtures,
    pmtilesUrl: `/packs/${packId}/basemap.pmtiles`,
    store: memoryStore(),
    verifySignature: key.verifySignature,
    allowUnsigned: false,
  });
  return {
    ...core,
    getMapLayers: async () => override(await core.getMapLayers()),
  };
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  document.body.innerHTML = "";
  endNavSession();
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

describe("MAP-1: legend, map zone layers and nav share one resolved zone presentation", () => {
  it("resolveAreaSemantics: WA catalog + pack dogami-or without zone semantics -> WA; real Oregon unchanged; mismatch without a WA signal stays neutral", () => {
    const waCatalog = { zoneSemantics: "modeled-inundation", disclaimerSet: "wadnr-wa" } as const;
    const wa = resolveAreaSemantics({ disclaimerSet: "dogami-or" }, waCatalog)!;
    expect(wa.zoneSemantics).toBe("modeled-inundation");
    expect(wa.disclaimerSet).toBe("wadnr-wa");
    expect(wa.showOutsideHazardGreenTint).toBe(false);
    // Catalog with only the WA profile still wins over a pack-level dogami-or.
    expect(resolveAreaSemantics({ disclaimerSet: "dogami-or" }, { disclaimerSet: "wadnr-wa" })?.zoneSemantics)
      .toBe("modeled-inundation");

    const or = resolveAreaSemantics({ zoneSemantics: "evacuation-zone", disclaimerSet: "dogami-or" }, {
      zoneSemantics: "evacuation-zone",
      disclaimerSet: "dogami-or",
    })!;
    expect(or.zoneSemantics).toBe("evacuation-zone");
    expect(or.showOutsideHazardGreenTint).toBe(true);
    expect(resolveAreaSemantics(undefined, undefined)).toBeUndefined();

    // The map draws the app's presentation when given one, including the neutral result.
    const neutral = { ...or, zoneSemantics: "unknown" as const, disclaimerSet: undefined, showOutsideHazardGreenTint: false };
    expect(mapZonePresentation({ disclaimerSet: "dogami-or", zonePresentation: neutral }).showOutsideHazardGreenTint).toBe(false);
    // Without one, it resolves from the layers with the same rules; legacy packs keep Oregon defaults.
    expect(mapZonePresentation({}).showOutsideHazardGreenTint).toBe(true);
  });

  it("WA catalog area whose pack declares dogami-or but omits zone semantics: WA legend, no green tint on the map, same on nav", async () => {
    geoStub("denied");
    const adapter = await adapterWith("wa-333333333333", "Long Beach, Washington", "WA", "Long Beach", (layers) => {
      const { zoneSemantics: _omit, ...rest } = layers;
      return { ...rest, disclaimerSet: "dogami-or" };
    });
    localStorage.setItem(
      AREA_V2_STORAGE_KEY,
      JSON.stringify({ areaId: "wa-333333333333", placeId: "5340070", source: "chosen" }),
    );
    const root = document.createElement("div");
    document.body.appendChild(root);
    const app = createApp(root, adapter, { desktopMinWidth: 10_000, areaCatalog: catalog.areas });

    // Map tab.
    history.replaceState(null, "", "#/map");
    await app.render();
    const mapLegend = root.querySelector<HTMLElement>("[data-zone-legend]")!;
    expect(mapLegend.getAttribute("data-zone-semantics")).toBe("modeled-inundation");
    expect(mapLegend.textContent).toContain("Modeled flooding area");
    expect(mapLegend.querySelector(".zl-outside")).toBeNull();
    await vi.waitFor(() => expect(mountMapSpy).toHaveBeenCalled());
    const mapLayers = lastMountedLayers();
    expect(mapLayers.zoneSemantics).toBe("modeled-inundation");
    expect(mapLayers.disclaimerSet).toBe("wadnr-wa");
    expect(mapZonePresentation(mapLayers).zoneSemantics).toBe("modeled-inundation");
    expect(mapZonePresentation(mapLayers).showOutsideHazardGreenTint).toBe(false);
    expect(zoneLayerIds(mapLayers)).not.toContain("zones-outside-fill");
    expect(zoneLayerIds(mapLayers)).toContain("zones-fill");

    // Navigation.
    mountMapSpy.mockClear();
    history.replaceState(null, "", "#/nav");
    await app.render();
    const navLegend = root.querySelector<HTMLElement>("[data-zone-legend]")!;
    expect(navLegend.getAttribute("data-zone-semantics")).toBe("modeled-inundation");
    expect(navLegend.textContent).toContain("Modeled flooding area");
    expect(navLegend.querySelector(".zl-outside")).toBeNull();
    await vi.waitFor(() => expect(mountMapSpy).toHaveBeenCalled());
    const navLayers = lastMountedLayers();
    expect(navLayers.zoneSemantics).toBe("modeled-inundation");
    expect(mapZonePresentation(navLayers).showOutsideHazardGreenTint).toBe(false);
    expect(zoneLayerIds(navLayers)).not.toContain("zones-outside-fill");

    app.destroy();
  });

  it("control: a real Oregon area keeps the Oregon legend and green outside-hazard tint", async () => {
    geoStub("denied");
    const adapter = await adapterWith("or-111111111111", "Seaside, Oregon", "OR", "Seaside", (layers) => ({
      ...layers,
      zoneSemantics: "evacuation-zone",
      disclaimerSet: "dogami-or",
    }));
    localStorage.setItem(
      AREA_V2_STORAGE_KEY,
      JSON.stringify({ areaId: "or-111111111111", placeId: "4165950", source: "chosen" }),
    );
    const root = document.createElement("div");
    document.body.appendChild(root);
    const app = createApp(root, adapter, { desktopMinWidth: 10_000, areaCatalog: catalog.areas });

    history.replaceState(null, "", "#/map");
    await app.render();
    const legend = root.querySelector<HTMLElement>("[data-zone-legend]")!;
    expect(legend.getAttribute("data-zone-semantics")).toBe("evacuation-zone");
    expect(legend.querySelector(".zl-outside")).not.toBeNull();
    await vi.waitFor(() => expect(mountMapSpy).toHaveBeenCalled());
    const layers = lastMountedLayers();
    expect(mapZonePresentation(layers).showOutsideHazardGreenTint).toBe(true);
    expect(zoneLayerIds(layers)).toContain("zones-outside-fill");

    app.destroy();
  });
});
