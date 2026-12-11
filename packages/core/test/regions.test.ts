import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  bundledRegions, getSourceProfile, parseRegionRegistry, POINT_SOURCE_PROFILES, regionFromArea,
  resolvePointSourceProfile, SOURCE_PROFILES, sourceProfileByOrigin, sourceProfileForCreditSource,
  US_JURISDICTIONS, usStateByFips, usStateName,
} from "../src/index.js";
import type { AreaIndexEntry, RegionConfig } from "../src/index.js";

function readJson(relativePath: string): unknown {
  return JSON.parse(readFileSync(fileURLToPath(new URL(relativePath, import.meta.url)), "utf8"));
}

const seasideJson = readJson("../regions/seaside-or.json") as RegionConfig;
const registryJson = readJson("../regions/registry.json");
const harborJson = readJson("../../../fixtures/regions/synthetic-harbor-ca.json") as RegionConfig;

describe("core region registry (A1)", () => {
  it("parses regions/registry.json with values identical to seaside-or.json", () => {
    const parsed = parseRegionRegistry(registryJson);
    expect(parsed).toEqual([seasideJson]);
    expect(bundledRegions).toEqual([seasideJson]);
  });

  it("accepts fixtures/regions/synthetic-harbor-ca.json as a registry entry with no code changes", () => {
    expect(parseRegionRegistry({ version: 1, regions: [seasideJson, harborJson] })).toEqual([
      seasideJson,
      harborJson,
    ]);
    expect(parseRegionRegistry([harborJson])).toEqual([harborJson]);
  });

  it("maps an areas-index entry to a RegionConfig via regionFromArea", () => {
    const entry: AreaIndexEntry = {
      areaId: "wa-abcdef012345",
      name: "Long Beach",
      region: "Long Beach, Washington",
      state: "WA",
      bounds: [-124.13, 46.26, -123.99, 46.6],
      pickablePlaces: [{ placeId: "5340070", name: "Long Beach" }],
      labelOnlyPlaces: [],
      counts: { far: 1, bridgeDependent: 0, tightTiming: 2 },
      zoneSemantics: "modeled-inundation",
      disclaimerSet: "wadnr-wa",
      alerts: {
        nwsAreas: ["WA"],
        alertZones: ["WAZ517", "WAC049"],
        ntwcSegments: [["Washington", "Pacific"]],
      },
      lineage: null,
      bytes: 22_000_000,
    };
    const mapped = regionFromArea(entry);
    expect(mapped).toEqual({
      packId: "wa-abcdef012345",
      region: "Long Beach, Washington",
      bounds: [-124.13, 46.26, -123.99, 46.6],
      nwsAreas: ["WA"],
      alertZones: ["WAZ517", "WAC049"],
      ntwcSegments: [["Washington", "Pacific"]],
    });
    expect(parseRegionRegistry({ version: 1, regions: [mapped] })).toEqual([mapped]);
  });

  it("accepts 6-digit SAME codes and valid tsunami.gov CAP XML ntwcUrl", () => {
    const withSameAndUrl: RegionConfig = {
      ...harborJson,
      alertZones: ["006023", "CAZ101"],
      ntwcUrl: "https://www.tsunami.gov/events/xml/PAAQCAP.xml",
    };
    expect(parseRegionRegistry({ version: 1, regions: [withSameAndUrl] })).toEqual([withSameAndUrl]);
  });

  it.each([
    ["wrong version", { version: 2, regions: [harborJson] }],
    ["missing version", { regions: [harborJson] }],
    ["null", null],
    ["duplicate packId", { version: 1, regions: [harborJson, harborJson] }],
    ["bad packId", { version: 1, regions: [{ ...harborJson, packId: "../bad" }] }],
    ["empty region", { version: 1, regions: [{ ...harborJson, region: "   " }] }],
    ["inverted bounds", { version: 1, regions: [{ ...harborJson, bounds: [-123.05, 40.94, -123.18, 41.05] }] }],
    ["antimeridian-wide bounds", { version: 1, regions: [{ ...harborJson, bounds: [-170, 40, 170, 41] }] }],
    ["bad nwsAreas", { version: 1, regions: [{ ...harborJson, nwsAreas: ["ca"] }] }],
    ["empty nwsAreas", { version: 1, regions: [{ ...harborJson, nwsAreas: [] }] }],
    ["bad alertZones", { version: 1, regions: [{ ...harborJson, alertZones: ["CA101"] }] }],
    ["empty alertZones", { version: 1, regions: [{ ...harborJson, alertZones: [] }] }],
    ["empty ntwcSegments group", { version: 1, regions: [{ ...harborJson, ntwcSegments: [[]] }] }],
    ["untrusted ntwcUrl host", { version: 1, regions: [{ ...harborJson, ntwcUrl: "https://example.invalid/events/xml/PAAQCAP.xml" }] }],
  ])("rejects invalid registry (%s)", (_label, raw) => {
    expect(parseRegionRegistry(raw)).toBeNull();
  });
});

