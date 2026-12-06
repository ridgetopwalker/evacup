import type { BBox, DisclaimerSet, LngLat, ZoneSemantics } from "./types.js";
import { isBounds, isLngLat, isNonemptyString, isRecord } from "./validation.js";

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

export interface AreaIndexEntry {
  readonly areaId: string;
  readonly name: string;
  readonly region: string;
  readonly state: "OR" | "WA";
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

function isArea(value: unknown): value is AreaIndexEntry {
  if (!isRecord(value)) return false;
  const { areaId, state, bounds, counts } = value;
  return typeof areaId === "string" && /^(?:or|wa)-[\da-f]{12}$/.test(areaId)
    && (state === "OR" || state === "WA") && areaId.startsWith(state.toLowerCase() + "-")
    && isNonemptyString(value.name) && isNonemptyString(value.region)
    && isBounds(bounds) && bounds[2] - bounds[0] < 180
    && Array.isArray(value.pickablePlaces) && value.pickablePlaces.every(isPlace)
    && Array.isArray(value.labelOnlyPlaces) && value.labelOnlyPlaces.every(isPlace)
    && isRecord(counts) && [counts.far, counts.bridgeDependent, counts.tightTiming].every(isCount)
    && (state === "OR"
      ? value.zoneSemantics === "evacuation-zone" && value.disclaimerSet === "dogami-or"
      : value.zoneSemantics === "modeled-inundation" && value.disclaimerSet === "wadnr-wa")
    && isAlerts(value.alerts)
    && (value.lineage === null || (typeof value.lineage === "string" && /^[a-z\d]+(?:-[a-z\d]+)*$/.test(value.lineage)))
    && typeof value.bytes === "number" && isCount(value.bytes) && value.bytes > 0;
}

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
