import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { PackManifest, SafePoint } from "@evacup/core";
import { createCoreAdapter } from "../src/adapter/coreAdapter";
import { createNoDataAdapter } from "../src/adapter/noDataAdapter";
import { findPackFile } from "../src/adapter/packAssets";
import { resolvePackCredits } from "../src/adapter/packCredits";
import { memoryPackSource } from "../src/adapter/packSource";
import { memoryStore } from "../src/adapter/storage";
import { createApp } from "../src/app";
import { areaSemanticsPresentation, catalogPlaceOptions } from "../src/area/areaRegistry";
import { en } from "../src/i18n/en";
import { pointCardHtml } from "../src/map/pointCard";
import { aboutScreen } from "../src/screens/credits";
import { pointsScreen } from "../src/screens/other";

const here = path.dirname(fileURLToPath(import.meta.url));
const alertsDir = path.resolve(here, "../public/packs/alerts");
const oceanParkDocPath = path.resolve(
  here,
  "../../../pack-inputs/published-local-points/wa/wadnr-brochure-oceanpark-2014.json",
);
const plain = { frame: false, mockPill: false };

const alertFixtures = {
  warningXml: readFileSync(path.join(alertsDir, "warning.xml"), "utf8"),
  advisoryXml: readFileSync(path.join(alertsDir, "advisory.xml"), "utf8"),
  exerciseXml: readFileSync(path.join(alertsDir, "exercise.xml"), "utf8"),
  flashFloodXml: readFileSync(path.join(alertsDir, "flash-flood-warning.xml"), "utf8"),
};

const WA_L26_SOURCE_LINE = "From Washington Geological Survey tsunami hazard data (Washington DNR).";
const WA_BROCHURE_SOURCE_LINE = "From Washington DNR's tsunami evacuation map for Ocean Park and Vicinity (2014).";
const WA_BROCHURE_APPROX_LINE = "Approximate location. Published 2014. Check with local officials for changes.";
const WA_AGENCY_LINE = "Washington DNR did not make EvacUp and does not endorse it.";

function buildMemoryPack(opts: {
  packId: string;
  region: string;
  sources: PackManifest["sources"];
  safePoints: SafePoint[];
  basemapPath?: string;
}) {
  const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
  const files: Record<string, Uint8Array> = {
    "zones.json": encode({ zones: [] }),
    "safe-points.json": encode({ safePoints: opts.safePoints }),
    "graph.json": encode({
      nodes: [
        { id: "n1", coordinates: [-124.05, 46.35], elevationM: 5 },
        { id: "n2", coordinates: [-124.04, 46.35], elevationM: 20 },
      ],
      edges: [
        { id: "e1", from: "n1", to: "n2", lengthM: 800, modes: ["walk", "drive"], flags: [] },
        { id: "e2", from: "n2", to: "n1", lengthM: 800, modes: ["walk", "drive"], flags: [] },
      ],
    }),
  };
  const extraFiles: PackManifest["files"][number][] = [];
  if (opts.basemapPath) {
    const stub = new Uint8Array([0x50, 0x4d, 0x54]);
    files[opts.basemapPath] = stub;
    extraFiles.push({
      path: opts.basemapPath,
      bytes: stub.byteLength,
      sha256: createHash("sha256").update(stub).digest("hex"),
      class: "H",
    });
  }
  const manifestFiles: PackManifest["files"] = [
    ...Object.entries(files)
      .filter(([p]) => p !== opts.basemapPath)
      .map(([p, bytes]) => ({
        path: p,
        bytes: bytes.byteLength,
        sha256: createHash("sha256").update(bytes).digest("hex"),
        class: "S" as const,
      })),
    ...extraFiles,
  ];
  const manifest: PackManifest = {
    schemaVersion: 2,
    packId: opts.packId,
    region: opts.region,
    builtAt: "2026-12-07T00:00:00Z",
    bounds: [-124.1, 46.28, -123.99, 46.56],
    sources: opts.sources,
    files: manifestFiles,
    signature: { algorithm: "Ed25519", keyId: "unsigned", value: "" },
  };
  files["manifest.json"] = encode(manifest);
  return { files, manifest };
}