describe("source profiles and US states (A4, Decision 1 & 2)", () => {
  it("exposes US jurisdictions by FIPS and USPS", () => {
    expect(US_JURISDICTIONS.length).toBe(57);
    expect(usStateByFips("41")).toEqual({ fips: "41", usps: "OR", name: "Oregon" });
    expect(usStateByFips("53")).toEqual({ fips: "53", usps: "WA", name: "Washington" });
    expect(usStateByFips("06")).toEqual({ fips: "06", usps: "CA", name: "California" });
    expect(usStateName("OR")).toBe("Oregon");
    expect(usStateName("WA")).toBe("Washington");
    expect(usStateName("ca")).toBe("California");
    expect(usStateName("XX")).toBeUndefined();
  });

  it("looks up known agency profiles and fails closed on unknown values", () => {
    expect(SOURCE_PROFILES["dogami-or"]).toMatchObject({
      state: "OR", origin: "dogami", zoneSemantics: "evacuation-zone", showOutsideHazardGreenTint: true,
    });
    expect(SOURCE_PROFILES["wadnr-wa"]).toMatchObject({
      state: "WA", origin: "wadnr", zoneSemantics: "modeled-inundation", showOutsideHazardGreenTint: false,
    });
    expect(getSourceProfile("unknown")).toBeUndefined();
    expect(sourceProfileByOrigin("dogami")?.id).toBe("dogami-or");
    expect(sourceProfileByOrigin("wadnr")?.id).toBe("wadnr-wa");
    expect(sourceProfileByOrigin("synthetic")).toBeUndefined();
    expect(sourceProfileForCreditSource("dogami-o-13-19")?.id).toBe("dogami-or");
    expect(sourceProfileForCreditSource("wadnr-ds22")?.id).toBe("wadnr-wa");
    expect(sourceProfileForCreditSource("unknown-source")).toBeUndefined();
  });

  it("keys point source lines strictly by source ID with exact Lawyer-cleared WA strings and no DOGAMI fallback", () => {
    const l26 = resolvePointSourceProfile({ id: "wadnr-l26-431", sourceId: "wadnr-ds22" });
    expect(l26?.id).toBe("wadnr-ds22-l26");
    expect(l26?.sourceLine).toBe("From Washington Geological Survey tsunami hazard data (Washington DNR).");
    expect(l26?.agencyLine).toBe("Washington DNR did not make EvacUp and does not endorse it.");
    expect(l26?.approximateLine).toBeUndefined();
    for (const sourceId of ["wadnr-ds22-l26", "wadnr-ds22-assembly-areas", "wadnr-l26-431"]) {
      expect(resolvePointSourceProfile({ id: "wadnr-l26-431", sourceId })).toBe(l26);
    }

    const brochureIds = [
      "wadnr-brochure-oceanpark-2014-surfside-inn-golf",
      "wadnr-brochure-oceanpark-2014-douglas-dr",
      "wadnr-brochure-oceanpark-2014-oysterville-stackpole",
      "wadnr-brochure-oceanpark-2014-u-st-bay-ave",
    ];
    expect(POINT_SOURCE_PROFILES["wadnr-brochure-oceanpark-2014"].exactIds).toEqual(brochureIds);
    for (const brochureId of brochureIds) {
      const brochure = resolvePointSourceProfile({ id: brochureId, sourceId: "wadnr-oceanpark" });
      expect(brochure?.id).toBe("wadnr-brochure-oceanpark-2014");
      expect(brochure?.sourceLine).toBe(
        "From Washington DNR's tsunami evacuation map for Ocean Park and Vicinity (2014).",
      );
      expect(brochure?.approximateLine).toBe(
        "Approximate location. Published 2014. Check with local officials for changes.",
      );
      expect(brochure?.agencyLine).toBe("Washington DNR did not make EvacUp and does not endorse it.");
      for (const sourceId of ["wadnr-oceanpark-2014", "wadnr-brochure-oceanpark-2014", brochureId]) {
        expect(resolvePointSourceProfile({ id: brochureId, sourceId })).toBe(brochure);
      }
    }

    const dogami = resolvePointSourceProfile({ id: "o1319-asm-1", sourceId: "dogami-o-13-19" });
    expect(dogami?.id).toBe("dogami-or");
    expect(dogami?.sourceLine).toBe("From DOGAMI tsunami evacuation maps.");
    expect(dogami?.agencyLine).toBeUndefined();
    expect(resolvePointSourceProfile({ id: "o1319-asm-1", sourceId: "dogami-o1319-assembly" })).toBe(dogami);

    // Unknown sources and unprofiled WA IDs never fall back to DOGAMI or any agency line.
    expect(resolvePointSourceProfile({ id: "unknown-1", sourceId: "unknown-src" })).toBeUndefined();
    expect(resolvePointSourceProfile({ id: "wadnr-other-1", sourceId: "wadnr-other" }, { disclaimerSet: "wadnr-wa" })).toBeUndefined();
  });

  it.each([
    ["wadnr-l26-431", "wadnr-oceanpark-2014"],
    ["wadnr-l26-431", "wadnr-brochure-oceanpark-2014-douglas-dr"],
    ["wadnr-brochure-oceanpark-2014-douglas-dr", "wadnr-ds22-l26"],
    ["wadnr-brochure-oceanpark-2014-douglas-dr", "wadnr-l26-431"],
    ["wadnr-l26-431", "wadnr-ds22-hazard-areas"],
  ])("LAW-1: point %s gets no profile with conflicting or unprofiled source %s", (id, sourceId) => {
    expect(resolvePointSourceProfile({ id, sourceId })).toBeUndefined();
  });

  it.each([
    ["wadnr-l26-431", "wadnr-oceanpark-2014", "wadnr-ds22-l26"],
    ["wadnr-brochure-oceanpark-2014-douglas-dr", "wadnr-ds22-l26", "wadnr-oceanpark-2014"],
  ])("LAW-1: point %s gets no profile when its source %s conflicts with manifest %s", (id, sourceId, manifestId) => {
    expect(resolvePointSourceProfile({ id, sourceId }, { id: manifestId, disclaimerSet: "wadnr-wa" })).toBeUndefined();
  });

  it("LAW-1: a manifest disclaimerSet of dogami-or never gives DOGAMI to an unknown or WA source ID; the declared source ID is authoritative", () => {
    // Unknown source ID whose manifest source declares dogami-or: no profile (was DOGAMI before the fix).
    expect(resolvePointSourceProfile(
      { id: "wa-point-7", sourceId: "mystery-agency" },
      { id: "mystery-agency", disclaimerSet: "dogami-or" },
    )).toBeUndefined();
    expect(resolvePointSourceProfile({ id: "wa-point-7", sourceId: "mystery-agency" }, { disclaimerSet: "dogami-or" })).toBeUndefined();
    // WA source ID declaring dogami-or (conflict): the source ID wins, so no DOGAMI.
    expect(resolvePointSourceProfile(
      { id: "wa-point-8", sourceId: "wadnr-ds22" },
      { id: "wadnr-ds22", disclaimerSet: "dogami-or" },
    )).toBeUndefined();
    // Even with a recognized WA point ID, the conflicting dogami-or declaration gives neutral output (fix loop 2).
    expect(resolvePointSourceProfile(
      { id: "wadnr-l26-9", sourceId: "wadnr-ds22" },
      { id: "wadnr-ds22", disclaimerSet: "dogami-or" },
    )).toBeUndefined();
    // DOGAMI-looking point ID under a WA or unknown declared source ID: no DOGAMI.
    expect(resolvePointSourceProfile({ id: "o1319-asm-3", sourceId: "wadnr-ds22" })).toBeUndefined();
    expect(resolvePointSourceProfile({ id: "dogami-3", sourceId: "mystery-agency" })).toBeUndefined();
    expect(resolvePointSourceProfile({ id: "o1319-asm-3" })).toBeUndefined();
    // Genuine DOGAMI source IDs still resolve to the DOGAMI profile.
    expect(resolvePointSourceProfile({ id: "o1319-asm-3", sourceId: "dogami" })?.id).toBe("dogami-or");
    expect(resolvePointSourceProfile(
      { id: "o1319-asm-3", sourceId: "dogami-o-13-19" },
      { id: "dogami-o-13-19", disclaimerSet: "dogami-or" },
    )?.id).toBe("dogami-or");
  });

  it("LAW-1 fix loop 2: conflicting source evidence gives no profile in either direction; agreeing or absent signals keep the profile", () => {
    // dogami-* source ID under a manifest source declaring wadnr-wa (WA zone semantics) with a WA L26 point ID.
    expect(resolvePointSourceProfile(
      { id: "wadnr-l26-12", sourceId: "dogami-o1319" },
      { id: "dogami-o1319", disclaimerSet: "wadnr-wa", zoneSemantics: "modeled-inundation" },
    )).toBeUndefined();
    // Each DOGAMI-conflicting signal alone is enough.
    expect(resolvePointSourceProfile({ id: "o1319-asm-1", sourceId: "dogami-o1319" }, { id: "dogami-o1319", disclaimerSet: "wadnr-wa" }))
      .toBeUndefined();
    expect(resolvePointSourceProfile(
      { id: "o1319-asm-1", sourceId: "dogami-o1319" },
      { id: "dogami-o1319", zoneSemantics: "modeled-inundation" },
    )).toBeUndefined();
    expect(resolvePointSourceProfile({ id: "wadnr-l26-12", sourceId: "dogami-o1319" })).toBeUndefined();
    expect(resolvePointSourceProfile({ id: "wadnr-other-3", sourceId: "dogami-o1319" })).toBeUndefined();
    expect(resolvePointSourceProfile({ id: "x-1", sourceId: "wadnr-ds22" }, { id: "dogami-o1319" })).toBeUndefined();
    // Symmetric WA conflicts: a wadnr source declared dogami-or, or with Oregon zone semantics, or a DOGAMI point ID.
    expect(resolvePointSourceProfile(
      { id: "wadnr-l26-12", sourceId: "wadnr-ds22" },
      { id: "wadnr-ds22", disclaimerSet: "dogami-or", zoneSemantics: "evacuation-zone" },
    )).toBeUndefined();
    expect(resolvePointSourceProfile(
      { id: "wadnr-brochure-oceanpark-2014-douglas-dr", sourceId: "wadnr-oceanpark" },
      { id: "wadnr-oceanpark", zoneSemantics: "evacuation-zone" },
    )).toBeUndefined();
    expect(resolvePointSourceProfile({ id: "o1319-asm-4", sourceId: "wadnr-ds22" })).toBeUndefined();

    // Agreeing signals keep each profile.
    expect(resolvePointSourceProfile(
      { id: "o1319-asm-1", sourceId: "dogami-o1319" },
      { id: "dogami-o1319", disclaimerSet: "dogami-or", zoneSemantics: "evacuation-zone" },
    )?.id).toBe("dogami-or");
    expect(resolvePointSourceProfile(
      { id: "wadnr-l26-12", sourceId: "wadnr-ds22" },
      { id: "wadnr-ds22", disclaimerSet: "wadnr-wa", zoneSemantics: "modeled-inundation" },
    )?.id).toBe("wadnr-ds22-l26");
    expect(resolvePointSourceProfile(
      { id: "wadnr-brochure-oceanpark-2014-douglas-dr", sourceId: "wadnr-oceanpark" },
      { id: "wadnr-oceanpark", disclaimerSet: "wadnr-wa" },
    )?.id).toBe("wadnr-brochure-oceanpark-2014");
    // Absent signals neither confirm nor conflict.
    expect(resolvePointSourceProfile({ id: "o1319-asm-1", sourceId: "dogami-o1319" })?.id).toBe("dogami-or");
    expect(resolvePointSourceProfile({ id: "op-7", sourceId: "dogami-o1319" }, { id: "dogami-o1319" })?.id).toBe("dogami-or");
    expect(resolvePointSourceProfile({ id: "wadnr-l26-12", sourceId: "wadnr-ds22" }, { id: "wadnr-ds22" })?.id)
      .toBe("wadnr-ds22-l26");
    // No signals at all: nothing.
    expect(resolvePointSourceProfile({})).toBeUndefined();
  });
});
