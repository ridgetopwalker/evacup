import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  OFFICIAL_POINT_BORDER_TOLERANCE_M,
  autoAddedOfficialPoints,
  classifyOfficialPoint,
} from "../src/adapter/officialPointHazard";

const here = path.dirname(fileURLToPath(import.meta.url));
const packDir = path.resolve(here, "../public/packs/long-beach-wa");

// A square hazard from lng 0..1, lat 0..1. One degree of latitude is about 110,946 m.
const square = {
  hazard: "tsunami",
  geometry: { type: "Polygon" as const, coordinates: [[[0, 0], [1, 0], [1, 1], [0, 1], [0, 0]]] as [number, number][][] },
};
const metresNorthOfSouthEdge = (m: number): [number, number] => [0.5, m / 110_946];

describe("official points and the tsunami danger zone (Sean, Dec 21, 2026)", () => {
  it("uses a 10 m border tolerance", () => {
    expect(OFFICIAL_POINT_BORDER_TOLERANCE_M).toBe(10);
  });

  it("keeps a point outside the hazard as safe", () => {
    const c = classifyOfficialPoint([0.5, -0.001], [square]);
    expect(c.placement).toBe("safe");
    expect(c.insideHazard).toBe(false);
  });

  it("keeps a point just inside the hazard edge as on the border", () => {
    const c = classifyOfficialPoint(metresNorthOfSouthEdge(7), [square]);
    expect(c.placement).toBe("border");
    expect(c.boundaryDistanceM!).toBeGreaterThan(6.5);
    expect(c.boundaryDistanceM!).toBeLessThan(7.5);
  });

  it("leaves out a point deep inside the hazard", () => {
    const c = classifyOfficialPoint(metresNorthOfSouthEdge(400), [square]);
    expect(c.placement).toBe("danger");
  });

  it("measures distance to safe ground, not to an edge shared by two overlapping hazard polygons", () => {
    // Second hazard square overlaps the first on lng 0.5..1. The shared edge at lng 0.5 is inside
    // the combined hazard, so a point next to it is still deep inside the danger zone.
    const overlap = {
      hazard: "tsunami",
      geometry: { type: "Polygon" as const, coordinates: [[[0.5, 0], [1.5, 0], [1.5, 1], [0.5, 1], [0.5, 0]]] as [number, number][][] },
    };
    const nearSharedEdge: [number, number] = [0.5 + 5 / (111_319.49 * Math.cos(0.5 * Math.PI / 180)), 0.5];
    const c = classifyOfficialPoint(nearSharedEdge, [square, overlap]);
    expect(c.placement).toBe("danger");
    expect(c.boundaryDistanceM!).toBeGreaterThan(1000);
  });

  it("never counts an 'Outside Hazard Area' polygon as danger", () => {
    const outside = { ...square, outsideHazard: true };
    expect(classifyOfficialPoint([0.5, 0.5], [outside]).placement).toBe("unknown");
  });

  it("keeps every official point when the pack has no hazard polygons", () => {
    const pts = [{ coordinates: [0.5, 0.5] as [number, number] }];
    expect(autoAddedOfficialPoints(pts, [])).toHaveLength(1);
  });

  it.skipIf(!existsSync(packDir))("Long Beach pack: drops only U Street south of Bay Avenue", () => {
    const zones = JSON.parse(readFileSync(path.join(packDir, "zones.json"), "utf8")).zones;
    const points = JSON.parse(readFileSync(path.join(packDir, "safe-points.json"), "utf8")).safePoints;
    const byName = new Map<string, ReturnType<typeof classifyOfficialPoint>>(
      points.map((p: { name: string; coordinates: [number, number] }) => [p.name, classifyOfficialPoint(p.coordinates, zones)]),
    );
    expect(points).toHaveLength(11);
    for (const name of [
      "Long Beach Assembly Area", "North Head Rd #2", "Willapa Wildlife Refuge HQ", "School Hill",
      "North Head Rd #3", "North Head Rd #1", "China Hill",
    ]) {
      expect(byName.get(name)!.placement, name).toBe("safe");
    }
    for (const name of ["Surfside Inn and Golf Course parking areas", "Douglas Drive", "Oysterville Road and Stackpole Road"]) {
      expect(byName.get(name)!.placement, name).toBe("border");
    }
    expect(byName.get("U Street south of Bay Avenue")!.placement).toBe("danger");
    expect(byName.get("U Street south of Bay Avenue")!.boundaryDistanceM!).toBeGreaterThan(400);

    const kept = autoAddedOfficialPoints(points, zones) as unknown as { name: string }[];
    expect(kept).toHaveLength(10);
    expect(kept.map((p) => p.name)).not.toContain("U Street south of Bay Avenue");
  });
});
