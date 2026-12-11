import { describe, expect, it } from "vitest";
import {
  DEFAULT_LAYER_VISIBILITY,
  MAP_LAYERS,
  enforceMustKeep,
  parseLayerVisibility,
  setLayerVisible,
} from "../src/map/layers";
import { LAYER_PREFS_KEY, loadLayerVisibility, toggleLayer } from "../src/map/layerPrefs";
import { memoryStore } from "../src/adapter/storage";
import { layerToggleHtml, mapCreditHtml, weatherStripHtml } from "../src/ui/mapOverlays";

describe("layer policy (plan §4.2 must-keep)", () => {
  it("locks base, zones, safe points and route; topo is helpful and toggleable", () => {
    const locked = MAP_LAYERS.filter((l) => l.locked).map((l) => l.id).sort();
    expect(locked).toEqual(["base", "route", "safe-points", "zones"]);
    expect(MAP_LAYERS.find((l) => l.id === "topo")?.locked).toBe(false);
    for (const l of MAP_LAYERS) if (l.locked) expect(l.relevance).toBe("S");
  });

  it("must-keep layers cannot be toggled off", () => {
    for (const id of ["base", "zones", "safe-points", "route"] as const) {
      expect(setLayerVisible(DEFAULT_LAYER_VISIBILITY, id, false)[id]).toBe(true);
    }
    expect(setLayerVisible(DEFAULT_LAYER_VISIBILITY, "topo", false).topo).toBe(false);
  });

  it("stored attempts to hide safety layers are ignored", () => {
    const v = parseLayerVisibility({ base: false, zones: false, "safe-points": false, route: false, topo: false });
    expect(v).toEqual({ base: true, topo: false, zones: true, "safe-points": true, route: true });
    expect(enforceMustKeep(null).base).toBe(true);
    expect(parseLayerVisibility("junk").topo).toBe(true);
  });

  it("toggle prefs persist only in the browser store and keep S layers on", () => {
    const store = memoryStore();
    expect(toggleLayer("topo", store).topo).toBe(false);
    expect(toggleLayer("zones", store).zones).toBe(true);
    expect(loadLayerVisibility(store).topo).toBe(false);
    expect(store.get(LAYER_PREFS_KEY)).toContain('"zones":true');
  });

  it("layer panel renders locked rows without a switch and topo with a switch", () => {
    const html = layerToggleHtml(DEFAULT_LAYER_VISIBILITY);
    expect(html).toContain('data-layer="zones" data-locked="1"');
    expect(html).not.toContain('data-layer-toggle="zones"');
    expect(html).toContain('data-layer-toggle="topo"');
  });

  it("map mark is © OpenStreetMap linking to About, without USGS or DOGAMI lines", () => {
    const html = mapCreditHtml("nav", undefined, "© OpenStreetMap");
    expect(html).toContain('href="#/about?from=nav"');
    expect(html).toContain("© OpenStreetMap");
    expect(html).not.toContain("USGS 3DEP");
    expect(html).not.toContain("DOGAMI");
  });

  it("hides sample weather and shows the as-of time for cached observations", () => {
    const weather = {
      source: "National Weather Service",
      asOfText: "9:00 AM PT",
      stale: true,
      stub: true,
      hours: [{ label: "Now", tempF: 52, wind: "W 12 mph", summary: "Cloudy" }],
      alerts: ["Tsunami Warning"],
    };
    expect(weatherStripHtml(weather)).toBe("");
    const html = weatherStripHtml({ ...weather, stub: false });
    expect(html).toContain("As of 9:00 AM PT");
    expect(html).toContain("Cached");
    expect(html).toContain("Evacuation-relevant only");
  });
});
