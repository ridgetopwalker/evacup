import type { PackManifest, PackSource } from "@evacup/core";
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
}

export interface ResolvedPackCredits {
  regionName: string;
  mapAttribution: string;
  sections: PackCreditSection[];
  nonAffiliation?: string;
  contact?: string;
  syntheticNote?: string;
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

function headingFor(id: string | undefined): string | undefined {
  if (!id) return undefined;
  if (id.startsWith("osm") || id.startsWith("protomaps")) return "Map and routing data";
  if (id === "elevation" || id === "usgs" || id === "noaa" || id.startsWith("dem-") || id.startsWith("topo-")) return "Elevation";
  if (id === "esa-worldcover" || id === "landcover") return "Land cover";
  if (id === "dogami" || id.startsWith("dogami-")) return "Tsunami evacuation data";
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
  const heading = raw.heading ?? headingFor(raw.id);
  if (heading) section.heading = heading;
  if (raw.note) section.fineprint = raw.note;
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
  const fromAttr = (manifest.attribution ?? []).map((s) => ({
    id: s.id,
    attribution: s.attribution,
    license: s.license,
    licenseUrl: s.licenseUrl,
    offer: s.offer,
    note: s.disclaimer,
    files: [...(s.files ?? [])],
  }));
  if (fromAttr.length) return fromAttr;
  return (manifest.sources ?? []).map((s) => ({
    id: s.id,
    attribution: s.attribution,
    license: s.license,
    licenseUrl: s.licenseUrl,
    offer: s.offer,
    note: s.disclaimer,
  }));
}

function mapMarkFrom(file: PackAttributionFile, sources: PackAttributionSourceJson[]): string {
  if (file.mapAttribution) return file.mapAttribution;
  const blob = sources.map((s) => s.attribution ?? "").join(" ");
  if (/openstreetmap/i.test(blob)) return "© OpenStreetMap";
  return "";
}

/** Read optional attribution.json from the pack; fall back to manifest.attribution / sources. */
export async function loadPackAttribution(pack: PackSource): Promise<unknown | undefined> {
  try {
    const bytes = await pack.getBytes("attribution.json");
    return JSON.parse(new TextDecoder().decode(bytes)) as unknown;
  } catch {
    return undefined;
  }
}

export function resolvePackCredits(manifest: PackManifest, attributionFile?: unknown): ResolvedPackCredits {
  const file = parseAttributionFile(attributionFile);
  const sources = file.sources?.length ? file.sources : fallbackFromManifest(manifest);
  const sections = sources.map(sectionFromSource).filter((s): s is PackCreditSection => Boolean(s));
  return {
    regionName: file.displayName ?? manifest.region,
    mapAttribution: mapMarkFrom(file, sources),
    sections,
    nonAffiliation: file.nonAffiliation,
    contact: file.contact,
    syntheticNote: file.syntheticNote,
  };
}

/** Prefer the measured on-disk total; otherwise sum the manifest file list. */
export function packSizeLabel(manifest: PackManifest, packSizeBytes?: number): string {
  if (packSizeBytes != null) return formatPackSize(packSizeBytes);
  const total = (manifest.files ?? []).reduce((sum, f) => sum + (f.bytes || 0), 0);
  return total > 0 ? formatPackSize(total) : "";
}
