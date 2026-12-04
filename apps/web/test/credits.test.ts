import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { createCoreAdapter } from "../src/adapter/coreAdapter";
import { memoryPackSource } from "../src/adapter/packSource";
import { memoryStore } from "../src/adapter/storage";
import type { GeoJsonFeatureCollection } from "../src/adapter/types";
import { creditsScreen, dogamiShortHtml } from "../src/screens/credits";
import { officialSourceLabel } from "../src/adapter/sourceLabel";
import { alertDetailScreen, pointsScreen } from "../src/screens/other";
import { decisionScreen } from "../src/screens/decision";
import { navDesktopScreen, navPhoneScreen } from "../src/screens/nav";
import { mapCreditHtml } from "../src/ui/mapOverlays";
import { formatPtAsOf, formatPtHm } from "../src/ui/time";
import { parseRoute } from "../src/router";
import { DEFAULT_LAYER_VISIBILITY } from "../src/map/layers";

const here = path.dirname(fileURLToPath(import.meta.url));
const pub = path.resolve(here, "../public/packs");
const plain = { frame: false, mockPill: false };

function adapter() {
  const files: Record<string, Uint8Array> = {};
  for (const name of ["manifest.json", "zones.json", "safe-points.json", "graph.json"]) {
    files[name] = new Uint8Array(readFileSync(path.join(pub, "seaside-sample", name)));
  }
  return createCoreAdapter({
    pack: memoryPackSource(files),
    alerts: {
      warningXml: readFileSync(path.join(pub, "alerts/warning.xml"), "utf8"),
      advisoryXml: readFileSync(path.join(pub, "alerts/advisory.xml"), "utf8"),
      exerciseXml: readFileSync(path.join(pub, "alerts/exercise.xml"), "utf8"),
    },
    contours: JSON.parse(
      readFileSync(path.join(pub, "seaside-sample/contours-synthetic.geojson"), "utf8"),
    ) as GeoJsonFeatureCollection,
    pmtilesUrl: "packs/seaside-sample/basemap.pmtiles",
    hillshadeUrl: "packs/hillshade-synthetic.png",
    store: memoryStore(),
  });
}

describe("credits screen (Lawyer memo drop-in text)", () => {
  const html = creditsScreen(plain);
  it("is reachable at #/credits", () => {
    expect(parseRoute("#/credits").name).toBe("credits");
  });
  it("shows OSM with the ODbL URL written out", () => {
    expect(html).toContain(
      "Map data © OpenStreetMap contributors, available under the Open Database License (ODbL) 1.0.",
    );
    expect(html).toContain("https://www.openstreetmap.org/copyright");
    expect(html).toContain("https://opendatacommons.org/licenses/odbl/1-0/");
  });
  it("credits USGS 3DEP and NOAA", () => {
    expect(html).toContain("U.S. Geological Survey, 3D Elevation Program (3DEP).");
    expect(html).toContain("NOAA Office for Coastal Management (formerly NOAA Coastal Services Center), coastal DEM.");
  });
  it("carries the full DOGAMI disclaimer", () => {
    expect(html).toContain("DOGAMI data is for informational purposes and may not have been prepared for or be suitable for legal, engineering, surveying, or site-specific purposes.");
    expect(html).toContain("There is no guarantee of safety at temporary assembly areas, and some are on private property where access may not be granted outside a disaster.");
  });
  it("says EvacUp is not affiliated with or endorsed by DOGAMI, the State of Oregon, or NWS/NOAA", () => {
    expect(html).toContain(
      "not affiliated with or endorsed by DOGAMI, the State of Oregon, NOAA, the National Weather Service, or the National Tsunami Warning Center",
    );
  });
  it("has no agency logos or images and no WorldCover credit (no landcover layer shipped)", () => {
    expect(html).not.toContain("<img");
    expect(html).not.toMatch(/worldcover/i);
  });
});

