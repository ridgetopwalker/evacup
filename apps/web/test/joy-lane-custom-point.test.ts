import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createCoreAdapter } from "../src/adapter/coreAdapter";
import { memoryPackSource } from "../src/adapter/packSource";
import { memoryStore } from "../src/adapter/storage";
import { checkDangerZone } from "../src/map/customPointZone";
import { idleFlow, reduceFlow } from "../src/map/customPointFlow";

const here = path.dirname(fileURLToPath(import.meta.url));
const lbDir = path.resolve(here, "../public/packs/long-beach-wa");
function lbFiles(): Record<string, Uint8Array> {
  const out: Record<string, Uint8Array> = {};
  for (const name of ["manifest.json", "attribution.json", "zones.json", "safe-points.json", "graph.json", "area-names.json", "routes.json"]) {
    out[name] = new Uint8Array(readFileSync(path.join(lbDir, name)));
  }
  return out;
}
const adapter = () =>
  createCoreAdapter({ pack: memoryPackSource(lbFiles()), pmtilesUrl: "packs/long-beach-wa/basemap.pmtiles", store: memoryStore() });

// Joy Lane (OSM way 6083286), Nahcotta, Pacific County, WA, north end first.
// The lane sits inside a safe "island" (an interior ring) of the local Cascadia zone, about 60 m
// from the nearest hazard edge at the north end. Sean reported (Dec 21, 2026) that the in-zone
// double-check fired for a point on the north end; the zone data itself says the lane is outside.
const JOY_LANE: [number, number][] = [
  [-124.0281997, 46.5162073],
  [-124.0280918, 46.5161775],
  [-124.0280106, 46.5161194],
  [-124.0279028, 46.5159699],
  [-124.027845, 46.5158478],
  [-124.0278033, 46.5156511],
  [-124.0277454, 46.5151854],
  [-124.0277232, 46.5147583],
  [-124.0277219, 46.5143318],
  [-124.0277493, 46.514216],
];

describe("Joy Lane, north end, is outside the mapped tsunami hazard zones", () => {
  it("classifies every Joy Lane node as outside, so the custom-point flow asks for one confirmation", async () => {
    const zones = (await adapter().getMapLayers()).zones;
    for (const point of JOY_LANE) {
      expect(checkDangerZone(point, zones).status, String(point)).toBe("outside");
    }
    const north = JOY_LANE[0];
    const opened = reduceFlow(idleFlow, { type: "open", location: north, check: checkDangerZone(north, zones) }).state;
    expect(reduceFlow(opened, { type: "proceed" }).state.step).toBe("confirm");
  });

  it("still treats a spot just west of the north end, inside the hazard, as inside", async () => {
    const zones = (await adapter().getMapLayers()).zones;
    // About 120 m west of the north end, across the hole edge into the local zone.
    const west: [number, number] = [-124.0281997 - 120 / (111320 * Math.cos((46.516 * Math.PI) / 180)), 46.5162073];
    expect(checkDangerZone(west, zones).status).toBe("inside");
  });
});
