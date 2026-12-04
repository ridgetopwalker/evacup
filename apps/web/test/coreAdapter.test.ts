import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { createCoreAdapter } from "../src/adapter/coreAdapter";
import { memoryPackSource } from "../src/adapter/packSource";
import { memoryStore } from "../src/adapter/storage";
import type { GeoJsonFeatureCollection } from "../src/adapter/types";

const here = path.dirname(fileURLToPath(import.meta.url));
const pub = path.resolve(here, "../public/packs");

function packFiles(): Record<string, Uint8Array> {
  const out: Record<string, Uint8Array> = {};
  for (const name of ["manifest.json", "zones.json", "safe-points.json", "graph.json"]) {
    out[name] = new Uint8Array(readFileSync(path.join(pub, "seaside-sample", name)));
  }
  return out;
}

function adapter(store = memoryStore()) {
  return createCoreAdapter({
    pack: memoryPackSource(packFiles()),
    alerts: {
      warningXml: readFileSync(path.join(pub, "alerts/warning.xml"), "utf8"),
      advisoryXml: readFileSync(path.join(pub, "alerts/advisory.xml"), "utf8"),
      exerciseXml: readFileSync(path.join(pub, "alerts/exercise.xml"), "utf8"),
    },
    contours: JSON.parse(readFileSync(path.join(pub, "seaside-sample/contours-synthetic.geojson"), "utf8")) as GeoJsonFeatureCollection,
    pmtilesUrl: "packs/seaside-sample/basemap.pmtiles",
    hillshadeUrl: "packs/hillshade-synthetic.png",
    store,
  });
}

describe("core-backed UI adapter", () => {
  it("fresh no-alert home is the safe state; stale feed is no-data, never all clear", async () => {
    const a = adapter();
    const home = await a.getDecision("safe");
    expect(home.level).toBe("safe");
    expect(home.coreDecision?.action).toBe("NO_DATA");
    const stale = await a.getDecision("no-data");
    expect(stale.level).toBe("no-data");
    expect(stale.headline).toMatch(/enough data/i);
  });

  it("maps bundled CAP fixtures through evaluateRules", async () => {
    const a = adapter();
    expect((await a.getDecision("go")).coreDecision?.action).toBe("GO");
    expect((await a.getDecision("go")).level).toBe("go");
    expect((await a.getDecision("go-now")).coreDecision?.action).toBe("GO_NOW");
    expect((await a.getDecision("stay")).coreDecision?.action).toBe("STAY");
  });

  it("practice uses the exercise fixture and sets the practice flag", async () => {
    const a = adapter();
    const d = await a.getDecision("go-now", { practice: true });
    expect(d.practice).toBe(true);
    expect(d.coreDecision?.action).toBe("GO_NOW");
  });

  it("zone check uses core classifyZoneLocation on the pack zones", async () => {
    const a = adapter();
    const d = await a.getDecision("go-now");
    expect(d.inZone).toBe(true);
    expect(d.inZoneText).toBe("In the tsunami zone");
  });

  it("route comes from the core router on the pack graph", async () => {
    const a = adapter();
    const r = await a.getRoute("go-now");
    expect(r.geometry.length).toBeGreaterThan(1);
    expect(["Synthetic Route High End", "Synthetic Assembly Area", "Synthetic Boundary Point"]).toContain(r.destinationName);
    expect(r.destinationName).not.toMatch(/Vertical/);
    expect(r.walkMinutes).toBeGreaterThan(0);
    expect(r.nextStep.instruction.length).toBeGreaterThan(0);
  });

  it("lists pack safe points without unbuilt vertical-evacuation structures", async () => {
    const a = adapter();
    const pts = await a.listPoints();
    const ids = pts.map((p) => p.id);
    expect(ids).toContain("assembly");
    expect(ids).toContain("high-end");
    expect(ids).not.toContain("tower");
  });

  it("custom points stay in the local store", async () => {
    const store = memoryStore();
    const a = adapter(store);
    await a.addCustomPoint({ name: "  Hill shed " });
    expect(store.get("evacup.points.custom.v1")).toContain("Hill shed");
    expect((await a.listPoints()).at(-1)?.name).toBe("Hill shed");
  });

  it("map layers include zones (local and distant), safe points without ves, and the pmtiles url", async () => {
    const a = adapter();
    const m = await a.getMapLayers();
    expect(m.pmtilesUrl).toContain("basemap.pmtiles");
    const sources = m.zones.features.map((f) => f.properties.tsunamiSource);
    expect(sources).toContain("local");
    expect(sources).toContain("distant");
    expect(m.safePoints.features.map((f) => f.properties.id)).not.toContain("tower");
  });

  it("weather strip is a marked stub, cached, evacuation-relevant", async () => {
    const w = await adapter().getWeather();
    expect(w.stub).toBe(true);
    expect(w.stale).toBe(true);
    expect(w.stubNote).toMatch(/STUB/);
    expect(w.hours).toHaveLength(6);
    expect(w.alerts.every((a) => /tsunami|flood|evacuation/i.test(a))).toBe(true);
  });

  it("alert detail marks the poller as a stub", async () => {
    const d = await adapter().getAlertDetail("go-now");
    expect(d.sourceParagraphs.join(" ")).toMatch(/STUB: alert poller/);
  });
});
