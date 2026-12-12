import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { PackManifest } from "@evacup/core";
import { createCoreAdapter } from "../src/adapter/coreAdapter";
import { loadDownloadedAreasCredits, loadPackAttribution, resolvePackCredits } from "../src/adapter/packCredits";
import { memoryPackSource } from "../src/adapter/packSource";
import { memoryStore } from "../src/adapter/storage";
import type { AreaDownloads } from "../src/offline/areaDownloads";
import { aboutScreen } from "../src/screens/credits";

/**
 * WWD-34a fix loop 2.
 * CRED-2: the active-pack About path uses the pack's effective zone semantics, so a WA pack
 * identified only by modeled-inundation never quotes an unprofiled note as DOGAMI's words.
 * CRED-3: attribution.json notes get agency headings / quote rules only when the file's bytes
 * match the manifest's listed SHA-256; otherwise they are plain, and profiled sources use the
 * manifest's own credits.
 */

const here = path.dirname(fileURLToPath(import.meta.url));
const alertsDir = path.resolve(here, "../public/packs/alerts");
const alertFixtures = {
  warningXml: readFileSync(path.join(alertsDir, "warning.xml"), "utf8"),
  advisoryXml: readFileSync(path.join(alertsDir, "advisory.xml"), "utf8"),
  exerciseXml: readFileSync(path.join(alertsDir, "exercise.xml"), "utf8"),
  flashFloodXml: readFileSync(path.join(alertsDir, "flash-flood-warning.xml"), "utf8"),
};
const FRAME = { frame: false, mockPill: false };
const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

const LEGACY_DOGAMI_NOTE = "Zone lines follow the DOGAMI method and are not for site-specific use.";
const MANIFEST_DOGAMI_NOTE = "DOGAMI data is for informational purposes and may not be suitable for site-specific use.";
const FILE_DOGAMI_NOTE = "Stale file text: DOGAMI says this map is final.";
const FILE_OTHER_NOTE = "Unlisted note that names DOGAMI.";

type AttributionMode = "none" | "verified" | "hash-mismatch" | "unlisted";
type ManifestOverrides = Pick<Partial<PackManifest>, "schemaVersion" | "attribution">;

function packFiles(
  sources: PackManifest["sources"], attribution: unknown, mode: AttributionMode, signed = false,
  manifestOverrides: ManifestOverrides = {},
) {
  const files: Record<string, Uint8Array> = {
    "zones.json": encode({ zones: [] }),
    "safe-points.json": encode(manifestOverrides.schemaVersion === 1 ? [] : { safePoints: [] }),
    "graph.json": encode({
      nodes: [
        { id: "n1", coordinates: [-123.95, 46.0], elevationM: 5 },
        { id: "n2", coordinates: [-123.94, 46.0], elevationM: 20 },
      ],
      edges: [
        { id: "e1", from: "n1", to: "n2", lengthM: 800, modes: ["walk", "drive"], flags: [] },
        { id: "e2", from: "n2", to: "n1", lengthM: 800, modes: ["walk", "drive"], flags: [] },
      ],
    }),
  };
  const listed = { ...files };
  if (mode !== "none") {
    files["attribution.json"] = encode(attribution);
    if (mode !== "unlisted") listed["attribution.json"] = files["attribution.json"];
  }
  const manifest: PackManifest = {
    schemaVersion: 2,
    packId: "cred-888888888888",
    region: "Credits test area",
    builtAt: "2026-12-10T00:00:00Z",
    bounds: [-124.0, 45.9, -123.9, 46.1],
    sources,
    files: Object.entries(listed).map(([p, bytes]) => ({
      path: p,
      bytes: bytes.byteLength,
      sha256: p === "attribution.json" && mode === "hash-mismatch" ? "0".repeat(64) : sha256(bytes),
      class: "S" as const,
    })),
    signature: signed
      ? { algorithm: "Ed25519", keyId: "fixture", value: "c2lnbmVk" }
      : { algorithm: "Ed25519", keyId: "unsigned", value: "" },
    ...manifestOverrides,
  };
  files["manifest.json"] = encode(manifest);
  return { files, manifest };
}

