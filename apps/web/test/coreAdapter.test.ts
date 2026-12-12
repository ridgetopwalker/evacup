import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { createCoreAdapter } from "../src/adapter/coreAdapter";
import { memoryPackSource } from "../src/adapter/packSource";
import { memoryStore } from "../src/adapter/storage";
import type { GeoJsonFeatureCollection } from "../src/adapter/types";
import { packSizeBytesFromManifest } from "../src/adapter/packAssets";
import { formatPackSize } from "../src/adapter/packSize";
import type { PackManifest } from "@evacup/core";
import { GPS_FLOOD_FIXTURE_LOCATION, GPS_FLOOD_ZONE_PACK, GPS_NOT_LOW_LYING_PACK } from "../src/adapter/floodFixtures";
import { t } from "../src/i18n/en";
import { decisionScreen } from "../src/screens/decision";
import { alertDetailScreen } from "../src/screens/other";
import { creditsScreen } from "../src/screens/credits";
import { weatherStripHtml } from "../src/ui/mapOverlays";

const here = path.dirname(fileURLToPath(import.meta.url));
const pub = path.resolve(here, "../public/packs");
const seasideDir = path.join(pub, "seaside-sample");
const bayDir = path.resolve(here, "fixtures/bay-sample");

function packFilesFrom(dir: string): Record<string, Uint8Array> {
  const out: Record<string, Uint8Array> = {};
  for (const name of ["manifest.json", "attribution.json", "zones.json", "safe-points.json", "graph.json"]) {
    out[name] = new Uint8Array(readFileSync(path.join(dir, name)));
  }
  return out;
}

function packBytesFrom(dir: string): number {
  const manifest = JSON.parse(readFileSync(path.join(dir, "manifest.json"), "utf8")) as PackManifest;
  return packSizeBytesFromManifest(manifest, {
    "manifest.json": statSync(path.join(dir, "manifest.json")).size,
  });
}

function loadContours(dir: string): GeoJsonFeatureCollection {
  const contoursPath = path.join(dir, "contours-synthetic.geojson");
  try {
    return JSON.parse(readFileSync(contoursPath, "utf8")) as GeoJsonFeatureCollection;
  } catch {
    return { type: "FeatureCollection", features: [] };
  }
}

function adapterFrom(dir: string, store = memoryStore()) {
  return createCoreAdapter({
    pack: memoryPackSource(packFilesFrom(dir)),
    alerts: {
      warningXml: readFileSync(path.join(pub, "alerts/warning.xml"), "utf8"),
      advisoryXml: readFileSync(path.join(pub, "alerts/advisory.xml"), "utf8"),
      exerciseXml: readFileSync(path.join(pub, "alerts/exercise.xml"), "utf8"),
      flashFloodXml: readFileSync(path.join(pub, "alerts/flash-flood-warning.xml"), "utf8"),
    },
    contours: loadContours(dir),
    pmtilesUrl: `packs/${path.basename(dir)}/basemap.pmtiles`,
    hillshadeUrl: "packs/hillshade-synthetic.png",
    store,
    packSizeBytes: packBytesFrom(dir),
  });
}

function adapter(store = memoryStore()) {
  return adapterFrom(seasideDir, store);
}

