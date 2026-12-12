import {
  createPackReader,
  getSourceProfile,
  sourceProfileForCreditSource,
  type DisclaimerSet,
  type PackManifest,
  type PackSignatureVerifier,
  type PackSource,
  type ZoneSemantics,
} from "@evacup/core";
import type { AreaDownloads } from "../offline/areaDownloads";
import { formatPackSize } from "./packSize";
import type { PackCreditSection } from "./types";

/** Optional pack-side attribution.json (Lawyer D1), plus UI display fields. */
export interface PackAttributionFile {
  displayName?: string;
  mapAttribution?: string;
  sources?: PackAttributionSourceJson[];
  nonAffiliation?: string;
  contact?: string;
  syntheticNote?: string;
}

export interface PackAttributionSourceJson {
  id?: string;
  heading?: string;
  files?: string[];
  license?: string;
  licenseUrl?: string;
  copyrightUrl?: string;
  attribution?: string;
  offer?: string;
  note?: string;
  paragraphs?: string[];
  upstream?: string;
  disclaimerSet?: DisclaimerSet;
  /** Render without agency decoration when credit data does not establish an agency profile. */
  unverified?: boolean;
}

export interface ResolvedPackCredits {
  regionName: string;
  mapAttribution: string;
  sections: PackCreditSection[];
  nonAffiliation?: string;
  contact?: string;
  syntheticNote?: string;
  verifiedSample: boolean;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function asStringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((v): v is string => typeof v === "string" && v.trim().length > 0).map((v) => v.trim());
}

function headingFor(id: string | undefined, disclaimerSet?: DisclaimerSet): string | undefined {
  if (!id && !disclaimerSet) return undefined;
  const profile = sourceProfileForCreditSource(id, disclaimerSet);
  if (profile) return profile.profile.creditHeading;
  return nonAgencyHeadingFor(id);
}

/** Headings for non-agency credit sources (map, elevation, land cover, alerts, EvacUp). */
function nonAgencyHeadingFor(id: string | undefined): string | undefined {
  if (!id) return undefined;
  if (id.startsWith("osm") || id.startsWith("protomaps")) return "Map and routing data";
  if (id === "elevation" || id === "usgs" || id === "noaa" || id.startsWith("dem-") || id.startsWith("topo-")) return "Elevation";
  if (id === "esa-worldcover" || id === "landcover") return "Land cover";
  if (id === "alerts" || id === "nws" || id === "ntwc") return "Alerts and weather";
  if (id === "pack-metadata") return "EvacUp";
  return undefined;
}

function sectionFromSource(raw: PackAttributionSourceJson): PackCreditSection | undefined {
  const paragraphs = [
    ...(raw.paragraphs ?? []),
    ...(raw.attribution ? [raw.attribution] : []),
    ...(raw.offer ? [raw.offer] : []),
  ].filter((p, i, all) => p && all.indexOf(p) === i);
  const urls = [raw.copyrightUrl, raw.licenseUrl].filter((u): u is string => Boolean(u));
  if (!paragraphs.length && !urls.length && !raw.note) return undefined;
  const section: PackCreditSection = {
    paragraphs,
    urls,
  };
  if (raw.unverified) {
    const plainHeading = nonAgencyHeadingFor(raw.id);
    if (plainHeading) section.heading = plainHeading;
    if (raw.note) section.fineprint = raw.note;
    section.unverified = true;
    return section;
  }
  const heading = raw.heading ?? headingFor(raw.id, raw.disclaimerSet);
  if (heading) section.heading = heading;
  if (raw.note) section.fineprint = raw.note;
  // Per-section agency profile (from this section's own source ID / metadata), so a
  // mixed-source pack never applies one source's disclaimer rules to another.
  const profile = raw.id || raw.disclaimerSet ? sourceProfileForCreditSource(raw.id, raw.disclaimerSet) : undefined;
  if (profile) section.disclaimerSet = profile.id;
  return section;
}

function parseAttributionFile(raw: unknown): PackAttributionFile {
  const rec = asRecord(raw);
  if (!rec) return {};
  const sources = Array.isArray(rec.sources)
    ? rec.sources.map((s) => asRecord(s)).filter((s): s is Record<string, unknown> => Boolean(s)).map((s) => ({
        id: asString(s.id),
        heading: asString(s.heading),
        files: asStringList(s.files),
        license: asString(s.license),
        licenseUrl: asString(s.licenseUrl),
        copyrightUrl: asString(s.copyrightUrl),
        attribution: asString(s.attribution),
        offer: asString(s.offer),
        note: asString(s.note) ?? asString(s.disclaimer),
        paragraphs: asStringList(s.paragraphs),
        upstream: asString(s.upstream),
      }))
    : [];
  return {
    displayName: asString(rec.displayName),
    mapAttribution: asString(rec.mapAttribution),
    sources,
    nonAffiliation: asString(rec.nonAffiliation),
    contact: asString(rec.contact),
    syntheticNote: asString(rec.syntheticNote),
  };
}

