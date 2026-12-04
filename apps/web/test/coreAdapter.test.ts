import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { createCoreAdapter } from "../src/adapter/coreAdapter";
import { memoryPackSource } from "../src/adapter/packSource";
import { memoryStore } from "../src/adapter/storage";
import type { GeoJsonFeatureCollection } from "../src/adapter/types";
import { BUNDLED_PACK_SIZE_PATHS, formatPackSize } from "../src/adapter/packSize";
import { FLASH_FLOOD_STUB, DISTANT_TSUNAMI_STUB } from "../src/adapter/stubs";
import { t } from "../src/i18n/en";
import { decisionScreen } from "../src/screens/decision";

const here = path.dirname(fileURLToPath(import.meta.url));
const pub = path.resolve(here, "../public/packs");

function packFiles(): Record<string, Uint8Array> {
  const out: Record<string, Uint8Array> = {};
  for (const name of ["manifest.json", "zones.json", "safe-points.json", "graph.json"]) {
    out[name] = new Uint8Array(readFileSync(path.join(pub, "seaside-sample", name)));
  }
  return out;
}

function bundledPackBytes(): number {
  const webRoot = path.resolve(here, "../public");
  return BUNDLED_PACK_SIZE_PATHS.reduce((sum, rel) => sum + statSync(path.join(webRoot, rel)).size, 0);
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
    packSizeBytes: bundledPackBytes(),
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

  it("wired safe home shows seaside-sample pack size and inZoneText, not M0 mock pack copy", async () => {
    const a = adapter();
    const home = await a.getDecision("safe");
    const pack = await a.getMapPack();
    const bytes = bundledPackBytes();
    const sizeLabel = formatPackSize(bytes);
    expect(bytes).toBe(43334);
    expect(pack.name).toBe("seaside-sample");
    expect(pack.sizeLabel).toBe(sizeLabel);
    expect(pack.statusText).toBe(t("packUnsigned"));
    const maps = home.rows.find((r) => r.tone === "maps");
    expect(maps?.label).toBe(`${pack.name} · ${sizeLabel}`);
    expect(maps?.sublabel).toBe(`${t("packBundled")} · ${t("packUnsigned")}`);
    expect(maps?.label).not.toMatch(/52 MB/);
    expect(maps?.sublabel).not.toMatch(/Oregon & Washington coast/i);
    const blob = `${maps?.label ?? ""} ${maps?.sublabel ?? ""}`;
    expect(blob).not.toMatch(/52 MB/);
    expect(blob).not.toMatch(/Oregon & Washington coast/i);
    const zone = home.rows.find((r) => r.tone === "zone");
    expect(zone?.sublabel).toBe(home.inZoneText);
    expect(home.inZoneText).toBe(t("inZone"));
    const html = decisionScreen(home, { frame: false, mockPill: false });
    expect(html).toContain("seaside-sample");
    expect(html).toContain(sizeLabel);
    expect(html).toContain("Bundled with the app");
    expect(html).toContain("Unsigned synthetic sample");
    expect(html).toContain("In the tsunami zone");
    expect(html).not.toContain("52 MB");
    expect(html).not.toMatch(/Oregon &amp; Washington coast|Oregon & Washington coast/);
  });

  it("flash-flood stub: unknown or dismissed is safer GO NOW; yes/no use core-shaped advice", async () => {
    const a = adapter();
    const unknown = await a.getDecision("flash-flood");
    expect(unknown.level).toBe("go-now");
    expect(unknown.hazard).toBe("flood");
    expect(unknown.lowLying).toBe("unknown");
    expect(unknown.floodAsk?.question).toBe("Are you in a low-lying area or near a creek or river?");
    expect(unknown.rows.flatMap((r) => r.paragraphs ?? []).join(" ")).toContain(FLASH_FLOOD_STUB);
    expect(unknown.coreDecision).toBeUndefined();

    const dismissed = await a.getDecision("flash-flood", { dismissFloodAsk: true });
    expect(dismissed.level).toBe("go-now");
    expect(dismissed.floodAsk).toBeUndefined();
    expect(dismissed.rows.flatMap((r) => r.paragraphs ?? []).join(" ")).toContain(t("floodUnknownAdvice"));

    const yes = await a.getDecision("flash-flood", { lowLying: true });
    expect(yes.level).toBe("go-now");
    expect(yes.floodAsk).toBeUndefined();
    expect(yes.rows.flatMap((r) => r.paragraphs ?? []).join(" ")).toContain(t("floodLowLyingAdvice"));

    const no = await a.getDecision("flash-flood", { lowLying: false });
    expect(no.level).toBe("stay");
    expect(no.subline).toBe("Move to higher ground or a higher floor. Avoid flood water.");
    expect(no.floodAsk).toBeUndefined();
  });

  it("distant tsunami stub is GO NOW with an informational arrival window", async () => {
    const a = adapter();
    const d = await a.getDecision("distant");
    expect(d.level).toBe("go-now");
    expect(d.arrivalWindowText).toMatch(/about 4 hours/);
    expect(d.arrivalWindowText).toMatch(/information, not a delay/i);
    expect(d.windowText).toBeUndefined();
    expect(d.rows.flatMap((r) => r.paragraphs ?? []).join(" ")).toContain(DISTANT_TSUNAMI_STUB);
    expect(d.coreDecision).toBeUndefined();
  });
});