describe("A9 + Lawyer 2026-12-07 ruling: WA source lines keyed by source ID with no DOGAMI fallback", () => {
  it("renders exact Lawyer-cleared WA strings for all 7 L26 and all 4 Ocean Park brochure points, with zero DOGAMI strings", async () => {
    const oceanParkDoc = JSON.parse(readFileSync(oceanParkDocPath, "utf8")) as {
      entries: Array<{ sourceId: string; brochureLabel: string }>;
    };
    const brochureIds = oceanParkDoc.entries.map((e) => e.sourceId);
    expect(brochureIds).toHaveLength(4);

    const l26Points: SafePoint[] = [1, 2, 3, 4, 5, 6, 7].map((n) => ({
      id: `wadnr-l26-${n}`,
      name: `WA L26 Assembly Area ${n}`,
      kind: "assembly-area",
      sourceId: "wadnr-ds22-l26",
      tier: 1,
      coordinates: [-124.04, 46.31 + n * 0.01],
    }));

    const brochurePoints: SafePoint[] = oceanParkDoc.entries.map((entry, idx) => ({
      id: entry.sourceId,
      name: entry.brochureLabel,
      kind: "published-local-assembly-area",
      sourceId: "wadnr-oceanpark-2014",
      tier: 2,
      coordinates: [-124.05, 46.48 + idx * 0.01],
    }));

    const { files, manifest } = buildMemoryPack({
      packId: "wa-333333333333",
      region: "Long Beach, Washington",
      sources: [
        {
          id: "wadnr-ds22-l26",
          dataset: "Washington DNR DS-22 L26 assembly areas",
          version: "2026",
          license: "Public Domain",
          attribution: "Washington Geological Survey (Washington DNR)",
          disclaimerSet: "wadnr-wa",
          zoneSemantics: "modeled-inundation",
        },
        {
          id: "wadnr-oceanpark-2014",
          dataset: "Washington DNR Ocean Park and Vicinity (2014)",
          version: "2014",
          license: "Public Domain",
          attribution: "Washington DNR, Tsunami Evacuation, Ocean Park and Vicinity (2014)",
          disclaimerSet: "wadnr-wa",
        },
      ],
      safePoints: [...l26Points, ...brochurePoints],
    });

    const adapter = createCoreAdapter({
      pack: memoryPackSource(files),
      alerts: alertFixtures,
      pmtilesUrl: "packs/wa-333333333333/basemap.pmtiles",
      store: memoryStore(),
      allowUnsigned: true,
    });

    const listed = await adapter.listPoints();
    expect(listed).toHaveLength(11);

    // Points list screen renders zero DOGAMI strings for the entire WA pack.
    const listHtml = pointsScreen(listed, plain);
    expect(listHtml).not.toMatch(/dogami/i);

    // Every L26 point renders exact Lawyer strings and zero DOGAMI strings.
    for (const l26 of l26Points) {
      const point = listed.find((p) => p.id === l26.id)!;
      expect(point).toBeDefined();
      expect(point.detail).toContain("Official assembly area.");
      expect(point.detail).toContain(WA_L26_SOURCE_LINE);
      expect(point.detail).toContain(WA_AGENCY_LINE);
      expect(point.detail).not.toMatch(/dogami/i);
      expect(point.detail).not.toMatch(/assembly point/i);

      const host = document.createElement("div");
      host.innerHTML = pointCardHtml(point, "0.4 mi east", { canGo: true });
      const card = host.querySelector<HTMLElement>("[data-map-point-card]")!;
      expect(card.textContent).not.toMatch(/dogami/i);
      expect(card.querySelector("[data-point-detail]")?.textContent).toBe("Official assembly area.");
      expect(card.querySelector("[data-point-approx]")).toBeNull();
      expect(card.querySelector("[data-point-source]")?.textContent).toBe(WA_L26_SOURCE_LINE);
      expect(card.querySelector("[data-point-agency]")?.textContent).toBe(WA_AGENCY_LINE);
      const aria = card.getAttribute("aria-label") ?? "";
      expect(aria).toContain(WA_L26_SOURCE_LINE);
      expect(aria).toContain(WA_AGENCY_LINE);
      expect(aria).not.toMatch(/dogami/i);
    }

    // Every Ocean Park 2014 brochure point renders exact Lawyer strings (with Approximate location) and zero DOGAMI strings.
    for (const bp of brochurePoints) {
      const point = listed.find((p) => p.id === bp.id)!;
      expect(point).toBeDefined();
      expect(point.detail).toContain("Official assembly area.");
      expect(point.detail).toContain(WA_BROCHURE_APPROX_LINE);
      expect(point.detail).toContain(WA_BROCHURE_SOURCE_LINE);
      expect(point.detail).toContain(WA_AGENCY_LINE);
      expect(point.detail).not.toMatch(/dogami/i);
      expect(point.detail).not.toMatch(/assembly point/i);

      const host = document.createElement("div");
      host.innerHTML = pointCardHtml(point, "0.6 mi east", { canGo: true });
      const card = host.querySelector<HTMLElement>("[data-map-point-card]")!;
      expect(card.textContent).not.toMatch(/dogami/i);
      expect(card.querySelector("[data-point-detail]")?.textContent).toBe("Official assembly area.");
      expect(card.querySelector("[data-point-approx]")?.textContent).toBe(WA_BROCHURE_APPROX_LINE);
      expect(card.querySelector("[data-point-source]")?.textContent).toBe(WA_BROCHURE_SOURCE_LINE);
      expect(card.querySelector("[data-point-agency]")?.textContent).toBe(WA_AGENCY_LINE);
      const aria = card.getAttribute("aria-label") ?? "";
      expect(aria).toContain(WA_BROCHURE_APPROX_LINE);
      expect(aria).toContain(WA_BROCHURE_SOURCE_LINE);
      expect(aria).toContain(WA_AGENCY_LINE);
      expect(aria).not.toMatch(/dogami/i);
    }

    // Credits and About screen for the WA area contain zero DOGAMI strings and use "Tsunami hazard data".
    const credits = resolvePackCredits(manifest);
    expect(credits.sections.some((s) => s.heading === "Tsunami hazard data")).toBe(true);
    const packStatus = await adapter.getMapPack();
    const aboutHtml = aboutScreen(plain, "#/home", packStatus);
    expect(aboutHtml).toContain("Tsunami hazard data");
    expect(aboutHtml).not.toMatch(/dogami/i);
    expect(aboutHtml).not.toContain("data-dogami-disclaimer");

    // Verify en.ts keys match Lawyer ruling verbatim.
    expect(en.waL26SourceLine).toBe(WA_L26_SOURCE_LINE);
    expect(en.waBrochureOceanPark2014SourceLine).toBe(WA_BROCHURE_SOURCE_LINE);
    expect(en.waBrochureOceanPark2014ApproximateLine).toBe(WA_BROCHURE_APPROX_LINE);
    expect(en.waDnrAgencyLine).toBe(WA_AGENCY_LINE);
  });

  it("shows no agency or source line for unknown sources and unprofiled WA IDs (never falls back to DOGAMI)", async () => {
    const { files } = buildMemoryPack({
      packId: "wa-333333333333",
      region: "Unknown Source Harbor",
      sources: [
        {
          id: "mystery-agency",
          dataset: "Mystery dataset",
          version: "1",
          license: "Public Domain",
          attribution: "Mystery Agency",
        },
        {
          id: "wadnr-unprofiled",
          dataset: "WA DNR unprofiled layer",
          version: "1",
          license: "Public Domain",
          attribution: "Washington DNR",
          disclaimerSet: "wadnr-wa",
        },
      ],
      safePoints: [
        {
          id: "mystery-point-1",
          name: "Mystery Assembly Area",
          kind: "assembly-area",
          sourceId: "mystery-agency",
          coordinates: [-124.04, 46.35],
        },
        {
          id: "wadnr-other-99",
          name: "Unprofiled WA Point",
          kind: "assembly-area",
          sourceId: "wadnr-unprofiled",
          coordinates: [-124.05, 46.36],
        },
      ],
    });

    const adapter = createCoreAdapter({
      pack: memoryPackSource(files),
      alerts: alertFixtures,
      pmtilesUrl: "packs/mystery/basemap.pmtiles",
      store: memoryStore(),
      allowUnsigned: true,
    });

    const listed = await adapter.listPoints();
    expect(listed).toHaveLength(2);
    for (const point of listed) {
      expect(point.detail).toBe("Assembly area. Source not confirmed. Check with local officials.");
      expect(point.sourceLine).toBeUndefined();
      expect(point.agencyLine).toBeUndefined();
      expect(point.approximateLine).toBeUndefined();
      const host = document.createElement("div");
      host.innerHTML = pointCardHtml(point, "0.2 mi north");
      const card = host.querySelector<HTMLElement>("[data-map-point-card]")!;
      expect(card.querySelector("[data-point-source]")).toBeNull();
      expect(card.querySelector("[data-point-agency]")).toBeNull();
      expect(card.querySelector("[data-point-approx]")).toBeNull();
      expect(card.textContent).not.toMatch(/dogami|washington dnr/i);
    }
  });
});