function fallbackFromManifest(manifest: PackManifest): PackAttributionSourceJson[] {
  // Schema v1 signs the source attribution text but omits the expanded credit metadata.
  if (manifest.schemaVersion === 1) {
    return manifest.sources.map((s) => ({ id: s.id, attribution: s.attribution, unverified: true }));
  }
  const byId = new Map(manifest.sources.map((s) => [s.id, s]));
  const fromAttr = (manifest.attribution ?? []).map((s) => ({
    id: s.id,
    attribution: s.attribution,
    license: s.license,
    licenseUrl: s.licenseUrl,
    offer: s.offer,
    note: s.disclaimer,
    files: [...(s.files ?? [])],
    disclaimerSet: byId.get(s.id)?.disclaimerSet,
  }));
  for (const { id } of fromAttr) byId.delete(id);
  const fromSources = [...byId.values()]
    .filter((s) => !fromAttr.length || sourceProfileForCreditSource(s.id, s.disclaimerSet))
    .map((s) => ({
      id: s.id,
      attribution: s.attribution,
      license: s.license,
      licenseUrl: s.licenseUrl,
      offer: s.offer,
      note: s.disclaimer,
      disclaimerSet: s.disclaimerSet,
    }));
  return [...fromAttr, ...fromSources];
}

function mapMarkFrom(file: PackAttributionFile, sources: PackAttributionSourceJson[]): string {
  if (file.mapAttribution) return file.mapAttribution;
  const blob = sources.map((s) => s.attribution ?? "").join(" ");
  if (/openstreetmap/i.test(blob)) return "© OpenStreetMap";
  return "";
}

/** Optional attribution.json contents, and whether its bytes match the manifest's file entry. */
export interface PackAttributionLoad {
  readonly data?: unknown;
  /** True only when the manifest lists attribution.json and the bytes match its size and SHA-256. */
  readonly verified: boolean;
}

/** True when `manifest` lists attribution.json and `bytes` match that entry's size and SHA-256. */
async function attributionBytesVerified(manifest: PackManifest, bytes: Uint8Array): Promise<boolean> {
  const entry = (manifest.files ?? []).find((f) => f.path === "attribution.json");
  if (!entry || typeof entry.sha256 !== "string" || bytes.byteLength !== entry.bytes) return false;
  const digest = await crypto.subtle.digest("SHA-256", Uint8Array.from(bytes));
  const hex = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
  return hex === entry.sha256.toLowerCase();
}

/**
 * Read optional attribution.json from the pack and check its bytes against the
 * manifest's file list. Credits fall back to manifest.attribution / sources without it.
 */
export async function loadPackAttribution(pack: PackSource, manifest: PackManifest): Promise<PackAttributionLoad> {
  let bytes: Uint8Array;
  let data: unknown;
  try {
    bytes = await pack.getBytes("attribution.json");
    data = JSON.parse(new TextDecoder().decode(bytes)) as unknown;
  } catch {
    return { verified: false };
  }
  const verified = await attributionBytesVerified(manifest, bytes).catch(() => false);
  return { data, verified };
}

/**
 * Resolves About credits. Verified attribution.json sections can use their own ID
 * and signed schema-v2 source metadata for agency headings and quotes. Unverified
 * sidecar sections render as plain credits. Schema v2 uses manifest credits for
 * profiled IDs, and schema v1 includes uncovered signed source attribution.
 */
export function resolvePackCredits(manifest: PackManifest, attribution?: PackAttributionLoad): ResolvedPackCredits {
  const file = parseAttributionFile(attribution?.data);
  let sources: PackAttributionSourceJson[];
  if (!file.sources?.length) {
    sources = fallbackFromManifest(manifest);
  } else if (attribution?.verified) {
    // Schema v2 also signs the disclaimerSet used to enrich a verified section.
    const manifestById = new Map((manifest.schemaVersion === 2 ? manifest.sources : []).map((s) => [s.id, s]));
    sources = file.sources.map((s) => {
      const disclaimerSet = s.id ? manifestById.get(s.id)?.disclaimerSet : undefined;
      return disclaimerSet ? { ...s, disclaimerSet } : s;
    });
  } else if (manifest.schemaVersion === 1) {
    const sidecarIds = new Set(file.sources.map(({ id }) => id));
    sources = [
      ...file.sources.map((s) => ({ ...s, unverified: true })),
      ...fallbackFromManifest(manifest).filter(({ id }) => !sidecarIds.has(id)),
    ];
  } else {
    const profiled = fallbackFromManifest(manifest).filter((s) => !s.unverified && sourceProfileForCreditSource(s.id, s.disclaimerSet));
    const profiledById = new Map(profiled.map((s) => [s.id, s]));
    const used = new Set<string | undefined>();
    sources = file.sources.flatMap((s): PackAttributionSourceJson[] => {
      const fromManifest = s.id ? profiledById.get(s.id) : undefined;
      if (!fromManifest) return [{ ...s, disclaimerSet: undefined, unverified: true }];
      if (used.has(s.id)) return [];
      used.add(s.id);
      return [fromManifest];
    });
    sources.push(...profiled.filter((s) => !used.has(s.id)));
  }
  const sections = sources.map(sectionFromSource).filter((s): s is PackCreditSection => Boolean(s));
  return {
    regionName: file.displayName ?? manifest.region,
    mapAttribution: mapMarkFrom(file, sources),
    sections,
    nonAffiliation: file.nonAffiliation,
    contact: file.contact,
    syntheticNote: file.syntheticNote,
    verifiedSample: Boolean(attribution?.verified && file.syntheticNote),
  };
}