async function activeAbout(
  sources: PackManifest["sources"], attribution: unknown, mode: AttributionMode, manifestOverrides?: ManifestOverrides,
): Promise<HTMLElement> {
  const { files } = packFiles(sources, attribution, mode, false, manifestOverrides);
  const adapter = createCoreAdapter({
    pack: memoryPackSource(files),
    alerts: alertFixtures,
    pmtilesUrl: "packs/cred-888888888888/basemap.pmtiles",
    store: memoryStore(),
    allowUnsigned: true,
  });
  const host = document.createElement("div");
  host.innerHTML = aboutScreen(FRAME, "#/more", await adapter.getMapPack());
  return host;
}

async function downloadedAbout(
  sources: PackManifest["sources"], attribution: unknown, mode: AttributionMode,
  manifestOverrides?: ManifestOverrides,
): Promise<HTMLElement> {
  const { files } = packFiles(sources, attribution, mode, true, manifestOverrides);
  const downloads = {
    list: async () => [{ areaId: "cred-888888888888", name: "Credits test area" }],
    packSource: () => memoryPackSource(files),
  } as unknown as Pick<AreaDownloads, "list" | "packSource">;
  const entries = await loadDownloadedAreasCredits(downloads, async () => true);
  expect(entries).toHaveLength(1);
  const host = document.createElement("div");
  host.innerHTML = aboutScreen(FRAME, "#/more", undefined, undefined, entries);
  return host;
}

const quoted = (host: HTMLElement) => [...host.querySelectorAll("[data-dogami-disclaimer]")].map((e) => e.textContent);
const plain = (host: HTMLElement) => [...host.querySelectorAll("[data-area-disclaimer]")].map((e) => e.textContent);
const headings = (host: HTMLElement) => [...host.querySelectorAll(".credits-section .credits-h")].map((e) => e.textContent);

describe("CRED-2: active About uses the pack's effective zone semantics for the legacy DOGAMI quote", () => {
  const legacySource = (zoneSemantics: "modeled-inundation" | "evacuation-zone") => [{
    id: "tsunami-zones",
    dataset: "Tsunami zones",
    version: "1",
    license: "Public Domain",
    attribution: "Zone data provider",
    disclaimer: LEGACY_DOGAMI_NOTE,
    zoneSemantics,
  }];

  it("a WA pack identified only by modeled-inundation never quotes an unprofiled note (active and downloaded paths)", async () => {
    const active = await activeAbout(legacySource("modeled-inundation"), undefined, "none");
    expect(quoted(active)).toEqual([]);
    expect(plain(active)).toEqual([LEGACY_DOGAMI_NOTE]);

    const downloaded = await downloadedAbout(legacySource("modeled-inundation"), undefined, "none");
    expect(quoted(downloaded)).toEqual([]);
    expect(plain(downloaded)).toEqual([LEGACY_DOGAMI_NOTE]);
  });

  it("control: the same legacy note in an evacuation-zone pack keeps the DOGAMI quote on both paths", async () => {
    const active = await activeAbout(legacySource("evacuation-zone"), undefined, "none");
    expect(quoted(active)).toEqual([`DOGAMI: "${LEGACY_DOGAMI_NOTE}"`]);
    const downloaded = await downloadedAbout(legacySource("evacuation-zone"), undefined, "none");
    expect(quoted(downloaded)).toEqual([`DOGAMI: "${LEGACY_DOGAMI_NOTE}"`]);
  });
});

