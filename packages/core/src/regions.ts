/**
 * Region registry: validates operator-supplied or bundled region configs and
 * maps areas-index entries to region configs. Region identity, bounds, NWS
 * areas, alert zone codes, and NTWC text matchers live in JSON data
 * (regions/registry.json) rather than in code.
 *
 * Core keeps NTWC matchers as plain strings (no RegExp compilation here);
 * consumers that match live bulletins compile and validate regexes themselves.
 */
import rawRegistry from "../regions/registry.json" with { type: "json" };
import type { AreaIndexAlerts, AreaIndexEntry } from "./areas-index.js";
import type { BBox } from "./types.js";
import { isBounds, isNonemptyString, isRecord } from "./validation.js";

/** Route-safe pack identifier pattern shared by the registry, pack builder, and Worker. */
export const PACK_ID_PATTERN = /^(?!.*\.\.)(?!.*\.$)[a-z0-9][a-z0-9._-]*$/;

/**
 * One region's alert and pack identity. Shape-compatible with the Worker's
 * AlertRegionConfig and with AreaIndexAlerts so generated area catalogs and
 * alert configs share one schema.
 */
export interface RegionConfig extends Pick<AreaIndexAlerts, "nwsAreas" | "alertZones"> {
  readonly packId: string;
  readonly region: string;
  readonly bounds: BBox;
  readonly ntwcSegments?: AreaIndexAlerts["ntwcSegments"];
  readonly ntwcUrl?: string;
}

function isValidCodes(value: unknown, pattern: RegExp): value is readonly string[] {
  return Array.isArray(value) && value.length > 0
    && value.every((code) => typeof code === "string" && pattern.test(code));
}

function isValidNtwcSegments(value: unknown): value is readonly (readonly string[])[] {
  return Array.isArray(value)
    && value.every((group) => Array.isArray(group) && group.length > 0 && group.every(isNonemptyString));
}

function isValidNtwcUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  try {
    const url = new URL(value);
    return (url.origin === "https://www.tsunami.gov" || url.origin === "https://tsunami.gov")
      && !url.username && !url.password && !url.search && !url.hash
      && /^\/events\/xml\/[a-z0-9]+CAP\.xml$/i.test(url.pathname);
  } catch {
    return false;
  }
}

function isRegionConfig(value: unknown): value is RegionConfig {
  if (!isRecord(value)) return false;
  const { packId, region, bounds, nwsAreas, alertZones, ntwcSegments, ntwcUrl } = value;
  return typeof packId === "string" && PACK_ID_PATTERN.test(packId)
    && isNonemptyString(region)
    && isBounds(bounds) && bounds[2] - bounds[0] < 180
    && isValidCodes(nwsAreas, /^[A-Z]{2}$/)
    && isValidCodes(alertZones, /^(?:[A-Z]{2}[CZ]\d{3}|\d{6})$/)
    && (ntwcSegments === undefined || isValidNtwcSegments(ntwcSegments))
    && (ntwcUrl === undefined || isValidNtwcUrl(ntwcUrl));
}

/** Maps a validated schema-v3 area catalog entry to a RegionConfig (`packId = areaId`). */
export function regionFromArea(area: AreaIndexEntry): RegionConfig {
  return {
    packId: area.areaId,
    region: area.region,
    bounds: area.bounds,
    nwsAreas: area.alerts.nwsAreas,
    alertZones: area.alerts.alertZones,
    ntwcSegments: area.alerts.ntwcSegments,
  };
}

/**
 * Validates a region registry (`{ version: 1, regions: [...] }`) or an array of
 * region configs, rejecting invalid bounds, bad codes, or duplicate pack IDs.
 * Returns null on any validation error (fail closed).
 */
export function parseRegionRegistry(raw: unknown): readonly RegionConfig[] | null {
  let entries: unknown;
  if (Array.isArray(raw)) {
    entries = raw;
  } else if (isRecord(raw) && raw.version === 1 && Array.isArray(raw.regions)) {
    entries = raw.regions;
  } else {
    return null;
  }
  if (!Array.isArray(entries)) return null;

  const seenPackIds = new Set<string>();
  const parsed: RegionConfig[] = [];
  for (const entry of entries) {
    if (!isRegionConfig(entry) || seenPackIds.has(entry.packId)) return null;
    seenPackIds.add(entry.packId);
    parsed.push(entry);
  }
  return parsed;
}

const parsedBundledRegions = parseRegionRegistry(rawRegistry);
if (!parsedBundledRegions) {
  throw new Error("Invalid bundled region registry in regions/registry.json");
}

/** Bundled region configs parsed from regions/registry.json. */
export const bundledRegions: readonly RegionConfig[] = parsedBundledRegions;
