import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { classifyZoneLocation } from "@evacup/core";
import { zoneGeometryUnion } from "../src/adapter/coreAdapter";
import { ZONE_HAZARD_FILTER, ZONE_OUTSIDE_FILTER } from "../src/ui/map";
import { dangerZoneLegendHtml } from "../src/ui/dangerZoneToggle";
import { en } from "../src/i18n/en";

const here = path.dirname(fileURLToPath(import.meta.url));
const packDir = path.resolve(here, "../public/packs/seaside-or");

const sq = (x0: number, y0: number, x1: number, y1: number) => ({
  type: "Polygon" as const,
  coordinates: [[[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]]],
});

describe("tsunami zone overlay data (Sean 1:56 PM PT)", () => {
  it("never merges DOGAMI 'Outside Hazard Area' polygons into the hazard zone", () => {
    const zones = [
      { id: "z-local", sourceId: "s", hazard: "tsunami", tsunamiSource: "local", geometry: sq(0, 0, 1, 1) },
      { id: "z-out", sourceId: "s", hazard: "tsunami", outsideHazard: true, geometry: sq(-10, -10, 10, 10) },
    ] as never;
    const union = zoneGeometryUnion(zones);
    expect(union?.type).toBe("MultiPolygon");
    expect((union as unknown as { coordinates: unknown[] }).coordinates).toHaveLength(1);
    expect(classifyZoneLocation([5, 5], union!, 0)).toBe("outside");
    expect(classifyZoneLocation([0.5, 0.5], union!, 0)).toBe("inside");
  });

  it("map filters split tsunami hazard tiers from outside-hazard land", () => {
    expect(ZONE_HAZARD_FILTER).toEqual(["all", ["==", ["get", "hazard"], "tsunami"], ["!=", ["get", "outsideHazard"], true]]);
    expect(ZONE_OUTSIDE_FILTER).toEqual(["all", ["==", ["get", "hazard"], "tsunami"], ["==", ["get", "outsideHazard"], true]]);
  });

  it("legend says Tsunami hazard zone / Outside hazard zone / Evacuation points", () => {
    const html = dangerZoneLegendHtml();
    expect(html).toContain("Tsunami hazard zone");
    expect(html).toContain("Outside hazard zone");
    expect(html).toContain("Evacuation points");
    expect(html).not.toContain("Official assembly area");
    expect(`${html} ${en.zoneLegendHazard} ${en.zoneLegendOutside}`).not.toMatch(/safe/i);
    expect(html).toContain("hidden");
  });

  it.skipIf(!existsSync(packDir))("Seaside pack: every official assembly area is outside the hazard union", () => {
    const zones = JSON.parse(readFileSync(path.join(packDir, "zones.json"), "utf8")).zones;
    const points = JSON.parse(readFileSync(path.join(packDir, "safe-points.json"), "utf8")).safePoints;
    const union = zoneGeometryUnion(zones)!;
    const statuses = points.map((p: { coordinates: [number, number] }) => classifyZoneLocation(p.coordinates, union, 0));
    expect(points.length).toBe(13);
    expect(statuses.filter((s: string) => s === "inside")).toHaveLength(0);
  });
});
