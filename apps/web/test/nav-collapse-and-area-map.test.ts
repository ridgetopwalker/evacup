import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { createCoreAdapter } from "../src/adapter/coreAdapter";
import { memoryPackSource } from "../src/adapter/packSource";
import { memoryStore } from "../src/adapter/storage";
import { decisionScreen } from "../src/screens/decision";
import { navPhoneScreen } from "../src/screens/nav";

const here = path.dirname(fileURLToPath(import.meta.url));
const seasideDir = path.join(here, "../public/packs/seaside-sample");
const alertsDir = path.join(here, "../public/packs/alerts");
const plain = { frame: false, mockPill: false };

function packFiles(dir: string): Record<string, Uint8Array> {
  const out: Record<string, Uint8Array> = {};
  for (const name of ["manifest.json", "attribution.json", "zones.json", "safe-points.json", "graph.json"]) {
    try {
      out[name] = new Uint8Array(readFileSync(path.join(dir, name)));
    } catch {
      /* optional */
    }
  }
  return out;
}

function adapter(store = memoryStore()) {
  return createCoreAdapter({
    pack: memoryPackSource(packFiles(seasideDir)),
    alerts: {
      warningXml: readFileSync(path.join(alertsDir, "warning.xml"), "utf8"),
      advisoryXml: readFileSync(path.join(alertsDir, "advisory.xml"), "utf8"),
      exerciseXml: readFileSync(path.join(alertsDir, "exercise.xml"), "utf8"),
      flashFloodXml: readFileSync(path.join(alertsDir, "flash-flood-warning.xml"), "utf8"),
    },
    pmtilesUrl: "packs/seaside-sample/basemap.pmtiles",
    store,
  });
}

describe("route screen collapse", () => {
  it("drops Map only and uses the Details screen (tabs layout) on the route view", async () => {
    const route = await adapter().getRoute("go-now");
    const html = navPhoneScreen(route, plain, {
      mapAttribution: "© OpenStreetMap",
      weather: {
        source: "sample",
        asOfText: "Sample",
        stale: true,
        stub: true,
        stubNote: "STUB",
        hours: [],
        alerts: [],
      },
    });
    expect(html).not.toContain("data-map-only");
    expect(html).not.toContain("Map only");
    expect(html).not.toContain("data-collapse-turn");
    expect(html).not.toContain("data-next-turn-chip");
    expect(html).toContain("data-details-link");
    expect(html).toContain(">Details</a>");
    // Instruction is split into lead + street spans in the card; the full phrase is the accessible name.
    expect(html).toContain("Turn right</span><span class=\"instr-street\" data-instr-street>onto Synthetic Flooded Sho");
    expect(html).toContain("I've arrived");
    expect(html).not.toContain("I'm safe");
    expect(html).toContain("OpenStreetMap");
  });
});

describe("home area card", () => {
  it("shows the download nudge before maps are saved, not a map container", async () => {
    const home = await adapter().getDecision("safe");
    const zone = home.rows.find((r) => r.tone === "zone");
    expect(zone?.areaMap).toBe("nudge");
    const html = decisionScreen(home, plain);
    expect(html).toContain("data-area-nudge");
    expect(html).not.toContain("data-area-map");
    expect(html).toContain("Download maps for my area");
  });

  it("expands to an offline area map after maps are saved", async () => {
    const core = adapter();
    await core.markOfflineMapsSaved();
    const home = await core.getDecision("safe");
    const zone = home.rows.find((r) => r.tone === "zone");
    expect(zone?.areaMap).toBe("map");
    const html = decisionScreen(home, plain);
    expect(html).toContain("data-area-map");
    expect(html).toContain("official assembly areas");
    expect(html).toContain("OpenStreetMap");
    expect(html).not.toMatch(/Seasideside/);
  });
});
