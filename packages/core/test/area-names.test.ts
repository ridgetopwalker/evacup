import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { AREA_HYSTERESIS_M, AREA_RADIUS_M, nameArea, nameAreaStable, packFipsCodes, parseAreaNames } from "../src/index.js";
import type { NameAreaOptions, AreaNamePlace, AreaNames, LngLat } from "../src/index.js";

const fixture = JSON.parse(readFileSync(new URL("fixtures/remote-area-names.json", import.meta.url), "utf8"));
const remote = parseAreaNames(fixture)!;
const fallback = "Remote region";
const regionResult = { kind: "region", name: fallback, display: fallback };
const countyResult = {
  kind: "county", id: "22001", name: "Remote Parish", state: "Louisiana", display: "Remote Parish, Louisiana",
};

const place: AreaNamePlace = { geoid: "2200001", name: "West", state: "Oregon", kind: "CDP", lat: 0, lon: 0 };
const gnisPlace = {
  geoid: "gnis:17", name: "West", state: "Oregon", kind: "populated place", lat: 45.9950001, lon: -123.9150001,
  source: "gnis",
} as const;
const empty: AreaNames = { ...remote, places: [], counties: [] };
const single: AreaNames = { ...empty, places: [place] };
// Move north along a meridian using the spherical radius. The expected labels
// below use literal distance thresholds rather than scaling a measured result.
const degrees = (metres: number) => metres / 6_371_008.8 * 180 / Math.PI;
const meridian = (metres: number): LngLat => [0, degrees(metres)];

describe("area names schema", () => {
  it("validates a MultiPolygon with a hole, source metadata, and empty tables", () => {
    expect(remote).toEqual(fixture);
    expect(parseAreaNames(empty)).toEqual(empty);
  });

  it("accepts legacy and explicitly sourced Census rows with a full-precision GNIS row in schema v1", () => {
    const data = { ...empty, places: [place, { ...place, geoid: "2200002", source: "census" }, gnisPlace] };
    expect(parseAreaNames(data)).toEqual(data);
  });

  it.each([
    { source: undefined }, { source: "census" }, { source: "other" }, { geoid: "2200001" },
    { geoid: "gnis:017" }, { geoid: "gnis:0" }, { kind: "city" }, { lat: 0 }, { lon: Infinity }, { extra: 1 },
  ])("rejects a malformed GNIS place %#", (overrides) => {
    expect(parseAreaNames({ ...empty, places: [{ ...gnisPlace, ...overrides }] })).toBeNull();
  });

  it("rejects duplicate or unsorted GNIS IDs", () => {
    expect(parseAreaNames({ ...empty, places: [gnisPlace, gnisPlace] })).toBeNull();
    expect(parseAreaNames({ ...empty, places: [gnisPlace, place] })).toBeNull();
  });

  it.each([
    { schemaVersion: 2 }, { extra: true }, { source: { ...remote.source, year: 2024 } },
    { source: { ...remote.source, id: "" } }, { radiusMi: 0 }, { radiusMi: NaN }, { radiusMi: -1 },
    { places: [place, place] }, { places: [{ ...place, geoid: "2200002" }, place] },
    { places: [{ ...place, lat: Infinity }] }, { places: [{ ...place, lon: -181 }] },
    { places: [{ ...place, lat: 90.1 }] }, { places: [{ ...place, lat: 0.0000001 }] },
    { places: [{ ...place, population: 3 }] }, { places: [{ ...place, geoid: 2200001 }] },
    { counties: [remote.counties[0], remote.counties[0]] },
    { counties: [{ ...remote.counties[0], geoid: "22002" }, remote.counties[0]] },
  ])("rejects invalid fields, ordering or coordinates %#", (overrides) => {
    expect(parseAreaNames({ ...remote, ...overrides })).toBeNull();
  });

  it.each([
    { type: "LineString", coordinates: [[0, 0], [1, 1]] },
    { type: "MultiPolygon", coordinates: [] },
    { type: "Polygon", coordinates: [[[0, 0], [0, 1], [1, 1], [1, 0]]] },
    { type: "Polygon", coordinates: [[[0, 0], [0, 1], [0, 2], [0, 0]]] },
    { type: "Polygon", coordinates: [[[0, 0], [4, 3], [0, 4], [3, 0], [0, 0]]] },
    { type: "Polygon", coordinates: [[[0, 0], [0, 1], [1, NaN], [0, 0]]] },
    { type: "Polygon", coordinates: [[[0, 0], [0, 1], [1, 91], [0, 0]]] },
    { type: "Polygon", coordinates: [[[0, 0], [0, 1], [1, 0], [0, 0]], [[2, 2], [3, 2], [2, 3], [2, 2]]] },
  ])("rejects malformed polygon geometry %#", (geometry) => {
    expect(parseAreaNames({ ...remote, counties: [{ ...remote.counties[0], geometry }] })).toBeNull();
  });
});

