/**
 * Runtime type guards for data that arrives from outside the code: pack files,
 * alert feeds, stored settings. TypeScript types vanish at runtime, so every
 * external value is checked field by field before it is trusted; anything
 * unexpected makes the guard return false rather than being coerced.
 */
import type {
  AreaFlags, AreaGeometry, BBox, CandidateReview, DisclaimerSet, JsonValue, LineGeometry, LinearRing, LngLat,
  PointScore, SafePoint, SafePointKind, ZoneSemantics,
} from "./types.js";

/** A plain JSON object (not null, not an array). */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A real number: excludes NaN and Infinity, which JSON cannot carry but code can produce. */
export function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/** A string with at least one non-whitespace character. */
export function isNonemptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

/** A [longitude, latitude] pair in degrees within the valid ranges (GeoJSON order, longitude first). */
export function isLngLat(value: unknown): value is LngLat {
  return Array.isArray(value) && value.length === 2
    && isFiniteNumber(value[0]) && Math.abs(value[0]) <= 180
    && isFiniteNumber(value[1]) && Math.abs(value[1]) <= 90;
}

/**
 * A [west, south, east, north] box with valid corners and positive width and
 * height. Boxes crossing the antimeridian (west > east) are rejected; packs
 * cover small coastal areas where that never occurs.
 */
export function isBounds(value: unknown): value is BBox {
  return Array.isArray(value) && value.length === 4 && isLngLat(value.slice(0, 2)) && isLngLat(value.slice(2))
    && value[0] < value[2] && value[1] < value[3];
}

/**
 * Which state's notice text applies: Oregon (DOGAMI, the Oregon Department of
 * Geology and Mineral Industries) or Washington (WA DNR, Department of Natural Resources).
 */
export function isDisclaimerSet(value: unknown): value is DisclaimerSet {
  return value === "dogami-or" || value === "wadnr-wa";
}

/**
 * What a zone polygon means. Oregon publishes evacuation zones (areas to leave,
 * drawn for planning); Washington publishes modeled inundation (the area a
 * modeled tsunami floods). The app words its messages differently for each.
 */
export function isZoneSemantics(value: unknown): value is ZoneSemantics {
  return value === "evacuation-zone" || value === "modeled-inundation";
}

/**
 * Kinds of evacuation points: official assembly areas, published local
 * assembly areas (tier 2), the high end of an official evacuation route, a
 * vertical evacuation structure (VES), or a computed node at the zone boundary.
 */
export function isSafePointKind(value: unknown): value is SafePointKind {
  return value === "assembly-area" || value === "published-local-assembly-area" || value === "route-high-end"
    || value === "ves" || value === "computed-boundary-node";
}

/** Recursively checks that a value is plain JSON (no functions, undefined, NaN, or Infinity). */
function isJsonValue(value: unknown): value is JsonValue {
  return value === null || typeof value === "string" || typeof value === "boolean" || isFiniteNumber(value)
    || (Array.isArray(value) ? value.every(isJsonValue) : isJsonRecord(value));
}

function isJsonRecord(value: unknown): value is Readonly<Record<string, JsonValue>> {
  return isRecord(value) && Object.values(value).every(isJsonValue);
}

/** A rubric score attached to an evacuation point by the generator: rubric ID, version, value, and parts. */
function isPointScore(value: unknown): value is PointScore {
  return isRecord(value) && isNonemptyString(value.rubricId)
    && (isNonemptyString(value.rubricVersion) || isFiniteNumber(value.rubricVersion))
    && isFiniteNumber(value.value) && isJsonRecord(value.components);
}

/** The generator's review verdict for a candidate point, with the checks it ran and optional reasons. */
function isCandidateReview(value: unknown): value is CandidateReview {
  return isRecord(value) && (value.verdict === "accept" || value.verdict === "doubtful" || value.verdict === "reject")
    && isJsonRecord(value.checks)
    && (value.reasons === undefined || (Array.isArray(value.reasons) && value.reasons.every(isNonemptyString)));
}

type PointMetadata = Pick<SafePoint, "tier" | "insideModeledHazard" | "attribution" | "attributionKey" | "score" | "candidateReview">;

/** Optional evacuation-point fields: tier, whether it lies inside the modeled hazard, credits, score, review. */
export function isPointMetadata(value: Record<string, unknown>): value is Record<string, unknown> & PointMetadata {
  const { tier, insideModeledHazard, attribution, attributionKey, score, candidateReview } = value;
  return (tier === undefined || tier === 1 || tier === 2)
    && (insideModeledHazard === undefined || typeof insideModeledHazard === "boolean")
    && (attribution === undefined || isNonemptyString(attribution))
    && (attributionKey === undefined || isNonemptyString(attributionKey))
    && (score === undefined || score === null || isPointScore(score))
    && (candidateReview === undefined || isCandidateReview(candidateReview));
}

/** Optional per-place warning flags (far from an assembly point, no walk path, bridge-dependent, tight timing). */
export function isAreaFlags(value: Record<string, unknown>): value is Record<string, unknown> & AreaFlags {
  const { farFromAssemblyPoint, noWalkPath, bridgeDependent, tightTiming } = value;
  return [farFromAssemblyPoint, noWalkPath, bridgeDependent, tightTiming]
    .every((flag) => flag === undefined || typeof flag === "boolean");
}

/** A GeoJSON ring: at least four positions with the last repeating the first. */
export function isLinearRing(value: unknown): value is LinearRing {
  if (!Array.isArray(value) || value.length < 4 || !value.every(isLngLat)) return false;
  const first = value[0];
  const last = value[value.length - 1];
  return first[0] === last[0] && first[1] === last[1];
}

function isPolygonCoordinates(value: unknown): value is readonly LinearRing[] {
  return Array.isArray(value) && value.length > 0 && value.every(isLinearRing);
}

/** A GeoJSON Polygon or MultiPolygon with at least one valid ring per polygon. */
export function isAreaGeometry(value: unknown): value is AreaGeometry {
  if (!isRecord(value)) return false;
  if (value.type === "Polygon") return isPolygonCoordinates(value.coordinates);
  return value.type === "MultiPolygon" && Array.isArray(value.coordinates)
    && value.coordinates.length > 0 && value.coordinates.every(isPolygonCoordinates);
}

/** A GeoJSON LineString or MultiLineString with at least two positions per line. */
export function isLineGeometry(value: unknown): value is LineGeometry {
  const isLine = (line: unknown): boolean => Array.isArray(line) && line.length >= 2 && line.every(isLngLat);
  if (!isRecord(value)) return false;
  if (value.type === "LineString") return isLine(value.coordinates);
  return value.type === "MultiLineString" && Array.isArray(value.coordinates)
    && value.coordinates.length > 0 && value.coordinates.every(isLine);
}

/**
 * An ISO 8601 date-time with an explicit offset ("Z" or "+hh:mm"), so it names
 * one exact instant regardless of device time zone. The extra calendar check
 * rejects dates like 2026-02-30, which Date.parse would quietly roll over.
 */
export function isTimestamp(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const match = /^(\d{4})-(\d{2})-(\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.exec(value);
  if (!match || !Number.isFinite(Date.parse(value))) return false;
  const date = new Date(value.slice(0, 10) + "T00:00:00Z");
  return date.getUTCMonth() + 1 === Number(match[2]) && date.getUTCDate() === Number(match[3]);
}
