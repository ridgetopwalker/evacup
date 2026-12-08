import { isLngLat, isRecord } from "@evacup/core";
import type { BBox } from "@evacup/core";
import seaside from "@evacup/core/regions/seaside-or.json" with { type: "json" };

/**
 * Operator-supplied region config (ALERT_REGIONS binding): which pack it
 * serves, its bounding box, NWS state areas, UGC zone codes, and optional NTWC
 * text patterns. Example: packages/core/regions/seaside-or.json.
 */
export interface AlertRegionConfig {
  readonly packId: string;
  readonly region: string;
  readonly bounds: BBox;
  readonly nwsAreas: readonly string[];
  readonly alertZones: readonly string[];
  /** Any group can match. Every pattern in a group must match the same CAP area segment. */
  readonly ntwcSegments?: readonly (readonly string[])[];
  readonly ntwcUrl?: string;
}

/**
 * Parsed region. `configuration` is a canonical string of everything that
 * affects matching; stored snapshots tagged with a different string are ignored,
 * so a config change can never serve alerts filtered under old rules.
 */
export interface AlertRegion {
  readonly packId: string;
  readonly bounds: BBox;
  readonly nwsAreas: readonly string[];
  readonly alertZones: ReadonlySet<string>;
  readonly ntwcSegments: readonly (readonly RegExp[])[];
  readonly ntwcUrl?: string;
  readonly configuration: string;
}

/** Validates a non-empty list of codes and returns them upper-cased, de-duplicated and sorted (stable config string). */
function codes(value: unknown, pattern: RegExp): string[] {
  if (!Array.isArray(value) || !value.length || !value.every((code) =>
    typeof code === "string" && pattern.test(code.trim().toUpperCase()))) throw new Error("Invalid alert area codes");
  return [...new Set(value.map((code: string) => code.trim().toUpperCase()))].sort();
}

/**
 * Accepts only an official tsunami.gov CAP XML URL (https, no credentials,
 * query or fragment), so a config mistake cannot point the poller at another host.
 */
function officialNtwcUrl(value: unknown): string | undefined {
  if (value === undefined) return;
  if (typeof value !== "string") throw new Error("Invalid NTWC URL");
  const url = new URL(value);
  if (!["https://www.tsunami.gov", "https://tsunami.gov"].includes(url.origin)
    || url.username || url.password || url.search || url.hash || !/^\/events\/xml\/[a-z0-9]+CAP\.xml$/i.test(url.pathname)) {
    throw new Error("Invalid NTWC URL");
  }
  return url.href;
}

/**
 * Validates one region config. Pack IDs are restricted to URL-path characters
 * because they appear in the snapshot route. Zone codes may be UGC codes or
 * 6-digit SAME codes (the county codes used by weather radio).
 */
function parseRegion(input: Record<string, unknown>, overrides?: readonly string[]): AlertRegion {
  const { packId, region, bounds, ntwcSegments = [] } = input;
  if (typeof packId !== "string" || !/^[a-z0-9][a-z0-9._-]*$/i.test(packId)
    || typeof region !== "string" || !region.trim()
    || !Array.isArray(bounds) || bounds.length !== 4 || !isLngLat(bounds.slice(0, 2)) || !isLngLat(bounds.slice(2))
    || bounds[0] >= bounds[2] || bounds[1] >= bounds[3] || bounds[2] - bounds[0] >= 180
    || !Array.isArray(ntwcSegments)) throw new Error("Invalid alert region");
  const box: BBox = [bounds[0], bounds[1], bounds[2], bounds[3]];
  const nwsAreas = codes(input.nwsAreas, /^[A-Z]{2}$/);
  const alertZones = codes(overrides ?? input.alertZones, /^(?:[A-Z]{2}[CZ]\d{3}|\d{6})$/);
  const ntwcUrl = officialNtwcUrl(input.ntwcUrl);
  const matchers = ntwcSegments.map((group: unknown) => {
    if (!Array.isArray(group) || !group.length || !group.every((pattern) =>
      typeof pattern === "string" && pattern.trim())) throw new Error("Invalid NTWC matchers");
    return group.map((pattern: string) => new RegExp(pattern, "i"));
  });
  return {
    packId, bounds: box, nwsAreas, alertZones: new Set(alertZones), ntwcSegments: matchers, ntwcUrl,
    configuration: JSON.stringify([box, nwsAreas, alertZones, ntwcSegments, ntwcUrl]),
  };
}

/**
 * Loads all regions from a binding value: "bundled" (the checked-in Seaside
 * example), a JSON string, or an array. Any invalid entry, duplicate pack ID, or
 * unknown default makes the whole config invalid (null), which the Worker
 * treats as no data with follow-officials guidance.
 */
export function loadAlertRegions(raw: unknown, defaultPackId?: string, zones?: readonly string[]) {
  try {
    const data: unknown = raw === "bundled" ? [seaside] : typeof raw === "string" ? JSON.parse(raw) : raw;
    if (!Array.isArray(data) || !data.every(isRecord)) return null;
    const defaultId = defaultPackId ?? (data.length === 1 ? data[0].packId : undefined);
    const regions = new Map<string, AlertRegion>();
    for (const input of data) {
      const region = parseRegion(input, input.packId === defaultId ? zones : undefined);
      if (regions.has(region.packId)) return null;
      regions.set(region.packId, region);
    }
    if (defaultId !== undefined && (typeof defaultId !== "string" || !regions.has(defaultId))) return null;
    return { regions, defaultId };
  } catch {
    return null;
  }
}