describe("nameArea", () => {
  it("includes 24,140.16 m and excludes 24,140.17 m along a meridian", () => {
    expect(AREA_RADIUS_M).toBe(24_140.16);
    const result = nameArea(meridian(24_140.16), single, fallback);
    expect(result).toMatchObject({ kind: "town", id: "2200001", display: "West, Oregon" });
    expect(result.distanceM).toBeCloseTo(24_140.16, 8);
    expect(nameArea(meridian(24_140.17), single, fallback)).toEqual(regionResult);
  });

  it("anchors centimetre ties at the true minimum and sorts by code units", () => {
    const data = { ...single, places: [
      { ...place, name: "z", lat: 0 },
      { ...place, geoid: "2200002", name: "Z", lat: degrees(0.009) },
      { ...place, geoid: "2200003", name: "A", lat: degrees(0.018) },
    ] };
    const result = nameArea([0, 0], data, fallback);
    expect(result.display).toBe("Z, Oregon");
    expect(result.distanceM).toBeCloseTo(0.009, 10);
    expect(nameArea([0, 0], { ...data, places: [...data.places].reverse() }, fallback).id).toBe("2200002");
  });

  it("breaks remaining ties by full state and then GEOID", () => {
    const data = { ...single, places: [
      { ...place, state: "Washington" },
      { ...place, geoid: "2200002", state: "Oregon" },
      { ...place, geoid: "2200003", state: "Oregon" },
    ] };
    expect(nameArea([0, 0], data, fallback).id).toBe("2200002");
  });

  it("uses a GNIS ID for a town result and for hysteresis against a Census town", () => {
    const { lat, lon } = gnisPlace;
    const east = { ...place, lat, lon: lon + 0.01 };
    const data = { ...empty, places: [east, gnisPlace] };
    const previous = nameArea([lon, lat], data, fallback);
    expect(previous).toMatchObject({ id: "gnis:17", display: "West, Oregon", kind: "town", distanceM: 0 });
    expect(nameArea([east.lon, lat], data, fallback).id).toBe(east.geoid);
    expect(nameAreaStable([east.lon, lat], data, fallback, previous).id).toBe("gnis:17");
    expect(nameArea([lon, lat], { ...data, places: [{ ...east, lon }, gnisPlace] }, fallback).id).toBe(east.geoid);
  });

  it("uses the synthetic remote county with its legal name, including on a second polygon", () => {
    expect(nameArea([-92.8, 30.5], remote, fallback)).toEqual(countyResult);
    expect(nameArea([-91.4, 30.4], remote, fallback)).toEqual(countyResult);
  });

  it("uses the pack region offshore, in a hole, and without county or place data", () => {
    expect(nameArea([-92.6, 30.3], remote, fallback)).toEqual(regionResult);
    expect(nameArea([-93.5, 30.5], remote, fallback)).toEqual(regionResult);
    expect(nameArea([-92.8, 30.5], empty, fallback)).toEqual(regionResult);
    expect(nameArea([-92.8, 30.5], undefined, fallback, { previous: countyResult })).toEqual(regionResult);
  });

  it("uses the lower GEOID on a shared county boundary", () => {
    const data = { ...remote, counties: [remote.counties[0], { ...remote.counties[0], geoid: "22003" }] };
    expect(nameArea([-93, 30.5], data, fallback)).toEqual(countyResult);
  });

  it("holds a town only at the edge band and enters at 14.5 mi from a region", () => {
    expect(AREA_HYSTERESIS_M).toBe(804.672);
    const path = [24_160, 24_130, 24_180, 23_335.488, 24_160, 24_130, 24_944.832, 24_944.842, 25_100, 10_000];
    const plain = path.map((metres) => nameArea(meridian(metres), single, fallback).kind);
    expect(plain).toEqual(["region", "town", "region", "town", "region", "town", "region", "region", "region", "town"]);
    let previous: NameAreaOptions["previous"];
    const stable = path.map((metres) => {
      const { kind, id } = nameAreaStable(meridian(metres), single, fallback, previous);
      previous = { kind, id };
      return kind;
    });
    expect(stable).toEqual(["region", "region", "region", "town", "town", "town", "town", "region", "region", "town"]);
  });

  it("holds the previous county only within the entry band, even across its border", () => {
    const data = { ...remote, places: [place] };
    const previous = { kind: "county", id: "22001" } as const;
    expect(nameArea(meridian(23_335.498), data, fallback, { previous })).toEqual(countyResult);
    expect(nameArea(meridian(23_335.488), data, fallback, { previous }).kind).toBe("town");
    expect(nameArea(meridian(24_140.17), data, fallback, { previous })).toEqual(regionResult);
    expect(nameArea(meridian(24_000), data, fallback, { previous: { ...previous, id: "22099" } })).toEqual(regionResult);
  });

  it("holds a town across midpoint wobble, then switches once the advantage exceeds 0.5 mi", () => {
    const data = { ...single, places: [
      place, { ...place, geoid: "2200002", name: "East", lat: degrees(10_000) },
    ] };
    const path = [1_000, 5_005, 4_995, 5_020, 5_402.336, 5_410, 4_998, 5_002, 0];
    expect(path.map((metres) => nameArea(meridian(metres), data, fallback).name))
      .toEqual(["West", "East", "West", "East", "East", "East", "West", "East", "West"]);
    let previous: NameAreaOptions["previous"];
    const stable = path.map((metres) => {
      const result = nameArea(meridian(metres), data, fallback, { previous });
      previous = result;
      return result.name;
    });
    expect(stable).toEqual(["West", "West", "West", "West", "West", "East", "East", "East", "West"]);
  });

  it("uses the plain choice once the prior town is past 15.5 mi", () => {
    const data = { ...single, places: [
      place, { ...place, geoid: "2200002", name: "North", lat: degrees(25_100) },
    ] };
    expect(nameArea(meridian(25_100), data, fallback, { previous: { kind: "town", id: "2200001" } }).name)
      .toBe("North");
  });

  it("extracts unique 5-digit county GEOIDs as pack FIPS identity", () => {
    expect(packFipsCodes(undefined)).toEqual([]);
    expect(packFipsCodes(remote)).toEqual([...new Set(remote.counties.map((county) => county.geoid))]);
  });
});