describe("A8: state names from core table and fail-closed area semantics", () => {
  it("resolves non-OR/WA state abbreviations via core US states table", () => {
    const options = catalogPlaceOptions([
      {
        areaId: "ca-123456abcdef",
        name: "Beacon Harbor",
        region: "Beacon Harbor, California",
        state: "CA",
        dir: "packs/ca-123456abcdef/",
        bounds: [-123.18, 40.94, -123.05, 41.05],
        pickablePlaces: [{ placeId: "0600001", name: "Beacon Harbor", coordinates: [-123.1, 41.0] }],
        labelOnlyPlaces: [],
        counts: { far: 0, bridgeDependent: 0, tightTiming: 0 },
        zoneSemantics: "evacuation-zone",
        disclaimerSet: "dogami-or",
        alerts: { nwsAreas: ["CA"], alertZones: ["CAZ101"], ntwcSegments: [["Beacon Harbor"]] },
        lineage: null,
        bytes: 1_000_000,
      },
    ]);
    expect(options[0]?.state).toBe("California");
    expect(options[0]?.display).toBe("Beacon Harbor, California");
  });

  it("fails closed to neutral hazard presentation with green tint off for unknown or mismatched profiles", () => {
    const unknown = areaSemanticsPresentation({
      disclaimerSet: "unknown-agency" as never,
      zoneSemantics: "evacuation-zone",
    });
    expect(unknown.disclaimerSet).toBeUndefined();
    expect(unknown.zoneSemantics).toBe("unknown");
    expect(unknown.hazardAreaLabel).toBe("Tsunami hazard area");
    expect(unknown.showOutsideHazardGreenTint).toBe(false);

    const mismatched = areaSemanticsPresentation({
      disclaimerSet: "dogami-or",
      zoneSemantics: "modeled-inundation",
    });
    expect(mismatched.disclaimerSet).toBeUndefined();
    expect(mismatched.showOutsideHazardGreenTint).toBe(false);
  });
});

