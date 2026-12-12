// @vitest-environment-options { "url": "https://evacup.test/" }
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAreaPackAdapter } from "../src/adapter/browserPack";
import { parseBundledPackIndex, parsePackCatalog, type CatalogArea } from "../src/adapter/packAssets";
import { memoryStore } from "../src/adapter/storage";
import { areaCopy } from "../src/area/areaCopy";
import {
  AREA_V2_STORAGE_KEY,
  areaSemanticsPresentation,
  catalogPlaceOptions,
  createMultiAreaState,
  matchAreaForFix,
  readOrMigrateAreaChoice,
  tier2PointPresentation,
} from "../src/area/areaRegistry";
import { AREA_STORAGE_KEY } from "../src/area/areaState";
import { areaPickerScreen, areaResults } from "../src/area/areaUi";
import { downloadedAreasScreen } from "../src/area/downloadsUi";
import { farFromBannerHtml } from "../src/area/farFromBanner";
import { createAreaDownloads } from "../src/offline/areaDownloads";
import { alertFixtures } from "./area-test-pack";
import {
  buildSignedTestPack,
  createFakeFetch,
  FakeCacheStorage,
  generateTestSigningKey,
  mountPackRoutes,
} from "./offline-helpers";

const here = path.dirname(fileURLToPath(import.meta.url));
const mockIndexRaw = JSON.parse(
  readFileSync(path.join(here, "fixtures/c1/mock-areas-index.json"), "utf8"),
);
const areaCss = readFileSync(path.resolve(here, "../src/area/area.css"), "utf8");
const BASE_URL = "https://evacup.test/";
const PLAIN_FRAME = { frame: false, mockPill: false };

function loadV3Areas(): readonly CatalogArea[] {
  const parsed = parsePackCatalog(mockIndexRaw);
  if (parsed.version !== 3) throw new Error("Expected v3 mock catalog");
  return parsed.areas;
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  document.body.innerHTML = "";
});

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
  sessionStorage.clear();
  document.body.innerHTML = "";
});