describe("CRED-3: attribution.json enrichment only for bytes verified against the manifest", () => {
  const sources: PackManifest["sources"] = [{
    id: "zones-src",
    dataset: "DOGAMI zones",
    version: "1",
    license: "Public Domain",
    attribution: "Manifest credit: DOGAMI.",
    disclaimer: MANIFEST_DOGAMI_NOTE,
    disclaimerSet: "dogami-or",
  }];
  const attribution = {
    sources: [
      { id: "zones-src", attribution: "File credit for zones.", note: FILE_DOGAMI_NOTE },
      { id: "other-src", heading: "Tsunami evacuation data", attribution: "Other file credit.", note: FILE_OTHER_NOTE },
    ],
  };

  it("loadPackAttribution reports verified only for a listed file whose size and SHA-256 match", async () => {
    for (const [mode, verified] of [["verified", true], ["hash-mismatch", false], ["unlisted", false]] as const) {
      const { files, manifest } = packFiles(sources, attribution, mode);
      const load = await loadPackAttribution(memoryPackSource(files), manifest);
      expect(load.verified).toBe(verified);
      expect(load.data).toEqual(attribution);
    }
    const { files, manifest } = packFiles(sources, undefined, "none");
    expect(await loadPackAttribution(memoryPackSource(files), manifest)).toEqual({ verified: false });
  });

  it("a verified attribution.json gets agency headings and the quote rule from the manifest source with the same ID", async () => {
    for (const host of [
      await activeAbout(sources, attribution, "verified"),
      await downloadedAbout(sources, attribution, "verified"),
    ]) {
      expect(host.textContent).toContain("File credit for zones.");
      expect(headings(host)).toContain("Tsunami evacuation data");
      expect(quoted(host)).toContain(`DOGAMI: "${FILE_DOGAMI_NOTE}"`);
    }
  });

  it("a hash-mismatched or unlisted attribution.json gets no enrichment: profiled sources use manifest credits, other notes are plain", async () => {
    for (const host of [
      await activeAbout(sources, attribution, "hash-mismatch"),
      await activeAbout(sources, attribution, "unlisted"),
      await downloadedAbout(sources, attribution, "hash-mismatch"),
      await downloadedAbout(sources, attribution, "unlisted"),
    ]) {
      const text = host.textContent ?? "";
      // The profiled source comes from the manifest, never from the unverified file.
      expect(text).toContain("Manifest credit: DOGAMI.");
      expect(text).not.toContain("File credit for zones.");
      expect(text).not.toContain(FILE_DOGAMI_NOTE);
      expect(quoted(host)).toEqual([`DOGAMI: "${MANIFEST_DOGAMI_NOTE}"`]);
      // The unverified file's other section: plain text, no agency heading, never quoted.
      expect(text).toContain("Other file credit.");
      expect(plain(host)).toEqual([FILE_OTHER_NOTE]);
      expect(headings(host).filter((h) => h === "Tsunami evacuation data")).toHaveLength(1);
      const otherSection = [...host.querySelectorAll<HTMLElement>(".credits-section")]
        .find((s) => (s.textContent ?? "").includes("Other file credit."))!;
      expect(otherSection.querySelector(".credits-h")).toBeNull();
    }
  });

  it("CRED-3: ignores an agency-like unverified heading and derives known non-agency headings", async () => {
    const host = await downloadedAbout(sources, {
      sources: [
        { id: "other-src", heading: "Oregon DOGAMI official data", note: FILE_OTHER_NOTE },
        { id: "osm-local", heading: "Washington DNR official data", attribution: "Local map credit." },
      ],
    }, "unlisted");
    expect(headings(host.querySelector<HTMLElement>("[data-area-credits]")!))
      .toEqual(["Map and routing data", "Tsunami evacuation data"]);
    expect(plain(host)).toEqual([FILE_OTHER_NOTE]);
  });

  it.each(["none", "unlisted"] as const)("CRED-4: fills missing profiled IDs from manifest sources with %s attribution.json", async (mode) => {
    const host = await downloadedAbout(sources, attribution, mode, {
      attribution: [{ id: "osm-local", license: "ODbL-1.0", attribution: "Manifest map credit.", files: [] }],
    });
    expect(host.textContent).toContain("Manifest credit: DOGAMI.");
    expect(host.textContent).not.toContain("File credit for zones.");
    expect(quoted(host)).toEqual([`DOGAMI: "${MANIFEST_DOGAMI_NOTE}"`]);
  });

  it.each(["none", "unlisted"] as const)("CRED-5: schema v1 omits unsigned manifest credit fields with %s attribution.json", async (mode) => {
    const host = await downloadedAbout(sources, attribution, mode, {
      schemaVersion: 1,
      attribution: [{ id: "zones-src", license: "Public Domain", attribution: "Unsigned manifest credit.",
        disclaimer: "DOGAMI unsigned manifest note.", files: [] }],
    });
    expect(host.textContent).not.toContain("Unsigned manifest credit.");
    expect(host.textContent).not.toContain("DOGAMI unsigned manifest note.");
    expect(host.textContent).not.toContain(MANIFEST_DOGAMI_NOTE);
    expect(quoted(host)).toEqual([]);
    expect(headings(host)).not.toContain("Tsunami evacuation data");
  });

  it("CRED-5: schema v1 keeps signed source attribution as plain text and drops the source disclaimer", async () => {
    const host = await downloadedAbout(sources, undefined, "none", { schemaVersion: 1 });
    expect(host.textContent).toContain("Manifest credit: DOGAMI.");
    expect(host.textContent).not.toContain(MANIFEST_DOGAMI_NOTE);
    expect(quoted(host)).toEqual([]);
    expect(headings(host)).not.toContain("Tsunami evacuation data");
  });

  it("CRED-5: schema v1 cannot enrich a verified sidecar from an unsigned manifest disclaimerSet", async () => {
    const host = await downloadedAbout(sources, {
      sources: [{ id: "zones-src", attribution: "File credit for zones." }],
    }, "verified", { schemaVersion: 1 });
    expect(host.textContent).toContain("File credit for zones.");
    expect(headings(host)).not.toContain("Tsunami evacuation data");
  });

  it.each([
    { disclaimerSet: "wadnr-wa" },
    { zoneSemantics: "modeled-inundation" },
  ] as const)("CRED5-VETO: unsigned schema-v1 %j suppresses the legacy quote for a verified note", async (veto) => {
    const legacySources: PackManifest["sources"] = [{ ...sources[0], disclaimerSet: undefined, ...veto }];
    const sidecar = { sources: [{ id: "zones-src", note: FILE_DOGAMI_NOTE }] };
    const active = await activeAbout(legacySources, sidecar, "verified", { schemaVersion: 1 });
    const downloaded = await downloadedAbout(legacySources, sidecar, "verified", { schemaVersion: 1 });
    expect([quoted(active), quoted(downloaded)]).toEqual([[], []]);
    expect([plain(active), plain(downloaded)]).toEqual([[FILE_DOGAMI_NOTE], [FILE_DOGAMI_NOTE]]);
    expect([...headings(active), ...headings(downloaded)]).not.toContain("Tsunami hazard data");
    expect(downloaded.querySelector("[data-disclaimer-set]")).toBeNull();
  });

  it("CRED5-VETO: unsigned schema-v1 Oregon fields cannot enable a quote, heading, profile, or enrichment", async () => {
    const legacySources: PackManifest["sources"] = [
      { ...sources[0], zoneSemantics: "evacuation-zone", licenseUrl: "https://example.invalid/license" },
      { ...sources[0], id: "other-zones", disclaimerSet: undefined, zoneSemantics: "modeled-inundation" },
    ];
    const sidecar = { sources: [{ id: "zones-src", attribution: "File credit for zones.", note: FILE_DOGAMI_NOTE }] };
    const overrides = { schemaVersion: 1 } as const;
    const { files, manifest } = packFiles(legacySources, sidecar, "verified", true, overrides);
    const attribution = await loadPackAttribution(memoryPackSource(files), manifest);
    expect(resolvePackCredits(manifest, attribution).sections).toEqual([
      { paragraphs: ["File credit for zones."], fineprint: FILE_DOGAMI_NOTE, urls: [] },
    ]);
    const active = await activeAbout(legacySources, sidecar, "verified", overrides);
    const downloaded = await downloadedAbout(legacySources, sidecar, "verified", overrides);
    expect([quoted(active), quoted(downloaded)]).toEqual([[], []]);
    expect([plain(active), plain(downloaded)]).toEqual([[FILE_DOGAMI_NOTE], [FILE_DOGAMI_NOTE]]);
  });

  it.each(["hash-mismatch", "unlisted"] as const)(
    "CRED5-V1-UNLISTED: keeps uncovered signed source attribution with a %s sidecar", async (mode) => {
      const legacySources: PackManifest["sources"] = [
        ...sources,
        { ...sources[0], id: "dogami-unlisted", attribution: "Additional signed source credit." },
      ];
      for (const render of [activeAbout, downloadedAbout]) {
        const host = await render(legacySources, attribution, mode, { schemaVersion: 1 });
        const paragraphs = [...host.querySelectorAll(".credits-section .body-text")].map((p) => p.textContent);
        expect(paragraphs).toContain("File credit for zones.");
        expect(paragraphs).not.toContain("Manifest credit: DOGAMI.");
        expect(paragraphs).toContain("Additional signed source credit.");
        expect(quoted(host)).toEqual([]);
        expect(plain(host)).toEqual([FILE_DOGAMI_NOTE, FILE_OTHER_NOTE]);
        expect(headings(host)).not.toContain("Tsunami evacuation data");
      }
    },
  );
});
