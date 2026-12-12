import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { PackManifest, SafePoint } from "@evacup/core";
import { createCoreAdapter } from "../src/adapter/coreAdapter";
import { memoryPackSource } from "../src/adapter/packSource";
import { memoryStore } from "../src/adapter/storage";
import type { EvacPoint } from "../src/adapter/types";
import { t } from "../src/i18n/en";
import { pointCardHtml } from "../src/map/pointCard";
import { aboutScreen } from "../src/screens/credits";
import { pointsScreen } from "../src/screens/other";

/**
 * WWD-34a merge (Lawyer condition): official point source, approximate-location and
 * agency lines come from ONE code path keyed by the point's source ID. HEAD's tier-2
 * presentation (distinct marker, approximate-location notice) is kept on the same row.
 * No WA point, and no unknown-source point, ever renders DOGAMI text.
 */

const here = path.dirname(fileURLToPath(import.meta.url));
const alertsDir = path.resolve(here, "../public/packs/alerts");
const alertFixtures = {
  warningXml: readFileSync(path.join(alertsDir, "warning.xml"), "utf8"),
  advisoryXml: readFileSync(path.join(alertsDir, "advisory.xml"), "utf8"),
  exerciseXml: readFileSync(path.join(alertsDir, "exercise.xml"), "utf8"),
  flashFloodXml: readFileSync(path.join(alertsDir, "flash-flood-warning.xml"), "utf8"),
};

const DOGAMI_LINE = t("dogamiSourceLine");
const WA_L26_SOURCE_LINE = t("waL26SourceLine");
const WA_BROCHURE_SOURCE_LINE = t("waBrochureOceanPark2014SourceLine");
const WA_BROCHURE_APPROX_LINE = t("waBrochureOceanPark2014ApproximateLine");
const WA_AGENCY_LINE = t("waDnrAgencyLine");
// Lawyer item 4 (2026-12-10): tier-1 point with a conflicting, unknown or missing source.
const UNCONFIRMED_LINE = "Assembly area. Source not confirmed. Check with local officials.";
const OCEAN_PARK_ATTRIBUTION = "Washington DNR, Tsunami Evacuation, Ocean Park and Vicinity (2014)";