describe("C1 registry v3, picker, GPS->area, lineage migration (P1)", () => {
  it("parses both v3 index and legacy bundledDir", () => {
    const v3 = parsePackCatalog(mockIndexRaw);
    expect(v3.version).toBe(3);
    if (v3.version !== 3) throw new Error("expected v3");
    expect(v3.areas).toHaveLength(3);
    expect(v3.areas[0]?.dir).toBe("packs/or-111111111111/");

    const legacy = parsePackCatalog({ bundledDir: "packs/seaside-sample/" });
    expect(legacy).toEqual({ version: 1, bundledDir: "packs/seaside-sample/", areas: [] });
    expect(parseBundledPackIndex({ bundledDir: "packs/seaside-sample" }).bundledDir).toBe(
      "packs/seaside-sample/",
    );
  });

  it("lists each pickable place once A-Z with 'Part of {areaName} map' sub-line and omits label-only places", () => {
    const areas = loadV3Areas();
    const options = catalogPlaceOptions(areas);

    // 8 total pickable places across 3 areas, sorted A-Z
    expect(options.map((o) => o.display)).toEqual([
      "Arch Cape, Oregon",
      "Cannon Beach, Oregon",
      "Gearhart, Oregon",
      "Ilwaco, Washington",
      "Long Beach, Washington",
      "Ocean Park, Washington",
      "Seaside, Oregon",
      "Tolovana Park, Oregon",
    ]);

    // Label-only places are NEVER in the picker
    const names = options.map((o) => o.name);
    expect(names).not.toContain("Cullaby Lake");
    expect(names).not.toContain("Hug Point");
    expect(names).not.toContain("Nahcotta");

    // Arch Cape bug fixed: Arch Cape and Cannon Beach belong to Cannon Beach – Arch Cape, NOT Seaside
    const archCape = options.find((o) => o.name === "Arch Cape")!;
    expect(archCape.areaId).toBe("or-222222222222");
    expect(archCape.subline).toBe("Part of Cannon Beach – Arch Cape map");

    const cannonBeach = options.find((o) => o.name === "Cannon Beach")!;
    expect(cannonBeach.areaId).toBe("or-222222222222");
    expect(cannonBeach.subline).toBe("Part of Cannon Beach – Arch Cape map");

    const seaside = options.find((o) => o.name === "Seaside")!;
    expect(seaside.areaId).toBe("or-111111111111");
    expect(seaside.subline).toBe("Part of Seaside map");

    // Rendered picker results include the literal sub-line
    const state = createMultiAreaState(areas);
    const rendered = areaResults(state, "");
    expect(rendered.html).toContain("Part of Cannon Beach – Arch Cape map");
    expect(rendered.html).toContain("Part of Seaside map");
    expect(rendered.html).toContain("Part of Long Beach map");
    expect(rendered.html).not.toContain("Hug Point");
    expect(rendered.html).not.toContain("Cullaby Lake");
  });

  it("fixes the Arch Cape bug: GPS at Leech Ln and N Hemlock & Gower resolves to Cannon Beach – Arch Cape", () => {
    const areas = loadV3Areas();

    // Leech Ln, Arch Cape (45.808, -123.964)
    const archCapeMatch = matchAreaForFix({ lat: 45.808, lon: -123.964 }, areas);
    expect(archCapeMatch.status).toBe("matched");
    expect(archCapeMatch.area?.areaId).toBe("or-222222222222");
    expect(archCapeMatch.place?.name).toBe("Arch Cape");

    // N Hemlock & Gower, Cannon Beach (45.882, -123.963)
    const cannonMatch = matchAreaForFix({ lat: 45.882, lon: -123.963 }, areas);
    expect(cannonMatch.status).toBe("matched");
    expect(cannonMatch.area?.areaId).toBe("or-222222222222");
    expect(cannonMatch.place?.name).toBe("Cannon Beach");

    // Near label-only place Hug Point (45.829, -123.962): still matches Cannon Beach – Arch Cape and sets nearLabelOnlyPlace
    const hugPointMatch = matchAreaForFix({ lat: 45.829, lon: -123.962 }, areas);
    expect(hugPointMatch.status).toBe("matched");
    expect(hugPointMatch.area?.areaId).toBe("or-222222222222");
    expect(hugPointMatch.nearLabelOnlyPlace?.name).toBe("Hug Point");
  });

  it("breaks overlapping footprint ties by nearest served cell/point, then lexicographic areaId", () => {
    const baseAreas = loadV3Areas();
    const areaA: CatalogArea = {
      ...baseAreas[0]!,
      areaId: "or-aaaaaaaaaaaa",
      name: "North Overlap",
      bounds: [-124.0, 45.85, -123.9, 46.0],
    };
    const areaB: CatalogArea = {
      ...baseAreas[1]!,
      areaId: "or-bbbbbbbbbbbb",
      name: "South Overlap",
      bounds: [-124.0, 45.85, -123.9, 46.0],
    };

    const pointsByArea = new Map<string, readonly (readonly [number, number])[]>([
      ["or-aaaaaaaaaaaa", [[-123.95, 45.98]]],
      ["or-bbbbbbbbbbbb", [[-123.95, 45.88]]],
    ]);

    // Closer to South Overlap's served point
    const southFix = matchAreaForFix({ lat: 45.89, lon: -123.95 }, [areaA, areaB], {
      areaPointsById: pointsByArea,
    });
    expect(southFix.area?.areaId).toBe("or-bbbbbbbbbbbb");

    // Closer to North Overlap's served point
    const northFix = matchAreaForFix({ lat: 45.97, lon: -123.95 }, [areaA, areaB], {
      areaPointsById: pointsByArea,
    });
    expect(northFix.area?.areaId).toBe("or-aaaaaaaaaaaa");

    // Exact midpoint tie -> lower lexicographic areaId wins deterministically
    const exactTie = matchAreaForFix({ lat: 45.93, lon: -123.95 }, [areaB, areaA], {
      areaPointsById: new Map([
        ["or-aaaaaaaaaaaa", [[-123.95, 45.93]]],
        ["or-bbbbbbbbbbbb", [[-123.95, 45.93]]],
      ]),
    });
    expect(exactTie.area?.areaId).toBe("or-aaaaaaaaaaaa");
  });

  it("returns outside and renders existing C12/C13 card when GPS is outside all footprints", () => {
    const areas = loadV3Areas();
    // Portland, OR — outside all coastal footprints
    const match = matchAreaForFix({ lat: 45.5152, lon: -122.6784 }, areas);
    expect(match).toEqual({ status: "outside" });

    const html = areaPickerScreen(PLAIN_FRAME, { first: true, reason: "outside", busy: false });
    const el = document.createElement("div");
    el.innerHTML = html;
    expect(el.textContent).toContain(areaCopy.C12);
    expect(el.textContent).toContain(areaCopy.C13);
  });

  it("migrates evacup.area.v1 -> evacup.area.v2 via lineage with zero coordinates stored", () => {
    const areas = loadV3Areas();
    localStorage.setItem(
      AREA_STORAGE_KEY,
      JSON.stringify({
        packId: "seaside-or",
        kind: "town",
        id: "4165950",
        name: "Seaside",
        source: "chosen",
      }),
    );

    const migrated = readOrMigrateAreaChoice(areas);
    expect(migrated).toEqual({
      areaId: "or-111111111111",
      placeId: "4165950",
      source: "chosen",
    });

    // Persisted to v2 and removed v1
    expect(JSON.parse(localStorage.getItem(AREA_V2_STORAGE_KEY)!)).toEqual({
      areaId: "or-111111111111",
      placeId: "4165950",
      source: "chosen",
    });
    expect(localStorage.getItem(AREA_STORAGE_KEY)).toBeNull();
  });

  it("offline cached pack works with network completely off and re-verifies signature & hashes on load", async () => {
    const key = await generateTestSigningKey("k-c1-offline");
    const seasidePack = await buildSignedTestPack({
      packId: "or-111111111111",
      region: "Seaside, Oregon",
      builtAt: "2026-06-01T00:00:00Z",
      townName: "Seaside",
      state: "OR",
      countyName: "Clatsop County",
      signingKey: key,
      basemapSize: 64,
    });

    const routes = new Map<string, Uint8Array>();
    mountPackRoutes(routes, BASE_URL, "packs/or-111111111111/", seasidePack);

    const caches = new FakeCacheStorage();
    const store = memoryStore();
    const { fetch: fakeFetch } = createFakeFetch(routes);
    const downloads = createAreaDownloads({
      fetch: fakeFetch,
      caches,
      store,
      baseUrl: BASE_URL,
      expectedOrigin: "https://evacup.test",
      verifySignature: key.verifySignature,
      activeAreaId: () => "or-111111111111",
      onActiveRemoved: () => {},
    });

    await downloads.download({
      areaId: "or-111111111111",
      name: "Seaside",
      dir: "packs/or-111111111111/",
    });

    // Now turn network completely OFF (any fetch throws)
    const offlineFetch = vi.fn(async () => {
      throw new Error("Network is offline");
    });
    vi.stubGlobal("fetch", offlineFetch);

    const adapter = await createAreaPackAdapter({
      areaId: "or-111111111111",
      dir: "packs/or-111111111111/",
      downloads,
      verifySignature: key.verifySignature,
      alerts: alertFixtures,
      baseUrl: BASE_URL,
      store: memoryStore(),
    });

    const mapPack = await adapter.getMapPack();
    expect(mapPack.name).toBe("or-111111111111");
    const points = await adapter.listPoints();
    expect(points.length).toBeGreaterThan(0);
    expect((await adapter.getRoute("go-now")).noRoute).toBe(true);
    const route = await adapter.getRoute("go-now", [-123.98, 45.82]);
    expect(route.noRoute).toBe(false);
    expect(offlineFetch).not.toHaveBeenCalled();

    // Tampering cached bytes must fail verification on next load
    const cacheNames = await caches.keys();
    const liveCache = (await caches.open(cacheNames[0]!)) as unknown as {
      tamper: (url: string, fn: (b: Uint8Array) => Uint8Array) => void;
    };
    liveCache.tamper("https://evacup.test/packs/or-111111111111/zones.json", (b) => {
      b[0] = b[0]! ^ 0xff;
      return b;
    });
    await expect(
      createAreaPackAdapter({
        areaId: "or-111111111111",
        dir: "packs/or-111111111111/",
        downloads,
        verifySignature: key.verifySignature,
        alerts: alertFixtures,
        baseUrl: BASE_URL,
        store: memoryStore(),
      }),
    ).rejects.toThrow(/verification|hash/i);
  });

  it("WA areas use modeled-inundation semantics (never 'evacuation zone'), no green outside-hazard tint, and distinct tier-2 markers", () => {
    const areas = loadV3Areas();
    const waArea = areas.find((a) => a.state === "WA")!;
    const orArea = areas.find((a) => a.state === "OR")!;

    const waSem = areaSemanticsPresentation(waArea);
    expect(waSem.disclaimerSet).toBe("wadnr-wa");
    expect(waSem.zoneSemantics).toBe("modeled-inundation");
    expect(waSem.zoneLabelKey).toBe("wa.zoneSemantics.modeled-inundation");
    expect(waSem.zoneLabel).toBe("Modeled flooding area");
    expect(waSem.hazardAreaLabel).toBe("Tsunami hazard area");
    expect(waSem.zoneLabel.toLowerCase()).not.toContain("evacuation zone");
    expect(waSem.hazardAreaLabel.toLowerCase()).not.toContain("evacuation zone");
    expect(waSem.showOutsideHazardGreenTint).toBe(false);

    const orSem = areaSemanticsPresentation(orArea);
    expect(orSem.disclaimerSet).toBe("dogami-or");
    expect(orSem.showOutsideHazardGreenTint).toBe(true);

    const tier2 = tier2PointPresentation({
      tier: 2,
      kind: "published-local-assembly-area",
      attribution: "Washington DNR, Tsunami Evacuation, Ocean Park and Vicinity (2014)",
    });
    expect(tier2.distinctMarker).toBe(true);
    expect(tier2.markerVariant).toBe("tier-2");
    expect(tier2.approximateLocationLine).toBe("Approximate location.");
    expect(tier2.attribution).toContain("Washington DNR");

    const tier1 = tier2PointPresentation({ tier: 1, kind: "assembly-area" });
    expect(tier1.distinctMarker).toBe(false);
    expect(tier1.markerVariant).toBe("tier-1");
  });

  it("360 px and 200% text layout rules: picker sub-line, manager rows, and non-blocking far-from banner", () => {
    const style = document.createElement("style");
    style.textContent = areaCss;
    document.head.appendChild(style);

    const areas = loadV3Areas();
    const state = createMultiAreaState(areas);
    const pickerHost = document.createElement("div");
    pickerHost.innerHTML = areaResults(state, "").html;

    const managerHost = document.createElement("div");
    managerHost.innerHTML = downloadedAreasScreen(PLAIN_FRAME, {
      backHref: "#/settings",
      downloaded: [
        { areaId: "or-222222222222", name: "Cannon Beach – Arch Cape", packId: "or-222222222222", builtAt: "2026-06-02T00:00:00Z", bytes: 9437184, files: 6 },
      ],
      totalBytes: 9437184,
      activeAreaId: "or-222222222222",
      directionsActive: false,
      catalog: [],
      catalogOpen: false,
      inProgress: [],
    });

    const bannerHost = document.createElement("div");
    bannerHost.innerHTML = farFromBannerHtml({
      show: true,
      variant: "default",
      distanceM: 22_000,
      formattedDistance: "14 mi",
    });

    document.body.append(pickerHost, managerHost, bannerHost);
    document.documentElement.dataset.textScale = "large";

    try {
      const rules = Array.from(style.sheet!.cssRules)
        .flatMap((rule) => (rule instanceof CSSMediaRule ? Array.from(rule.cssRules) : [rule]))
        .filter((rule): rule is CSSStyleRule => rule instanceof CSSStyleRule);

      const values = (element: Element, property: string) =>
        rules
          .filter((rule) => element.matches(rule.selectorText))
          .map((rule) => rule.style.getPropertyValue(property))
          .filter(Boolean);

      // Picker sub-line wraps cleanly at 360px and scales at 200% text
      const pickerOption = pickerHost.querySelector(".area-option")!;
      const pickerSub = pickerHost.querySelector(".area-option small")!;
      expect(values(pickerOption, "overflow-wrap")).toContain("anywhere");
      expect(values(pickerSub, "font-size").some((v) => parseFloat(v) >= 17)).toBe(true);
      expect(values(pickerSub, "text-overflow")).not.toContain("ellipsis");
      expect(values(pickerSub, "-webkit-line-clamp")).toEqual([]);

      // Manager rows wrap at 360px and scale at 200% text with >= 48px touch targets
      const downloadRow = managerHost.querySelector(".download-row")!;
      const downloadTitle = managerHost.querySelector(".download-row-title")!;
      const downloadSub = managerHost.querySelector(".download-row-sub")!;
      const deleteBtn = managerHost.querySelector(".area-delete-btn")!;
      expect(values(downloadRow, "flex-wrap")).toContain("wrap");
      expect(values(downloadRow, "overflow-wrap")).toContain("anywhere");
      expect(values(downloadTitle, "font-size").some((v) => parseFloat(v) >= 20)).toBe(true);
      expect(values(downloadSub, "font-size").some((v) => parseFloat(v) >= 17)).toBe(true);
      expect(values(deleteBtn, "min-width").some((v) => parseFloat(v) >= 48)).toBe(true);
      expect(values(deleteBtn, "min-height").some((v) => parseFloat(v) >= 48)).toBe(true);

      // Far-from banner is strictly in-flow (position: static), never fixed/sticky overlay
      const banner = bannerHost.querySelector(".area-far-banner")!;
      expect(values(banner, "position")).toContain("static");
      expect(values(banner, "position")).not.toContain("fixed");
      expect(values(banner, "position")).not.toContain("sticky");
      expect(values(banner, "overflow-wrap")).toContain("anywhere");
    } finally {
      style.remove();
      delete document.documentElement.dataset.textScale;
    }
  });
});