describe("A10: production pack-load failure fallback uses noDataAdapter with no Seaside or warning copy", () => {
  it("renders no-data and follow-officials view with zero Seaside text, warnings, or points", async () => {
    const adapter = createNoDataAdapter(memoryStore());
    const decision = await adapter.getDecision("go-now");
    expect(decision.level).toBe("no-data");
    expect(decision.placeName).toBe("");
    expect(await adapter.listPoints()).toEqual([]);

    const root = document.createElement("div");
    document.body.appendChild(root);
    try {
      const app = createApp(root, adapter, { desktopMinWidth: 10_000 });
      history.replaceState(null, "", "#/no-data");
      await app.render();
      const text = root.textContent ?? "";
      expect(root.querySelector('[data-home-status="stale"]')).toBeTruthy();
      expect(text).toMatch(/alert status unknown|follow official instructions|not an all-clear/i);
      expect(text).not.toMatch(/seaside|clatsop|tsunami warning/i);
      app.destroy();
    } finally {
      root.remove();
    }
  });
});

describe("A6: already-signed packs containing seaside-base.pmtiles still load by manifest role", () => {
  it("detects seaside-base.pmtiles as the basemap file from manifest.files", async () => {
    const { files, manifest } = buildMemoryPack({
      packId: "legacy-signed",
      region: "Legacy Region",
      sources: [
        {
          id: "dogami-o-13-19",
          dataset: "DOGAMI O-13-19",
          version: "1",
          license: "Public Domain",
          attribution: "DOGAMI",
          disclaimerSet: "dogami-or",
        },
      ],
      safePoints: [
        {
          id: "o1319-asm-1",
          name: "Legacy High Ground",
          kind: "assembly-area",
          sourceId: "dogami-o-13-19",
          coordinates: [-124.04, 46.35],
        },
      ],
      basemapPath: "seaside-base.pmtiles",
    });
    const basemap = findPackFile(manifest.files, "basemap");
    expect(basemap).toBe("seaside-base.pmtiles");
    const adapter = createCoreAdapter({
      pack: memoryPackSource(files),
      alerts: alertFixtures,
      pmtilesUrl: `packs/legacy-signed/${basemap}`,
      store: memoryStore(),
      allowUnsigned: true,
    });
    const layers = await adapter.getMapLayers();
    expect(layers.pmtilesUrl).toBe("packs/legacy-signed/seaside-base.pmtiles");
  });
});
