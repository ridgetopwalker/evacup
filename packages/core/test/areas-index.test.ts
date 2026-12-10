import { describe, expect, it } from "vitest";
import { parseAreasIndex } from "../src/index.js";
import type { AreaIndexEntry, AreasIndex } from "../src/index.js";

const seaside = {
  areaId: "or-012345abcdef",
  name: "Seaside",
  region: "Seaside, Oregon",
  state: "OR",
  bounds: [-124, 45.9, -123.8, 46.1],
  pickablePlaces: [{ placeId: "census-001", name: "Seaside", coordinates: [-123.9, 46] }],
  labelOnlyPlaces: [{ placeId: "gnis-1000", name: "Tolovana Park" }],
  counts: { far: 5, bridgeDependent: 4, tightTiming: 3 },
  zoneSemantics: "evacuation-zone",
  disclaimerSet: "dogami-or",
  alerts: { nwsAreas: ["OR"], alertZones: ["ORZ101", "ORC007"], ntwcSegments: [["Clatsop County"]] },
  lineage: "seaside-or",
  bytes: 16_000_000,
} satisfies AreaIndexEntry;

const longBeach = {
  areaId: "wa-abcdef012345",
  name: "Long Beach",
  region: "Long Beach, Washington",
  state: "WA",
  bounds: [-124.13, 46.26, -123.99, 46.6],
  pickablePlaces: [{ placeId: "census-002", name: "Long Beach" }],
  labelOnlyPlaces: [],
  counts: { far: 1, bridgeDependent: 0, tightTiming: 2 },
  zoneSemantics: "modeled-inundation",
  disclaimerSet: "wadnr-wa",
  alerts: { nwsAreas: ["WA"], alertZones: ["WAZ001", "WAC049"], ntwcSegments: [["Pacific County"]] },
  lineage: null,
  bytes: 22_000_000,
} satisfies AreaIndexEntry;

describe("schema-v3 areas index", () => {
  it("loads Oregon and Washington entries", () => {
    const index: AreasIndex = { version: 3, areas: [seaside, longBeach] };
    expect(parseAreasIndex(JSON.parse(JSON.stringify(index)))).toEqual(index);
  });

  it.each([
    { areaId: "../seaside" },
    { areaId: "wa-012345abcdef" },
    { region: "" },
    { state: "CA" },
    { state: "XX", areaId: "xx-012345abcdef", disclaimerSet: "unknown-xx" },
    { state: "CA", areaId: "ca-012345abcdef", disclaimerSet: "dogami-or" },
    { state: "OR", areaId: "or-012345abcdef", disclaimerSet: "wadnr-wa", zoneSemantics: "modeled-inundation" },
    { state: "WA", areaId: "wa-012345abcdef", disclaimerSet: "dogami-or", zoneSemantics: "evacuation-zone" },
    { bounds: [-123.8, 45.9, -124, 46.1] },
    { pickablePlaces: [{ placeId: "census-001", name: "Seaside", coordinates: [181, 46] }] },
    { labelOnlyPlaces: seaside.pickablePlaces },
    { counts: { far: -1, bridgeDependent: 4, tightTiming: 3 } },
    { counts: { far: 5, bridgeDependent: 4 } },
    { zoneSemantics: "modeled-inundation" },
    { disclaimerSet: "wadnr-wa" },
    { alerts: { ...seaside.alerts, alertZones: ["OR101"] } },
    { alerts: { ...seaside.alerts, ntwcSegments: [[]] } },
    { lineage: "../seaside-or" },
    { bytes: 0 },
  ])("rejects invalid entry fields %j", (fields) => {
    expect(parseAreasIndex({ version: 3, areas: [{ ...seaside, ...fields }] })).toBeNull();
  });

  it("rejects a different version, duplicate areas and places pickable in two areas", () => {
    expect(parseAreasIndex({ version: 2, areas: [seaside] })).toBeNull();
    expect(parseAreasIndex({ version: 3, areas: [seaside, seaside] })).toBeNull();
    expect(parseAreasIndex({
      version: 3, areas: [seaside, { ...longBeach, pickablePlaces: seaside.pickablePlaces }],
    })).toBeNull();
  });
});
