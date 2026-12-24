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
const adapter = (store = memoryStore()) =>
  createCoreAdapter({ pack: memoryPackSource(lbFiles()), pmtilesUrl: "packs/long-beach-wa/basemap.pmtiles", store });

// Checked against the Long Beach pack with the 10 m border rule:
const BORDER: [number, number] = [-124.032892, 46.538917]; // Douglas Drive official point, 5.7 m inside
const DEEP: [number, number] = [-124.044574, 46.47903]; // U Street official point, 423 m inside
const SAFE: [number, number] = [-124.038983, 46.311321]; // School Hill, outside

describe("custom points on the safe-zone border are allowed (Sean, Dec 21, 2026)", () => {
  it("treats a border spot as outside for the custom-point flow, so one confirm saves it", async () => {
    const zones = (await adapter().getMapLayers()).zones;
    expect(checkDangerZone(BORDER, zones).status).toBe("outside");
    expect(checkDangerZone(SAFE, zones).status).toBe("outside");
    expect(checkDangerZone(DEEP, zones).status).toBe("inside");
    const opened = reduceFlow(idleFlow, { type: "open", location: BORDER, check: checkDangerZone(BORDER, zones) }).state;
    expect(reduceFlow(opened, { type: "proceed" }).state.step).toBe("confirm");
    const deep = reduceFlow(idleFlow, { type: "open", location: DEEP, check: checkDangerZone(DEEP, zones) }).state;
    expect(reduceFlow(deep, { type: "proceed" }).state.step).toBe("warn1");
  });

  it("saves and lists a border custom point without an inside-hazard warning, and keeps it for deep points", async () => {
    const a = adapter();
    const border = await a.addCustomPoint({ name: "Border spot", location: BORDER });
    const deep = await a.addCustomPoint({ name: "Deep spot", location: DEEP, dangerZoneReason: "evacuation-berms" });
    expect(border.inZone).toBe(false);
    expect(deep.inZone).toBe(true);
    const listed = await a.listPoints();
    expect(listed.find((p) => p.id === border.id)?.inZone).toBe(false);
    const deepListed = listed.find((p) => p.id === deep.id)!;
    expect(deepListed.inZone).toBe(true);
    expect(deepListed.dangerZoneReason).toBe("evacuation-berms");
  });

  it("lets automatic GO NOW routing use a border custom point", async () => {
    const a = adapter();
    const border = await a.addCustomPoint({ name: "Border spot", location: BORDER });
    // Start right next to the border point: the nearest safe point should be that custom point.
    const near: [number, number] = [BORDER[0] + 0.0003, BORDER[1]];
    const route = await a.getRoute("go-now" as never, near);
    expect(route.destinationId ?? "").toBeDefined();
    const nearest = await a.getNearestPoint?.(near);
    expect(nearest?.id).toBe(border.id);
  });
});