describe("map corner and DOGAMI short disclaimer", () => {
  it("map credit shows © OpenStreetMap contributors and links to in-app credits", () => {
    const c = mapCreditHtml();
    expect(c).toContain("© OpenStreetMap contributors");
    expect(c).toContain('href="#/credits?from=nav"');
  });
  it("route screens (phone and desktop) carry the short DOGAMI disclaimer", async () => {
    const r = await adapter().getRoute("go-now");
    for (const html of [
      navPhoneScreen(r, plain, { layers: DEFAULT_LAYER_VISIBILITY }),
      navDesktopScreen(r, plain, { layers: DEFAULT_LAYER_VISIBILITY }),
    ]) {
      expect(html).toContain("data-dogami-short");
      expect(html).toContain("Evacuation zones and assembly areas: Oregon DOGAMI (informational). Follow official instructions.");
      expect(html).toContain("© OpenStreetMap contributors");
    }
  });
  it("assembly-area (points) screen carries the short DOGAMI disclaimer", async () => {
    const html = pointsScreen(await adapter().listPoints(), plain);
    expect(html).toContain("data-dogami-short");
    expect(dogamiShortHtml()).toContain("#/credits");
  });
});

describe("official alert text and EvacUp guidance", () => {
  it("shows the CAP headline, description and instruction verbatim with source and as-of time (PT)", async () => {
    const d = await adapter().getAlertDetail("go-now");
    expect(d.officialAlert?.headline).toBe("SYNTHETIC warning & drill");
    expect(d.officialAlert?.description).toBe("SYNTHETIC <coastal> warning.");
    expect(d.officialAlert?.instruction).toBe("SYNTHETIC instructions");
    expect(d.officialAlert?.sourceLabel).toBe("National Tsunami Warning Center alert:");
    expect(d.officialAlert?.asOfText).toBe("As of 7:04 PM PT, Jan 1, 2026");
    const html = alertDetailScreen(d, plain);
    expect(html).toContain("data-official-alert");
    expect(html).toContain("SYNTHETIC warning &amp; drill");
    expect(html).toContain("SYNTHETIC &lt;coastal&gt; warning.");
    expect(html).toContain("data-guidance-label");
    expect(html).toContain("EvacUp guidance");
  });
  it("labels an exercise alert as practice", async () => {
    const d = await adapter().getAlertDetail("go-now", { practice: true });
    expect(d.officialAlert?.practice).toBe(true);
    expect(alertDetailScreen(d, plain)).toContain("PRACTICE alert (Exercise/Test)");
  });
  it("stale feed: alert detail and no-data screen say follow local officials, no all-clear, no GO NOW heading", async () => {
    const d = await adapter().getAlertDetail("no-data");
    expect(d.feedStale).toBe(true);
    expect(d.officialAlert).toBeUndefined();
    const html = alertDetailScreen(d, plain);
    expect(html).toContain("Follow local officials.");
    expect(html).toContain("Last update time unknown");
    expect(html).toContain("data-last-heard");
    expect(html).not.toContain('class="now-on-light"');
    expect(html).not.toMatch(/tsunami warning is in effect/i);
    expect(d.why.join(" ")).not.toMatch(/GO NOW/i);
    const nd = decisionScreen(await adapter().getDecision("no-data"), plain);
    expect(nd).toContain("Follow local officials.");
    expect(nd).toContain("Last update time unknown");
    expect(nd).not.toContain("You&#39;re safe");
  });
  it("decision screens with EvacUp advice carry the EvacUp guidance label", async () => {
    for (const s of ["go", "go-now", "stay"] as const) {
      expect(decisionScreen(await adapter().getDecision(s), plain)).toContain("EvacUp guidance");
    }
  });
  it("formats PT times", () => {
    expect(formatPtAsOf("2026-07-01T19:00:00Z")).toBe("12:00 PM PT, Jul 1, 2026");
    expect(formatPtAsOf("nope")).toBe("nope");
    expect(formatPtHm("2026-01-02T03:04:05Z")).toBe("7:04 PM PT");
  });
  it("credits Back returns to the caller", () => {
    expect(creditsScreen(plain, "#/nav?scenario=go-now")).toContain('href="#/nav?scenario=go-now"');
    expect(creditsScreen(plain)).toContain('href="#/maps"');
  });
  it("derives the official source label from sender or senderName, with a generic fallback", () => {
    expect(officialSourceLabel({ sender: "ntwc-fixture@example.invalid" })).toBe("National Tsunami Warning Center alert:");
    expect(officialSourceLabel({ sender: "ops@weather.gov" })).toBe("National Weather Service alert:");
    expect(officialSourceLabel({ sender: "unknown@example.invalid" })).toBe("Official alert:");
    expect(officialSourceLabel({ sender: "County OEM" })).toBe("County OEM alert:");
    expect(officialSourceLabel({ sender: "x@y.z", senderName: "State warning point" })).toBe("State warning point alert:");
    expect(officialSourceLabel({ sender: "" })).toBe("Official alert:");
  });
});