function bundledPackBytes(): number {
  return packBytesFrom(seasideDir);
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
    const go = await a.getDecision("go");
    // Distant warning + time window is GO_NOW after Sean 08:40 (no remaining GO row).
    expect(go.coreDecision?.action).toBe("GO_NOW");
    expect(go.level).toBe("go-now");
    expect(go.coreDecision?.matchedRuleId).toBe("tsunami-distant-warning-timed");
    expect(go.arrivalWindowText).toMatch(/about 1 hr/);
    expect(go.windowText).toBeUndefined();
    expect((await a.getDecision("go-now")).coreDecision?.action).toBe("GO_NOW");
    expect((await a.getDecision("stay")).coreDecision?.action).toBe("STAY");
  });

  it("#/go Why copy comes from the core distant-warning decision, not the mock nearby-earthquake text", async () => {
    const a = adapter();
    const go = await a.getDecision("go");
    const why = go.rows.find((r) => r.tone === "why")?.paragraphs ?? [];
    const blob = why.join(" ");
    const reasons = go.coreDecision?.reasons ?? [];
    expect(reasons.length).toBeGreaterThan(0);
    for (const reason of reasons) {
      expect(why).toContain(reason);
    }
    expect(blob).not.toMatch(/strong nearby earthquake/i);
    const html = decisionScreen(go, { frame: false, mockPill: false });
    expect(html).not.toMatch(/strong nearby earthquake/i);
    for (const reason of reasons) {
      expect(html).toContain(reason);
    }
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

  it("omits the route estimate from warning guidance when the fix is off the graph", async () => {
    const decision = await adapter().getDecision("go-now", { location: [-123.96095, 45.97905] });
    expect(decision).toMatchObject({ level: "go-now", inZone: true });
    expect(decision.subline).toBe(`${t("withFamilyFriends")} · ${decision.placeName}`);
    expect(decision.rows.find((row) => row.tone === "people")?.paragraphs).toEqual([
      `${t("leaveNowFamily")} ${t("dontPack")}`,
    ]);
  });

  it("lists pack safe points without unbuilt vertical-evacuation structures", async () => {
    const a = adapter();
    const pts = await a.listPoints();
    const ids = pts.map((p) => p.id);
    expect(ids).toContain("assembly");
    expect(ids).toContain("high-end");
    expect(ids).not.toContain("tower");
    // Lawyer item 4: an unprofiled tier-1 point gets the cleared sentence only (no sample suffix).
    expect(pts[0]?.detail).toBe("Assembly area. Source not confirmed. Check with local officials.");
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

  it("marks sample weather as cached and unavailable for display", async () => {
    const w = await adapter().getWeather();
    expect(w.stub).toBe(true);
    expect(w.stale).toBe(true);
    expect(w.hours).toHaveLength(6);
    expect(w.alerts.every((a) => /tsunami|flood|evacuation/i.test(a))).toBe(true);
  });

  it("alert detail keeps the issuer and time in the source section", async () => {
    const d = await adapter().getAlertDetail("go-now");
    expect(d.sourceParagraphs[0]).toMatch(/National Tsunami Warning Center/);
    expect(d.sourceParagraphs[1]).toMatch(/Issued/);
  });

  it("no-data and safe alert detail never show GO NOW or warning copy", async () => {
    const a = adapter();
    const stale = await a.getAlertDetail("no-data");
    expect(stale.headingLevel).toBe("no-data");
    expect(stale.feedStale).toBe(true);
    expect(stale.officialAlert).toBeUndefined();
    const staleBlob = `${stale.heading} ${stale.why.join(" ")} ${stale.sourceParagraphs.join(" ")}`;
    expect(staleBlob).not.toMatch(/GO NOW/i);
    expect(staleBlob).not.toMatch(/tsunami warning is in effect/i);
    expect(staleBlob).not.toMatch(/leave immediately/i);
    expect(stale.why.join(" ")).toMatch(/not an all-clear/i);

    const home = await a.getAlertDetail("safe");
    expect(home.headingLevel).toBe("safe");
    expect(home.feedStale).toBeFalsy();
    const homeBlob = `${home.heading} ${home.why.join(" ")} ${home.sourceParagraphs.join(" ")}`;
    expect(homeBlob).not.toMatch(/GO NOW/i);
    expect(homeBlob).not.toMatch(/tsunami warning is in effect/i);
    expect(homeBlob).not.toMatch(/leave immediately/i);
  });

  it("listPoints marks inZone only when classifyZoneLocation is inside, not near", async () => {
    const pts = await adapter().listPoints();
    const official = pts.filter((p) => p.kind === "official");
    expect(official.length).toBeGreaterThan(0);
    expect(official.every((p) => p.inZone === false)).toBe(true);
  });

  it("decision and alert copy use the wired route, pack and CAP time, not M0 mockup text", async () => {
    const a = adapter();
    const route = await a.getRoute("go-now");
    const goNow = await a.getDecision("go-now");
    const blob = `${goNow.subline ?? ""} ${goNow.rows.flatMap((r) => r.paragraphs ?? []).join(" ")} ${goNow.source.issuedText}`;
    expect(blob).toContain(route.destinationName);
    expect(blob).toContain(String(route.walkMiles));
    expect(blob).toMatch(/7:04 PM PT, Jan 1, 2026/);
    expect(blob).not.toMatch(/Seaside Heights/);
    expect(blob).not.toMatch(/December 3, 2026/);
    const detail = await a.getAlertDetail("go-now");
    expect(detail.sourceParagraphs.join(" ")).toMatch(/7:04 PM PT, Jan 1, 2026/);
    expect(detail.sourceParagraphs.join(" ")).not.toMatch(/December 3, 2026/);
  });

  it("wired safe home uses plain download wording, not the pack id or signature jargon", async () => {
    const a = adapter();
    const home = await a.getDecision("safe");
    const pack = await a.getMapPack();
    const bytes = bundledPackBytes();
    const sizeLabel = formatPackSize(bytes);
    expect(bytes).toBe(packBytesFrom(seasideDir));
    expect(bytes).toBeGreaterThan(0);
    expect(pack.name).toBe("seaside-sample");
    expect(pack.sizeLabel).toBe(sizeLabel);
    expect(pack.statusText).toBe(t("packUnsigned"));
    const maps = home.rows.find((r) => r.tone === "maps");
    expect(maps?.label).toBe(t("downloadMapsForMyArea"));
    expect(maps?.sublabel).toBeUndefined();
    expect(maps?.action).toBe("download-maps");
    const blob = `${maps?.label ?? ""} ${maps?.sublabel ?? ""}`;
    expect(blob).not.toMatch(/seaside-sample/);
    expect(blob).not.toMatch(/signed pack/i);
    expect(blob).not.toMatch(/52 MB/);
    expect(blob).not.toMatch(/Oregon & Washington coast/i);
    const zone = home.rows.find((r) => r.tone === "zone");
    expect(zone?.sublabel).toBe(home.inZoneText);
    expect(home.inZoneText).toBe(t("inZone"));
    const html = decisionScreen(home, { frame: false, mockPill: false });
    expect(html).toContain("Download maps for my area");
    expect(html).not.toContain("seaside-sample");
    expect(html).not.toContain("Bundled with the app");
    expect(html).not.toContain("Unsigned synthetic sample");
    expect(html).not.toMatch(/signed pack/i);
    expect(html).toContain("In the tsunami zone");
    expect(html).not.toContain("52 MB");
    expect(html).not.toMatch(/Oregon &amp; Washington coast|Oregon & Washington coast/);
    const about = home.rows.find((r) => r.href === "#/about?from=home");
    expect(about?.label).toBe("About");
    expect(html).toContain(">About<");
    expect(html).toContain('href="#/about?from=home"');
  });

  it("no-GPS flash-flood: unanswered and dismissed default to low-lying GO NOW; yes/no follow core", async () => {
    const a = adapter();
    const unknown = await a.getDecision("flash-flood");
    expect(unknown.level).toBe("go-now");
    expect(unknown.hazard).toBe("flood");
    expect(unknown.lowLying).toBe("unknown");
    expect(unknown.floodAsk?.question).toBe("Are you in a low-lying area or near a creek or river?");
    expect(unknown.coreDecision?.action).toBe("GO_NOW");
    expect(unknown.coreDecision?.matchedRuleId).toBe("flash-flood-warning");
    const unknownBlob = unknown.rows.flatMap((r) => r.paragraphs ?? []).join(" ");
    expect(unknownBlob).toContain("No low-lying-area answer was supplied. Treat your location as low-lying.");
    expect(unknownBlob).toContain("Move to higher ground now. Do not walk or drive through floodwater.");

    const dismissed = await a.getDecision("flash-flood", { dismissFloodAsk: true });
    expect(dismissed.level).toBe("go-now");
    expect(dismissed.floodAsk).toBeUndefined();
    expect(dismissed.coreDecision?.action).toBe("GO_NOW");
    expect(dismissed.rows.flatMap((r) => r.paragraphs ?? []).join(" ")).toContain(
      "No low-lying-area answer was supplied. Treat your location as low-lying.",
    );

    const yes = await a.getDecision("flash-flood", { lowLyingAnswer: "yes" });
    expect(yes.level).toBe("go-now");
    expect(yes.floodAsk).toBeUndefined();
    expect(yes.coreDecision?.matchedRuleId).toBe("flash-flood-warning");
    expect(yes.rows.flatMap((r) => r.paragraphs ?? []).join(" ")).toContain(
      "You reported being in a low-lying area or near a creek or river.",
    );

    const no = await a.getDecision("flash-flood", { lowLyingAnswer: "no" });
    expect(no.level).toBe("stay");
    expect(no.coreDecision?.action).toBe("STAY");
    expect(no.coreDecision?.matchedRuleId).toBe("flash-flood-warning-shelter");
    expect(no.subline).toBe("Move to higher ground or a higher floor. Do not walk or drive through floodwater.");
    expect(no.floodAsk).toBeUndefined();
  });

  it("GPS flash-flood: pack assessment decides low-lying vs not, and the ask is hidden", async () => {
    const a = adapter();
    const inZone = await a.getDecision("flash-flood", {
      location: GPS_FLOOD_FIXTURE_LOCATION,
      floodPack: GPS_FLOOD_ZONE_PACK,
    });
    expect(inZone.floodAsk).toBeUndefined();
    expect(inZone.level).toBe("go-now");
    expect(inZone.coreDecision?.action).toBe("GO_NOW");
    expect(inZone.coreDecision?.matchedRuleId).toBe("flash-flood-warning");
    expect(inZone.rows.flatMap((r) => r.paragraphs ?? []).join(" ")).toContain("Your location is inside a mapped flood zone.");

    const notLow = await a.getDecision("flash-flood", {
      location: GPS_FLOOD_FIXTURE_LOCATION,
      floodPack: GPS_NOT_LOW_LYING_PACK,
    });
    expect(notLow.floodAsk).toBeUndefined();
    expect(notLow.level).toBe("stay");
    expect(notLow.coreDecision?.action).toBe("STAY");
    expect(notLow.coreDecision?.matchedRuleId).toBe("flash-flood-warning-shelter");
    expect(notLow.subline).toBe("Move to higher ground or a higher floor. Do not walk or drive through floodwater.");
    expect(notLow.rows.flatMap((r) => r.paragraphs ?? []).join(" ")).toContain(
      "Pack data did not identify a low-lying area at your location.",
    );

    const bundled = await a.getDecision("flash-flood", { location: await a.getDefaultLocation() });
    expect(bundled.floodAsk).toBeUndefined();
    expect(bundled.coreDecision?.action).toBe("GO_NOW");
    expect(bundled.rows.flatMap((r) => r.paragraphs ?? []).join(" ")).toMatch(
      /Pack data is insufficient to assess your location|Pack elevation indicates higher ground nearby|mapped flood zone|mapped waterway/,
    );
  });

  it("distant tsunami warning with a time window is GO NOW, window shown as information", async () => {
    const a = adapter();
    const d = await a.getDecision("distant");
    expect(d.level).toBe("go-now");
    expect(d.coreDecision?.action).toBe("GO_NOW");
    expect(d.coreDecision?.matchedRuleId).toBe("tsunami-distant-warning-timed");
    expect(d.coreDecision?.timeWindowMinutes).toBe(240);
    expect(d.arrivalWindowText).toMatch(/about 4 hours/);
    expect(d.arrivalWindowText).toMatch(/information, not a delay/i);
    expect(d.windowText).toBeUndefined();
    const blob = d.rows.flatMap((r) => r.paragraphs ?? []).join(" ");
    expect(blob).toContain("A distant tsunami warning applies and an evacuation time window was supplied.");
    expect(blob).toMatch(/reported time window is about 240 minutes/);
  });
});

describe("region-neutral pack wiring", () => {
  it("sets the view bounds and center from a second pack's geometry", async () => {
    const a = adapterFrom(bayDir);
    const pack = await a.getMapPack();
    const layers = await a.getMapLayers();
    const home = await a.getDecision("safe");
    const loc = await a.getDefaultLocation();
    expect(pack.name).toBe("bay-sample");
    expect(pack.regionName).toBe("Bay City, CA");
    expect(pack.sizeLabel).toBe(formatPackSize(packBytesFrom(bayDir)));
    const bounds = [-122.46, 37.79, -122.441, 37.808] as const;
    expect(layers.bounds).toEqual(bounds);
    expect(loc).toEqual([(bounds[0] + bounds[2]) / 2, (bounds[1] + bounds[3]) / 2]);
    expect(home.placeName).toBe("Bay City, CA");
    expect(home.rows.find((r) => r.tone === "zone")?.label).toBe("Bay City, CA");
    const blob = `${home.placeName} ${home.rows.flatMap((r) => [r.label, r.sublabel, ...(r.paragraphs ?? [])]).join(" ")} ${pack.regionName} ${pack.name}`;
    expect(blob).not.toMatch(/Seaside/i);
    expect(JSON.stringify(layers.bounds)).not.toContain("-123.96");
  });
});

it("H2 omits placeholder strings from adapter views and rendered alert, weather and About screens", async () => {
  const core = adapter();
  const alertViews = await Promise.all(
    (["no-data", "safe", "go-now"] as const).map((scenario) => core.getAlertDetail(scenario)),
  );
  expect(alertViews.map((view) => view.headingLevel)).toEqual(["no-data", "safe", "go-now"]);
  expect(alertViews[2]?.officialAlert?.event).toMatch(/Tsunami Warning/i);
  const pack = await core.getMapPack();
  const weather = await core.getWeather();
  expect(pack.statusText).toMatch(/unsigned/i);
  expect(weather.stub).toBe(true);

  const frame = { frame: false, mockPill: false };
  const rendered = document.createElement("div");
  rendered.innerHTML = [
    ...alertViews.map((view) => alertDetailScreen(view, frame)),
    creditsScreen(frame, "#/home", pack),
    weatherStripHtml(weather),
  ].join("");
  expect(rendered.textContent).not.toMatch(/\bSTUB\b|snapshot not connected/i);
  expect(JSON.stringify({ alertViews, pack, weather })).not.toMatch(/\bSTUB\b/);
  expect(rendered.querySelector("[data-weather]")).toBeNull();
});