/** `unlisted` files are added to the pack but not to the manifest (unverified, e.g. attribution.json). */
function buildPack(
  sources: PackManifest["sources"], safePoints: SafePoint[], unlisted: Record<string, unknown> = {},
  listed: Record<string, unknown> = {},
) {
  const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
  const files: Record<string, Uint8Array> = {
    "zones.json": encode({ zones: [] }),
    "safe-points.json": encode({ safePoints }),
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
  for (const [p, value] of Object.entries(listed)) files[p] = encode(value);
  const manifest: PackManifest = {
    schemaVersion: 2,
    packId: "wa-444444444444",
    region: "Ocean Park, Washington",
    builtAt: "2026-12-09T00:00:00Z",
    bounds: [-124.1, 46.28, -123.99, 46.56],
    sources,
    files: Object.entries(files).map(([p, bytes]) => ({
      path: p,
      bytes: bytes.byteLength,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      class: "S" as const,
    })),
    signature: { algorithm: "Ed25519", keyId: "unsigned", value: "" },
  };
  files["manifest.json"] = encode(manifest);
  for (const [p, value] of Object.entries(unlisted)) files[p] = encode(value);
  return createCoreAdapter({
    pack: memoryPackSource(files),
    alerts: alertFixtures,
    pmtilesUrl: "packs/wa-444444444444/basemap.pmtiles",
    store: memoryStore(),
    allowUnsigned: true,
  });
}

function renderCard(point: EvacPoint): HTMLElement {
  const host = document.createElement("div");
  host.innerHTML = pointCardHtml(point, "0.3 mi east", { canGo: true });
  return host.querySelector<HTMLElement>("[data-map-point-card]")!;
}

function occurrences(text: string, fragment: string): number {
  return text.split(fragment).length - 1;
}

describe("WWD-34a merge: one source-ID keyed code path for official point lines, tier-2 presentation kept", () => {
  it("WA L26 and Ocean Park brochure points render WA lines and no DOGAMI text (detail, Points list, card, aria); DOGAMI only via its source ID", async () => {
    const adapter = buildPack(
      [
        // A DOGAMI source listed first in the same manifest: point lines must still be chosen per point source ID.
        {
          id: "dogami-o-13-19",
          dataset: "DOGAMI O-13-19",
          version: "1",
          license: "Public Domain",
          attribution: "DOGAMI",
          disclaimerSet: "dogami-or",
        },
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
          attribution: OCEAN_PARK_ATTRIBUTION,
          disclaimerSet: "wadnr-wa",
        },
      ],
      [
        {
          id: "wadnr-l26-1",
          name: "WA L26 Assembly Area 1",
          kind: "assembly-area",
          sourceId: "wadnr-ds22-l26",
          tier: 1,
          coordinates: [-124.04, 46.32],
        },
        {
          id: "wadnr-brochure-oceanpark-2014-douglas-dr",
          name: "Douglas Dr",
          kind: "published-local-assembly-area",
          sourceId: "wadnr-oceanpark-2014",
          tier: 2,
          attribution: OCEAN_PARK_ATTRIBUTION,
          coordinates: [-124.05, 46.49],
        },
        {
          id: "o1319-asm-1",
          name: "Oregon control point",
          kind: "assembly-area",
          sourceId: "dogami-o-13-19",
          coordinates: [-124.04, 46.36],
        },
      ],
    );

    const listed = await adapter.listPoints();
    const l26 = listed.find((p) => p.id === "wadnr-l26-1")!;
    const brochure = listed.find((p) => p.id === "wadnr-brochure-oceanpark-2014-douglas-dr")!;
    const orControl = listed.find((p) => p.id === "o1319-asm-1")!;

    // Points list rows: WA rows carry no DOGAMI text.
    const listHost = document.createElement("div");
    listHost.innerHTML = pointsScreen(listed, { frame: false, mockPill: false });
    for (const id of [l26.id, brochure.id]) {
      const row = listHost.querySelector<HTMLElement>(`[data-point-row="${id}"]`)!;
      expect(row.textContent ?? "").not.toMatch(/dogami/i);
    }

    // L26 (tier 1): WA source + agency line on the row and the card, tier-1 marker, no approximate notice.
    expect(l26.detail).toBe(`Official assembly area. ${WA_L26_SOURCE_LINE} ${WA_AGENCY_LINE}`);
    expect(l26.tier).toBe(1);
    expect(l26.pointKind).toBe("assembly-area");
    expect(l26.sourceLine).toBe(WA_L26_SOURCE_LINE);
    const l26Card = renderCard(l26);
    expect(l26Card.textContent ?? "").not.toMatch(/dogami/i);
    expect(l26Card.getAttribute("aria-label") ?? "").not.toMatch(/dogami/i);
    expect(l26Card.hasAttribute("data-point-tier")).toBe(false);
    expect(l26Card.querySelector("[data-point-approx]")).toBeNull();
    expect(l26Card.querySelector("[data-point-source]")?.textContent).toBe(WA_L26_SOURCE_LINE);
    expect(l26Card.querySelector("[data-point-agency]")?.textContent).toBe(WA_AGENCY_LINE);

    // Brochure (tier 2): the source-ID profile lines win over the pack attribution, the tier-2
    // distinct marker stays, and the approximate-location notice appears exactly once.
    expect(brochure.detail).not.toMatch(/dogami/i);
    expect(brochure.tier).toBe(2);
    expect(brochure.pointKind).toBe("published-local-assembly-area");
    expect(brochure.attribution).toBe(OCEAN_PARK_ATTRIBUTION);
    expect(brochure.approximateLine).toBe(WA_BROCHURE_APPROX_LINE);
    const brochureCard = renderCard(brochure);
    const brochureText = brochureCard.textContent ?? "";
    expect(brochureText).not.toMatch(/dogami/i);
    expect(brochureCard.getAttribute("aria-label") ?? "").not.toMatch(/dogami/i);
    expect(brochureCard.getAttribute("data-point-tier")).toBe("tier-2");
    expect(brochureCard.querySelector("[data-point-detail]")?.textContent).toBe("Official assembly area.");
    expect(brochureCard.querySelector("[data-point-approx]")?.textContent).toBe(WA_BROCHURE_APPROX_LINE);
    expect(occurrences(brochureText, "Approximate location")).toBe(1);
    expect(brochureCard.querySelector("[data-point-source]")?.textContent).toBe(WA_BROCHURE_SOURCE_LINE);
    expect(brochureCard.querySelector("[data-point-agency]")?.textContent).toBe(WA_AGENCY_LINE);

    // Map markers keep HEAD's tier-2 distinct variant.
    const layers = await adapter.getMapLayers();
    const feature = (id: string) => layers.safePoints.features.find((f) => f.properties.id === id)!;
    expect(feature(l26.id).properties.markerVariant).toBe("tier-1");
    expect(feature(brochure.id).properties.markerVariant).toBe("tier-2");

    // Control: the DOGAMI line still renders for a point whose source ID maps to the dogami-or profile.
    expect(orControl.detail).toContain(DOGAMI_LINE);
    const orCard = renderCard(orControl);
    expect(orCard.querySelector("[data-point-source]")?.textContent).toBe(DOGAMI_LINE);
    expect(occurrences(orCard.textContent ?? "", DOGAMI_LINE)).toBe(1);
  });

  it.each([
    {
      id: "wadnr-l26-431",
      sourceId: "wadnr-brochure-oceanpark-2014-douglas-dr",
      kind: "assembly-area",
      tier: 1,
      detail: UNCONFIRMED_LINE,
    },
    {
      id: "wadnr-l26-432",
      sourceId: "wadnr-oceanpark-2014",
      kind: "published-local-assembly-area",
      tier: 2,
      detail: "Official assembly area. Approximate location.",
    },
  ] as const)("LAW-1: $id with conflicting source $sourceId renders neutral copy", async ({ id, sourceId, kind, tier, detail }) => {
    const adapter = buildPack(
      [{
        id: sourceId,
        dataset: "Washington DNR dataset",
        version: "1",
        license: "Public Domain",
        attribution: "Washington DNR",
        disclaimerSet: "wadnr-wa",
      }],
      [{ id, name: "Area A", sourceId, kind, tier, coordinates: [-124.04, 46.35] }],
    );
    const [point] = await adapter.listPoints();
    const listHost = document.createElement("div");
    listHost.innerHTML = pointsScreen([point], { frame: false, mockPill: false });
    const row = listHost.querySelector<HTMLElement>(`[data-point-row="${id}"]`)!;
    const card = renderCard(point);

    for (const copy of [point.detail, row.textContent, card.textContent, card.getAttribute("aria-label")]) {
      expect(copy).not.toMatch(/Ocean Park|Published 2014|Washington Geological Survey/i);
    }
    expect(point.detail).toBe(detail);
    expect(point.sourceLine).toBeUndefined();
    expect(point.agencyLine).toBeUndefined();
    expect(card.querySelector("[data-point-source]")).toBeNull();
  });

  it("unknown sources render no source line, and a tier-2 point with no profile keeps only its tier-2 notice", async () => {
    const adapter = buildPack(
      [
        {
          id: "mystery-agency",
          dataset: "Mystery dataset",
          version: "1",
          license: "Public Domain",
          attribution: "Mystery Agency",
        },
      ],
      [
        {
          id: "mystery-point-1",
          name: "Mystery Assembly Area",
          kind: "assembly-area",
          sourceId: "mystery-agency",
          tier: 1,
          coordinates: [-124.04, 46.35],
        },
        {
          id: "mystery-local-1",
          name: "Mystery Local Area",
          kind: "published-local-assembly-area",
          sourceId: "mystery-agency",
          tier: 2,
          coordinates: [-124.05, 46.36],
        },
      ],
    );
    const listed = await adapter.listPoints();

    const unknown = listed.find((p) => p.id === "mystery-point-1")!;
    expect(unknown.detail).toBe(UNCONFIRMED_LINE);
    expect(unknown.sourceLine).toBeUndefined();
    expect(unknown.approximateLine).toBeUndefined();
    expect(unknown.agencyLine).toBeUndefined();
    const unknownCard = renderCard(unknown);
    expect(unknownCard.querySelector("[data-point-source]")).toBeNull();
    expect(unknownCard.querySelector("[data-point-agency]")).toBeNull();
    expect(unknownCard.querySelector("[data-point-approx]")).toBeNull();
    expect(unknownCard.textContent ?? "").not.toMatch(/dogami/i);

    const localUnknown = listed.find((p) => p.id === "mystery-local-1")!;
    expect(localUnknown.detail).toBe("Official assembly area. Approximate location.");
    expect(localUnknown.sourceLine).toBeUndefined();
    const localCard = renderCard(localUnknown);
    expect(localCard.getAttribute("data-point-tier")).toBe("tier-2");
    expect(localCard.querySelector("[data-point-approx]")?.textContent).toBe("Approximate location.");
    expect(localCard.querySelector("[data-point-source]")).toBeNull();
    expect(localCard.textContent ?? "").not.toMatch(/dogami/i);
  });

  it("LAW-1: a WA area whose manifest declares dogami-or, and a tier-2 point with DOGAMI-ish pack attribution, render no Oregon/DOGAMI text (Points row, card, aria-label)", async () => {
    const OREGON_TEXT = /dogami|oregon|tsunami evacuation maps/i;
    const DOGAMI_ISH_ATTRIBUTION = "From DOGAMI tsunami evacuation maps (Oregon Department of Geology).";
    const adapter = buildPack(
      [
        // (a) Unknown source ID whose manifest entry says dogami-or.
        {
          id: "mystery-wa-source",
          dataset: "Unknown WA dataset",
          version: "1",
          license: "Public Domain",
          attribution: "Mystery WA agency",
          disclaimerSet: "dogami-or",
        },
        // A WA source ID that (wrongly) declares dogami-or: the source ID is authoritative.
        {
          id: "wadnr-ds22",
          dataset: "Washington DNR DS-22",
          version: "1",
          license: "Public Domain",
          attribution: "Washington Geological Survey (Washington DNR)",
          disclaimerSet: "dogami-or",
        },
        // (b) Tier-2 source with no point profile and DOGAMI-ish attribution text.
        {
          id: "mystery-local",
          dataset: "Unknown local brochure",
          version: "1",
          license: "Public Domain",
          attribution: DOGAMI_ISH_ATTRIBUTION,
        },
      ],
      [
        {
          id: "wa-unknown-1",
          name: "WA unknown-source area",
          kind: "assembly-area",
          sourceId: "mystery-wa-source",
          tier: 1,
          coordinates: [-124.04, 46.33],
        },
        {
          id: "o1319-asm-77",
          name: "WA source, conflicting point ID",
          kind: "assembly-area",
          sourceId: "wadnr-ds22",
          tier: 1,
          coordinates: [-124.04, 46.34],
        },
        {
          id: "mystery-local-2",
          name: "Tier-2 local area",
          kind: "published-local-assembly-area",
          sourceId: "mystery-local",
          tier: 2,
          attribution: DOGAMI_ISH_ATTRIBUTION,
          coordinates: [-124.05, 46.36],
        },
      ],
    );
    const listed = await adapter.listPoints();
    const listHost = document.createElement("div");
    listHost.innerHTML = pointsScreen(listed, { frame: false, mockPill: false });

    for (const id of ["wa-unknown-1", "o1319-asm-77"]) {
      const p = listed.find((x) => x.id === id)!;
      expect(p.detail).toBe(UNCONFIRMED_LINE);
      expect(p.sourceLine).toBeUndefined();
      expect(p.agencyLine).toBeUndefined();
      const row = listHost.querySelector<HTMLElement>(`[data-point-row="${id}"]`)!;
      expect(row.textContent ?? "").not.toMatch(OREGON_TEXT);
      const card = renderCard(p);
      expect(card.textContent ?? "").not.toMatch(OREGON_TEXT);
      expect(card.getAttribute("aria-label") ?? "").not.toMatch(OREGON_TEXT);
      expect(card.querySelector("[data-point-source]")).toBeNull();
      // Rows rebuilt without line fields resolve the same way.
      const bare = renderCard({ ...p, detail: "Official assembly area.", sourceLine: undefined, agencyLine: undefined });
      expect(bare.textContent ?? "").not.toMatch(OREGON_TEXT);
      expect(bare.getAttribute("aria-label") ?? "").not.toMatch(OREGON_TEXT);
    }

    // (b) Tier-2, no profile: keeps the approximate notice and distinct marker, never the pack attribution.
    const local = listed.find((x) => x.id === "mystery-local-2")!;
    expect(local.detail).toBe("Official assembly area. Approximate location.");
    expect(local.sourceLine).toBeUndefined();
    expect(local.approximateLine).toBe("Approximate location.");
    const localRow = listHost.querySelector<HTMLElement>('[data-point-row="mystery-local-2"]')!;
    expect(localRow.textContent ?? "").not.toMatch(OREGON_TEXT);
    const localCard = renderCard(local);
    expect(localCard.getAttribute("data-point-tier")).toBe("tier-2");
    expect(localCard.querySelector("[data-point-approx]")?.textContent).toBe("Approximate location.");
    expect(localCard.querySelector("[data-point-source]")).toBeNull();
    expect(localCard.textContent ?? "").not.toMatch(OREGON_TEXT);
    expect(localCard.getAttribute("aria-label") ?? "").not.toMatch(OREGON_TEXT);
    // A card row built without line fields (attribution still on the row) resolves the same way.
    const localBare = renderCard({ ...local, sourceLine: undefined, approximateLine: undefined });
    expect(localBare.querySelector("[data-point-source]")).toBeNull();
    expect(localBare.querySelector("[data-point-approx]")?.textContent).toBe("Approximate location.");
    expect(localBare.textContent ?? "").not.toMatch(OREGON_TEXT);
    expect(localBare.getAttribute("aria-label") ?? "").not.toMatch(OREGON_TEXT);
  });

  it("LAW-1 fix loop 2: conflicting source evidence shows neutral copy only (no Oregon/DOGAMI, no WA) on the Points row, card and aria-label", async () => {
    const OREGON_TEXT = /dogami|oregon|tsunami evacuation maps/i;
    const WA_TEXT = /washington|dnr|ocean park|published 2014/i;
    const adapter = buildPack(
      [
        // (a) dogami-* source ID whose manifest entry declares wadnr-wa with WA zone semantics.
        {
          id: "dogami-o1319",
          dataset: "Mislabelled dataset A",
          version: "1",
          license: "Public Domain",
          attribution: "Agency A",
          disclaimerSet: "wadnr-wa",
          zoneSemantics: "modeled-inundation",
        },
        // (b) wadnr source ID whose manifest entry declares dogami-or.
        {
          id: "wadnr-ds22",
          dataset: "Mislabelled dataset B",
          version: "1",
          license: "Public Domain",
          attribution: "Agency B",
          disclaimerSet: "dogami-or",
        },
        // (c) dogami-* source ID with WA zone semantics only (tier-2 point with a WA brochure ID).
        {
          id: "dogami-local",
          dataset: "Mislabelled dataset C",
          version: "1",
          license: "Public Domain",
          attribution: "Agency C",
          zoneSemantics: "modeled-inundation",
        },
        // Control: every signal agrees on DOGAMI.
        {
          id: "dogami-o-13-19",
          dataset: "DOGAMI O-13-19",
          version: "1",
          license: "Public Domain",
          attribution: "DOGAMI",
          disclaimerSet: "dogami-or",
          zoneSemantics: "evacuation-zone",
        },
      ],
      [
        { id: "wadnr-l26-21", name: "Area A1", kind: "assembly-area", sourceId: "dogami-o1319", tier: 1, coordinates: [-124.04, 46.33] },
        // Only the manifest signals conflict here (the point ID names no agency).
        { id: "op-9", name: "Area A2", kind: "assembly-area", sourceId: "dogami-o1319", tier: 1, coordinates: [-124.04, 46.335] },
        { id: "wadnr-l26-22", name: "Area B1", kind: "assembly-area", sourceId: "wadnr-ds22", tier: 1, coordinates: [-124.04, 46.34] },
        {
          id: "wadnr-brochure-oceanpark-2014-douglas-dr",
          name: "Area C1",
          kind: "published-local-assembly-area",
          sourceId: "dogami-local",
          tier: 2,
          coordinates: [-124.05, 46.36],
        },
        { id: "o1319-asm-5", name: "Area D1", kind: "assembly-area", sourceId: "dogami-o-13-19", tier: 1, coordinates: [-124.04, 46.37] },
      ],
    );
    const listed = await adapter.listPoints();
    const listHost = document.createElement("div");
    listHost.innerHTML = pointsScreen(listed, { frame: false, mockPill: false });
    const neutral = (text: string) => {
      expect(text).not.toMatch(OREGON_TEXT);
      expect(text).not.toMatch(WA_TEXT);
    };

    // Tier 1 conflicts: exactly the Lawyer-cleared unconfirmed-source line everywhere (Lawyer item 4, 2026-12-10).
    for (const id of ["wadnr-l26-21", "op-9", "wadnr-l26-22"]) {
      const p = listed.find((x) => x.id === id)!;
      expect(p.detail).toBe(UNCONFIRMED_LINE);
      expect(p.sourceLine).toBeUndefined();
      expect(p.approximateLine).toBeUndefined();
      expect(p.agencyLine).toBeUndefined();
      neutral(listHost.querySelector<HTMLElement>(`[data-point-row="${id}"]`)!.textContent ?? "");
      for (const card of [renderCard(p), renderCard({ ...p, sourceLine: undefined, approximateLine: undefined, agencyLine: undefined })]) {
        neutral(card.textContent ?? "");
        neutral(card.getAttribute("aria-label") ?? "");
        expect(card.querySelector("[data-point-source]")).toBeNull();
        expect(card.querySelector("[data-point-agency]")).toBeNull();
        expect(card.querySelector("[data-point-approx]")).toBeNull();
      }
    }

    // Tier 2 conflict: only "Approximate location." plus the tier-2 marker.
    const local = listed.find((x) => x.id === "wadnr-brochure-oceanpark-2014-douglas-dr")!;
    expect(local.detail).toBe("Official assembly area. Approximate location.");
    expect(local.sourceLine).toBeUndefined();
    expect(local.approximateLine).toBe("Approximate location.");
    expect(local.agencyLine).toBeUndefined();
    neutral(listHost.querySelector<HTMLElement>(`[data-point-row="${local.id}"]`)!.textContent ?? "");
    for (const card of [renderCard(local), renderCard({ ...local, sourceLine: undefined, approximateLine: undefined })]) {
      neutral(card.textContent ?? "");
      neutral(card.getAttribute("aria-label") ?? "");
      expect(card.getAttribute("data-point-tier")).toBe("tier-2");
      expect(card.querySelector("[data-point-approx]")?.textContent).toBe("Approximate location.");
      expect(card.querySelector("[data-point-source]")).toBeNull();
    }

    // Control: genuine DOGAMI (all signals agree) keeps its line on the row, card and aria-label.
    const control = listed.find((x) => x.id === "o1319-asm-5")!;
    expect(control.detail).toBe(`Official assembly area. ${DOGAMI_LINE}`);
    expect(listHost.querySelector<HTMLElement>('[data-point-row="o1319-asm-5"]')!.textContent ?? "").toContain(DOGAMI_LINE);
    const controlCard = renderCard(control);
    expect(controlCard.querySelector("[data-point-source]")?.textContent).toBe(DOGAMI_LINE);
    expect(controlCard.getAttribute("aria-label") ?? "").toContain(DOGAMI_LINE);
  });

  it("point card rows built without line fields resolve through the same source-ID path (never DOGAMI by default)", () => {
    const base = { kind: "official" as const, detail: "Official assembly area.", location: [-124.04, 46.35] as [number, number] };

    const l26Card = renderCard({ ...base, id: "wadnr-l26-4", name: "L26 row", sourceId: "wadnr-ds22-l26", tier: 1 });
    expect(l26Card.querySelector("[data-point-source]")?.textContent).toBe(WA_L26_SOURCE_LINE);
    expect(l26Card.querySelector("[data-point-agency]")?.textContent).toBe(WA_AGENCY_LINE);
    expect(l26Card.textContent ?? "").not.toMatch(/dogami/i);

    const brochureCard = renderCard({
      ...base,
      id: "wadnr-brochure-oceanpark-2014-u-st-bay-ave",
      name: "U St / Bay Ave",
      sourceId: "wadnr-oceanpark-2014",
      tier: 2,
      pointKind: "published-local-assembly-area",
    });
    expect(brochureCard.getAttribute("data-point-tier")).toBe("tier-2");
    expect(brochureCard.querySelector("[data-point-approx]")?.textContent).toBe(WA_BROCHURE_APPROX_LINE);
    expect(brochureCard.querySelector("[data-point-source]")?.textContent).toBe(WA_BROCHURE_SOURCE_LINE);
    expect(brochureCard.textContent ?? "").not.toMatch(/dogami/i);

    const unknownCard = renderCard({ ...base, id: "unknown-1", name: "Unknown row", sourceId: "unknown-source" });
    expect(unknownCard.querySelector("[data-point-source]")).toBeNull();
    expect(unknownCard.querySelector("[data-point-agency]")).toBeNull();
    expect(unknownCard.textContent ?? "").not.toMatch(/dogami/i);

    const noSourceCard = renderCard({ ...base, id: "no-source", name: "No source row" });
    expect(noSourceCard.querySelector("[data-point-source]")).toBeNull();
    expect(noSourceCard.textContent ?? "").not.toMatch(/dogami/i);
  });

  it("About keeps both active-pack and downloaded-area credits; the DOGAMI quote prefix follows each pack's own profile", () => {
    const dogamiFineprint = "DOGAMI disclaimer text for this test.";
    const waFineprint = "WA DNR disclaimer text for this test.";
    const html = aboutScreen(
      { frame: false, mockPill: false },
      "#/more",
      {
        name: "or-111111111111",
        regionName: "Test Oregon area",
        sizeLabel: "",
        statusText: "",
        detail: "",
        autoDownloadOnAlert: false,
        mapAttribution: "",
        credits: [{ heading: "Tsunami evacuation data", paragraphs: ["DOGAMI"], fineprint: dogamiFineprint }],
        disclaimerSet: "dogami-or",
      },
      undefined,
      [
        {
          areaId: "wa-333333333333",
          areaName: "Test Washington area",
          regionName: "Test Washington area",
          disclaimerSet: "wadnr-wa",
          zoneSemantics: "modeled-inundation",
          credits: [{ heading: "Tsunami hazard data", paragraphs: ["Washington DNR"], fineprint: waFineprint }],
        },
      ],
    );
    const host = document.createElement("div");
    host.innerHTML = html;
    // Active (bundled, not downloaded) pack: quoted as DOGAMI's own words via the dogami-or profile.
    expect(host.querySelector("[data-dogami-disclaimer]")?.textContent).toBe(`DOGAMI: "${dogamiFineprint}"`);
    // Downloaded WA area: its own block, unprefixed, and no DOGAMI text inside it.
    const waBlock = host.querySelector<HTMLElement>('[data-area-credits="wa-333333333333"]')!;
    expect(waBlock.getAttribute("data-disclaimer-set")).toBe("wadnr-wa");
    expect(waBlock.querySelector("[data-area-disclaimer]")?.textContent).toBe(waFineprint);
    expect(waBlock.textContent ?? "").not.toMatch(/dogami/i);
  });
  it("Lawyer item 4: tier-1 points with a conflicting, unknown or missing source show the unconfirmed-source line and never \"Official\"; tier-2 and DOGAMI are unchanged", async () => {
    const adapter = buildPack(
      [
        // Conflicting: dogami-* source ID whose manifest entry declares wadnr-wa.
        {
          id: "dogami-conflict",
          dataset: "Conflicting dataset",
          version: "1",
          license: "Public Domain",
          attribution: "Agency X",
          disclaimerSet: "wadnr-wa",
          zoneSemantics: "modeled-inundation",
        },
        // Unknown: a source ID with no point-source profile.
        {
          id: "unknown-agency",
          dataset: "Unknown dataset",
          version: "1",
          license: "Public Domain",
          attribution: "Unknown Agency",
        },
        {
          id: "wadnr-unprofiled",
          dataset: "Unprofiled dataset",
          version: "1",
          license: "Public Domain",
          attribution: "Unprofiled Agency",
        },
        // Control: every signal agrees on DOGAMI.
        {
          id: "dogami-o-13-19",
          dataset: "DOGAMI O-13-19",
          version: "1",
          license: "Public Domain",
          attribution: "DOGAMI",
          disclaimerSet: "dogami-or",
          zoneSemantics: "evacuation-zone",
        },
      ],
      [
        { id: "law4-conflict", name: "Conflict area", kind: "assembly-area", sourceId: "dogami-conflict", tier: 1, coordinates: [-124.04, 46.33] },
        { id: "law4-unknown", name: "Unknown area", kind: "assembly-area", sourceId: "unknown-agency", tier: 1, coordinates: [-124.04, 46.335] },
        // Missing source profile: a WA-style source ID that no point-source profile covers.
        { id: "law4-missing", name: "No-profile area", kind: "assembly-area", sourceId: "wadnr-unprofiled", tier: 1, coordinates: [-124.04, 46.34] },
        // Tier 2 with an unknown source: unchanged.
        { id: "law4-local", name: "Local area", kind: "published-local-assembly-area", sourceId: "unknown-agency", tier: 2, coordinates: [-124.05, 46.36] },
        // Oregon DOGAMI control: unchanged.
        { id: "o1319-asm-9", name: "Oregon area", kind: "assembly-area", sourceId: "dogami-o-13-19", tier: 1, coordinates: [-124.04, 46.37] },
      ],
    );
    const listed = await adapter.listPoints();
    const listHost = document.createElement("div");
    listHost.innerHTML = pointsScreen(listed, { frame: false, mockPill: false });

    // The word "Official" must not appear (the line's own "officials" is allowed).
    const NOT_OFFICIAL = /\bofficial\b/i;
    for (const id of ["law4-conflict", "law4-unknown", "law4-missing"]) {
      const p = listed.find((x) => x.id === id)!;
      expect(p.detail).toBe(UNCONFIRMED_LINE);
      expect(p.detail).not.toMatch(NOT_OFFICIAL);
      expect(p.sourceLine).toBeUndefined();
      expect(p.approximateLine).toBeUndefined();
      expect(p.agencyLine).toBeUndefined();
      const row = listHost.querySelector<HTMLElement>(`[data-point-row="${id}"]`)!;
      expect(row.querySelector(".point-row-detail")?.textContent).toBe(UNCONFIRMED_LINE);
      expect(row.textContent ?? "").not.toMatch(NOT_OFFICIAL);
      const card = renderCard(p);
      expect(card.querySelector("[data-point-detail]")?.textContent).toBe(UNCONFIRMED_LINE);
      expect(card.textContent ?? "").not.toMatch(NOT_OFFICIAL);
      expect(card.getAttribute("aria-label") ?? "").toContain(UNCONFIRMED_LINE);
      expect(card.getAttribute("aria-label") ?? "").not.toMatch(NOT_OFFICIAL);
      expect(card.textContent ?? "").not.toMatch(/dogami|washington|dnr|ocean park/i);
    }

    // Tier 2 with no profile: unchanged ("Approximate location." plus its tier-2 marker).
    const local = listed.find((x) => x.id === "law4-local")!;
    expect(local.detail).toBe("Official assembly area. Approximate location.");
    expect(local.approximateLine).toBe("Approximate location.");
    expect(local.detail).not.toContain("Source not confirmed");
    const localCard = renderCard(local);
    expect(localCard.getAttribute("data-point-tier")).toBe("tier-2");
    expect(localCard.querySelector("[data-point-approx]")?.textContent).toBe("Approximate location.");

    // Oregon DOGAMI control: keeps its DOGAMI source line, and never the unconfirmed-source line.
    const oregon = listed.find((x) => x.id === "o1319-asm-9")!;
    expect(oregon.detail).toBe(`Official assembly area. ${DOGAMI_LINE}`);
    expect(oregon.sourceLine).toBe(DOGAMI_LINE);
    expect(oregon.detail).not.toContain("Source not confirmed");
    const oregonCard = renderCard(oregon);
    expect(oregonCard.querySelector("[data-point-source]")?.textContent).toBe(DOGAMI_LINE);
    expect(oregonCard.textContent ?? "").not.toContain("Source not confirmed");

    // Oregon pack's verbatim DOGAMI agency line (About) is unchanged: still quoted as DOGAMI's own words.
    const fineprint = "DOGAMI disclaimer text for the Lawyer item 4 test.";
    const about = document.createElement("div");
    about.innerHTML = aboutScreen({ frame: false, mockPill: false }, "#/more", {
      name: "or-111111111111",
      regionName: "Test Oregon area",
      sizeLabel: "",
      statusText: "",
      detail: "",
      autoDownloadOnAlert: false,
      mapAttribution: "",
      credits: [{ heading: "Tsunami evacuation data", paragraphs: ["DOGAMI"], fineprint }],
      disclaimerSet: "dogami-or",
    });
    expect(about.querySelector("[data-dogami-disclaimer]")?.textContent).toBe(`DOGAMI: "${fineprint}"`);

    // A point whose source ID has no manifest entry at all never reaches the UI: the pack reader fails closed.
    const missing = buildPack(
      [{ id: "unknown-agency", dataset: "Unknown dataset", version: "1", license: "Public Domain", attribution: "Unknown Agency" }],
      [{ id: "law4-orphan", name: "Orphan area", kind: "assembly-area", sourceId: "not-in-manifest", tier: 1, coordinates: [-124.04, 46.34] }],
    );
    await expect(missing.listPoints()).rejects.toThrow("Unknown safe point source");
  });
  it("LAW4-1 / LAW4B-1: a pack sample-pack note (unverified attribution) neither brings back \"Official\" nor adds a suffix for an unprofiled tier-1 point", async () => {
    const NOT_OFFICIAL = /\bofficial\b/i;
    const EXPECTED = UNCONFIRMED_LINE;
    const adapter = buildPack(
      [
        {
          id: "unknown-agency",
          dataset: "Unknown dataset",
          version: "1",
          license: "Public Domain",
          attribution: "Unknown Agency",
        },
        {
          id: "dogami-o-13-19",
          dataset: "DOGAMI O-13-19",
          version: "1",
          license: "Public Domain",
          attribution: "DOGAMI",
          disclaimerSet: "dogami-or",
          zoneSemantics: "evacuation-zone",
        },
      ],
      [
        { id: "law4b-unknown", name: "Unknown area", kind: "assembly-area", sourceId: "unknown-agency", tier: 1, coordinates: [-124.04, 46.335] },
        { id: "law4b-local", name: "Local area", kind: "published-local-assembly-area", sourceId: "unknown-agency", tier: 2, coordinates: [-124.05, 46.36] },
        // Conflicting metadata: explicit tier 1 with the published-local kind (which adds the approximate line).
        { id: "law4c-t1-local", name: "Tier-1 local area", kind: "published-local-assembly-area", sourceId: "unknown-agency", tier: 1, coordinates: [-124.05, 46.365] },
        { id: "o1319-asm-11", name: "Oregon area", kind: "assembly-area", sourceId: "dogami-o-13-19", tier: 1, coordinates: [-124.04, 46.37] },
      ],
      // Not listed in the manifest, so unverified; it still sets the pack's syntheticNote.
      { "attribution.json": { syntheticNote: "Synthetic sample pack (test)." } },
    );
    const listed = await adapter.listPoints();
    const listHost = document.createElement("div");
    listHost.innerHTML = pointsScreen(listed, { frame: false, mockPill: false });

    const p = listed.find((x) => x.id === "law4b-unknown")!;
    expect(p.detail).toBe(EXPECTED);
    const row = listHost.querySelector<HTMLElement>('[data-point-row="law4b-unknown"]')!;
    expect(row.querySelector(".point-row-detail")?.textContent).toBe(EXPECTED);
    expect(row.textContent ?? "").not.toMatch(NOT_OFFICIAL);
    const card = renderCard(p);
    expect(card.querySelector("[data-point-detail]")?.textContent).toBe(EXPECTED);
    expect(card.getAttribute("aria-label")).toBe(`Unknown area. ${EXPECTED}`);
    expect(card.textContent ?? "").not.toMatch(NOT_OFFICIAL);

    // LAW4-1: explicit tier 1 + published-local kind + no profile: cleared sentence, then the kind's approximate line.
    const t1Local = listed.find((x) => x.id === "law4c-t1-local")!;
    expect(t1Local.detail).toBe(`${UNCONFIRMED_LINE} Approximate location.`);
    expect(t1Local.approximateLine).toBe("Approximate location.");
    const t1Row = listHost.querySelector<HTMLElement>('[data-point-row="law4c-t1-local"]')!;
    expect(t1Row.querySelector(".point-row-detail")?.textContent).toBe(`${UNCONFIRMED_LINE} Approximate location.`);
    expect(t1Row.textContent ?? "").not.toMatch(NOT_OFFICIAL);
    const t1Card = renderCard(t1Local);
    expect(t1Card.querySelector("[data-point-detail]")?.textContent).toBe(UNCONFIRMED_LINE);
    expect(t1Card.querySelector("[data-point-approx]")?.textContent).toBe("Approximate location.");
    expect(t1Card.getAttribute("aria-label")).toBe(`Tier-1 local area. ${UNCONFIRMED_LINE} Approximate location.`);
    expect(t1Card.textContent ?? "").not.toMatch(NOT_OFFICIAL);

    // The unverified note does not add a suffix to the tier-2 fallback either.
    const local = listed.find((x) => x.id === "law4b-local")!;
    expect(listHost.querySelector('[data-point-row="law4b-local"] .point-row-detail')?.textContent)
      .toBe("Official assembly area. Approximate location.");
    const localCard = renderCard(local);
    expect(localCard.getAttribute("data-point-tier")).toBe("tier-2");
    expect(localCard.getAttribute("aria-label")).toBe("Local area. Official assembly area. Approximate location.");
    const oregon = listed.find((x) => x.id === "o1319-asm-11")!;
    expect(oregon.detail).toBe(`Official assembly area. ${DOGAMI_LINE}`);
  });

  it("tier-2 detail keeps the sample suffix for verified attribution.json", async () => {
    const adapter = buildPack(
      [{ id: "unknown-agency", dataset: "Unknown dataset", version: "1", license: "Public Domain", attribution: "Unknown Agency" }],
      [{ id: "local", name: "Local area", kind: "published-local-assembly-area", sourceId: "unknown-agency",
        tier: 2, coordinates: [-124.05, 46.36] }],
      {},
      { "attribution.json": { syntheticNote: "Synthetic sample pack (test)." } },
    );
    const [point] = await adapter.listPoints();
    expect(point?.detail).toBe("Official assembly area. Approximate location. from the synthetic sample pack.");
  });
});
