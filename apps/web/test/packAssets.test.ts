import { describe, expect, it } from "vitest";
import { bundledDirFromEnv, findPackFile, packIndexFileContents, parseBundledPackIndex } from "../src/adapter/packAssets";
import { boundsFromCoordinates, centerOfBounds, isPackBounds, packViewBounds } from "../src/adapter/packGeo";

describe("findPackFile", () => {
  const signedLike = [
    { path: "zones.json" },
    { path: "seaside-base.pmtiles" },
    { path: "topo.pmtiles" },
    { path: "hillshade.pmtiles" },
    { path: "attribution.json" },
  ];

  it("picks basemap, hillshade, and topo from filename conventions without a core role field", () => {
    expect(findPackFile(signedLike, "basemap")).toBe("seaside-base.pmtiles");
    expect(findPackFile(signedLike, "hillshade")).toBe("hillshade.pmtiles");
    expect(findPackFile(signedLike, "topo")).toBe("topo.pmtiles");
  });

  it("finds a contours geojson and a generic basemap.pmtiles", () => {
    const files = [{ path: "basemap.pmtiles" }, { path: "contours-synthetic.geojson" }];
    expect(findPackFile(files, "basemap")).toBe("basemap.pmtiles");
    expect(findPackFile(files, "contours")).toBe("contours-synthetic.geojson");
    expect(findPackFile(files, "hillshade")).toBeUndefined();
  });
});

describe("parseBundledPackIndex", () => {
  it("requires bundledDir and normalizes a trailing slash", () => {
    expect(parseBundledPackIndex({ bundledDir: "packs/other-region" }).bundledDir).toBe("packs/other-region/");
    expect(() => parseBundledPackIndex({})).toThrow(/bundledDir/);
  });
});

describe("packViewBounds", () => {
  it("prefers manifest.bounds and otherwise computes a box from coordinates", () => {
    const bounds = [-122.46, 37.79, -122.44, 37.81] as const;
    expect(packViewBounds({ bounds })).toEqual(bounds);
    const center = centerOfBounds(bounds);
    expect(center[0]).toBeCloseTo(-122.45, 10);
    expect(center[1]).toBeCloseTo(37.8, 10);
    const derived = boundsFromCoordinates([
      [-122.46, 37.79],
      [-122.44, 37.81],
    ]);
    expect(derived).toEqual(bounds);
    expect(isPackBounds(derived)).toBe(true);
    expect(packViewBounds({}, [[-122.46, 37.79], [-122.44, 37.81]])).toEqual(bounds);
  });
});

describe("bundledDirFromEnv", () => {
  it("is unset when the env is empty so tests keep the committed fixture index", () => {
    expect(bundledDirFromEnv({})).toBeUndefined();
    expect(bundledDirFromEnv({ VITE_PACK_DIR: "  " })).toBeUndefined();
  });

  it("normalizes VITE_PACK_DIR to packs/<id>/", () => {
    expect(bundledDirFromEnv({ VITE_PACK_DIR: "packs/seaside-or" })).toBe("packs/seaside-or/");
    expect(bundledDirFromEnv({ EVACUP_PACK_DIR: "seaside-or/" })).toBe("packs/seaside-or/");
    expect(JSON.parse(packIndexFileContents("packs/seaside-or"))).toEqual({ bundledDir: "packs/seaside-or/" });
  });

  it("rejects path traversal", () => {
    expect(() => bundledDirFromEnv({ VITE_PACK_DIR: "packs/../secret" })).toThrow(/packs\/<id>/);
  });
});
