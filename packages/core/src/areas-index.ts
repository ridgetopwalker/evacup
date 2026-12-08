/**
 * Area catalog (areas-index.json, version 3): the list of downloadable areas
 * the app offers, with their bounds, place names, warning counts, which state's
 * notices apply, and which alert zones cover each one.
 *
 * Each entry carries what is needed to match a position to an area on the
 * device (bounds and place coordinates), so no location has to be sent to a
 * server. (At 9e6e563 the web app does not read this index yet.)
 */
import { getSourceProfile } from "./source-profiles.js";
import type { BBox, DisclaimerSet, LngLat, ZoneSemantics } from "./types.js";
import { isBounds, isLngLat, isNonemptyString, isRecord } from "./validation.js";

/** A named place in an area: pickable places can be chosen in the picker; label-only places just appear on the map. */
export interface AreaIndexPlace {
  readonly placeId: string;
  readonly name: string;
  readonly coordinates?: LngLat;
}

export interface AreaIndexAlerts {
  readonly nwsAreas: readonly string[];
  /** Forecast-zone and county UGCs. */
  readonly alertZones: readonly string[];
  /** Each group lists patterns that must all match a coastal segment. */
  readonly ntwcSegments: readonly (readonly string[])[];
}

/**
 * One downloadable area. `counts` are how many places carry each warning flag;
 * `lineage` links to an older area that this one replaces (used to migrate a
 * saved choice); `bytes` is the download size.
 */
export interface AreaIndexEntry {
  readonly areaId: string;
  readonly name: string;
  readonly region: string;
  readonly state: string;
  readonly bounds: BBox;
  readonly pickablePlaces: readonly AreaIndexPlace[];
  readonly labelOnlyPlaces: readonly AreaIndexPlace[];
  readonly counts: {
    readonly far: number;
    readonly bridgeDependent: number;
    readonly tightTiming: number;
  };
  readonly zoneSemantics: ZoneSemantics;
  readonly disclaimerSet: DisclaimerSet;
  readonly alerts: AreaIndexAlerts;
  /** ID of the previous area with the most shared points, or null. */
  readonly lineage: string | null;
  readonly bytes: number;
}

export interface AreasIndex {
  readonly version: 3;
  readonly areas: readonly AreaIndexEntry[];
}

function isPlace(value: unknown): value is AreaIndexPlace {
  return isRecord(value) && isNonemptyString(value.placeId) && isNonemptyString(value.name)
    && (value.coordinates === undefined || isLngLat(value.coordinates));
}

/**
 * Alert coverage: two-letter NWS state areas, UGC zone/county codes (two-letter
 * state, C or Z, three digits), and groups of NTWC text patterns. NTWC
 * (National Tsunami Warning Center) bulletins name coastlines in words, not
 * codes, so text patterns are the only way to match them to an area.
 */
function isAlerts(value: unknown): value is AreaIndexAlerts {
  return isRecord(value)
    && Array.isArray(value.nwsAreas) && value.nwsAreas.every((area) => typeof area === "string" && /^[A-Z]{2}$/.test(area))
    && Array.isArray(value.alertZones) && value.alertZones.every((ugc) => typeof ugc === "string" && /^[A-Z]{2}[CZ]\d{3}$/.test(ugc))
    && Array.isArray(value.ntwcSegments) && value.ntwcSegments.every((group) =>
      Array.isArray(group) && group.length > 0 && group.every(isNonemptyString));
}

function isCount(value: unknown): boolean {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/**
 * Validates one area. The area ID must start with its two-letter state code,
 * and `disclaimerSet` must name a known agency profile in SOURCE_PROFILES whose
 * state and zone semantics match the entry (fail closed for unknown states or
 * profiles so wrong legal text can never be paired with an area).
 */
function isArea(value: unknown): value is AreaIndexEntry {
  if (!isRecord(value)) return false;
  const { areaId, state, bounds, counts, disclaimerSet, zoneSemantics } = value;
  if (typeof state !== "string" || !/^[A-Z]{2}$/.test(state)) return false;
  if (typeof areaId !== "string" || !/^[a-z]{2}-[\da-f]{12}$/.test(areaId)
    || !areaId.startsWith(state.toLowerCase() + "-")) return false;
  const profile = getSourceProfile(disclaimerSet);
  if (!profile || profile.state !== state || profile.zoneSemantics !== zoneSemantics) return false;
  return isNonemptyString(value.name) && isNonemptyString(value.region)
    && isBounds(bounds) && bounds[2] - bounds[0] < 180
    && Array.isArray(value.pickablePlaces) && value.pickablePlaces.every(isPlace)
    && Array.isArray(value.labelOnlyPlaces) && value.labelOnlyPlaces.every(isPlace)
    && isRecord(counts) && [counts.far, counts.bridgeDependent, counts.tightTiming].every(isCount)
    && isAlerts(value.alerts)
    && (value.lineage === null || (typeof value.lineage === "string" && /^[a-z\d]+(?:-[a-z\d]+)*$/.test(value.lineage)))
    && typeof value.bytes === "number" && isCount(value.bytes) && value.bytes > 0;
}

/**
 * Validates the whole catalog, or returns null. Cross-area rules: area IDs are
 * unique; a pickable place belongs to exactly one area (so a picked place maps
 * to one download); within an area, a place is either pickable or label-only, not both.
 */
export function parseAreasIndex(value: unknown): AreasIndex | null {
  if (!isRecord(value) || value.version !== 3 || !Array.isArray(value.areas) || !value.areas.every(isArea)) return null;
  const areaIds = new Set<string>();
  const pickableIds = new Set<string>();
  for (const { areaId, pickablePlaces, labelOnlyPlaces } of value.areas) {
    if (areaIds.has(areaId)) return null;
    areaIds.add(areaId);
    const localIds = new Set<string>();
    for (const { placeId } of pickablePlaces) {
      if (pickableIds.has(placeId)) return null;
      pickableIds.add(placeId);
      localIds.add(placeId);
    }
    for (const { placeId } of labelOnlyPlaces) {
      if (localIds.has(placeId)) return null;
      localIds.add(placeId);
    }
  }
  return { version: 3, areas: value.areas };
}