/** Prefer the measured on-disk total; otherwise sum the manifest file list. */
export function packSizeLabel(manifest: PackManifest, packSizeBytes?: number): string {
  if (packSizeBytes != null) return formatPackSize(packSizeBytes);
  const total = (manifest.files ?? []).reduce((sum, f) => sum + (f.bytes || 0), 0);
  return total > 0 ? formatPackSize(total) : "";
}

/**
 * Isolated attribution and disclaimer record for one downloaded area.
 * Attributions and disclaimers are NEVER merged across areas; a deleted area's
 * credits disappear only after `downloads.remove()` resolves.
 */
export interface AreaCreditsEntry {
  readonly areaId: string;
  readonly areaName: string;
  readonly regionName: string;
  readonly disclaimerSet?: DisclaimerSet;
  readonly zoneSemantics?: ZoneSemantics;
  readonly legacyQuoteVetoed?: boolean;
  readonly credits: readonly PackCreditSection[];
  readonly nonAffiliation?: string;
  readonly contact?: string;
  readonly syntheticNote?: string;
}

export function detectDisclaimerSet(manifest: PackManifest): DisclaimerSet | undefined {
  if (manifest.schemaVersion !== 2) return undefined;
  for (const s of manifest.sources ?? []) {
    if (s.disclaimerSet) return s.disclaimerSet;
  }
  return undefined;
}

function detectZoneSemantics(manifest: PackManifest): ZoneSemantics | undefined {
  if (manifest.schemaVersion !== 2) return undefined;
  for (const s of manifest.sources ?? []) {
    if (s.zoneSemantics) return s.zoneSemantics;
  }
  return undefined;
}

/** Whether an area's metadata permits quoting an unprofiled DOGAMI note. */
export function areaAllowsLegacyQuote(disclaimerSet?: DisclaimerSet, zoneSemantics?: ZoneSemantics): boolean {
  if (zoneSemantics === "modeled-inundation") return false;
  return getSourceProfile(disclaimerSet)?.prefixAgencyDisclaimer ?? true;
}

/** Unsigned schema-v1 area metadata can only suppress the legacy quote. */
export function legacyQuoteVetoedByManifest(manifest: PackManifest): boolean {
  return manifest.schemaVersion === 1 && manifest.sources.some(({ disclaimerSet, zoneSemantics }) =>
    !areaAllowsLegacyQuote(disclaimerSet, zoneSemantics));
}

/**
 * Load each currently downloaded area's own verified attribution and disclaimers
 * directly from A3 `downloads.packSource(areaId)`. Never merges across areas.
 */
export async function loadDownloadedAreasCredits(
  downloads: Pick<AreaDownloads, "list" | "packSource">,
  verifySignature: PackSignatureVerifier,
  metaByAreaId?: ReadonlyMap<string, { disclaimerSet?: DisclaimerSet; zoneSemantics?: ZoneSemantics }>,
): Promise<AreaCreditsEntry[]> {
  const entries = await downloads.list();
  const result: AreaCreditsEntry[] = [];

  for (const entry of entries) {
    const source = downloads.packSource(entry.areaId);
    if (!source) continue;
    try {
      const reader = createPackReader(source, { verifySignature, allowUnsigned: false });
      const manifest = await reader.readManifest();
      const attribution = await loadPackAttribution(source, manifest);
      const resolved = resolvePackCredits(manifest, attribution);
      const meta = metaByAreaId?.get(entry.areaId);
      result.push({
        areaId: entry.areaId,
        areaName: entry.name,
        regionName: resolved.regionName,
        disclaimerSet: meta?.disclaimerSet ?? detectDisclaimerSet(manifest),
        zoneSemantics: meta?.zoneSemantics ?? detectZoneSemantics(manifest),
        legacyQuoteVetoed: legacyQuoteVetoedByManifest(manifest),
        credits: resolved.sections,
        nonAffiliation: resolved.nonAffiliation,
        contact: resolved.contact,
        syntheticNote: resolved.syntheticNote,
      });
    } catch {
      // Unverified or removed cache entries are never shown as active credits.
    }
  }
  return result;
}
