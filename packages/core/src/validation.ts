import type {
  AreaFlags, AreaGeometry, BBox, CandidateReview, DisclaimerSet, JsonValue, LineGeometry, LinearRing, LngLat,
  PointScore, SafePoint, SafePointKind, ZoneSemantics,
} from "./types.js";

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

export function isNonemptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

export function isLngLat(value: unknown): value is LngLat {
  return Array.isArray(value) && value.length === 2
    && isFiniteNumber(value[0]) && Math.abs(value[0]) <= 180
    && isFiniteNumber(value[1]) && Math.abs(value[1]) <= 90;
}

export function isBounds(value: unknown): value is BBox {
  return Array.isArray(value) && value.length === 4 && isLngLat(value.slice(0, 2)) && isLngLat(value.slice(2))
    && value[0] < value[2] && value[1] < value[3];
}

export function isDisclaimerSet(value: unknown): value is DisclaimerSet {
  return value === "dogami-or" || value === "wadnr-wa";
}

export function isZoneSemantics(value: unknown): value is ZoneSemantics {
  return value === "evacuation-zone" || value === "modeled-inundation";
}

export function isSafePointKind(value: unknown): value is SafePointKind {
  return value === "assembly-area" || value === "published-local-assembly-area" || value === "route-high-end"
    || value === "ves" || value === "computed-boundary-node";
}

function isJsonValue(value: unknown): value is JsonValue {
  return value === null || typeof value === "string" || typeof value === "boolean" || isFiniteNumber(value)
    || (Array.isArray(value) ? value.every(isJsonValue) : isJsonRecord(value));
}

function isJsonRecord(value: unknown): value is Readonly<Record<string, JsonValue>> {
  return isRecord(value) && Object.values(value).every(isJsonValue);
}

function isPointScore(value: unknown): value is PointScore {
  return isRecord(value) && isNonemptyString(value.rubricId)
    && (isNonemptyString(value.rubricVersion) || isFiniteNumber(value.rubricVersion))
    && isFiniteNumber(value.value) && isJsonRecord(value.components);
}

function isCandidateReview(value: unknown): value is CandidateReview {
  return isRecord(value) && (value.verdict === "accept" || value.verdict === "doubtful" || value.verdict === "reject")
    && isJsonRecord(value.checks)
    && (value.reasons === undefined || (Array.isArray(value.reasons) && value.reasons.every(isNonemptyString)));
}

type PointMetadata = Pick<SafePoint, "tier" | "insideModeledHazard" | "attribution" | "attributionKey" | "score" | "candidateReview">;

export function isPointMetadata(value: Record<string, unknown>): value is Record<string, unknown> & PointMetadata {
  const { tier, insideModeledHazard, attribution, attributionKey, score, candidateReview } = value;
  return (tier === undefined || tier === 1 || tier === 2)
    && (insideModeledHazard === undefined || typeof insideModeledHazard === "boolean")
    && (attribution === undefined || isNonemptyString(attribution))
    && (attributionKey === undefined || isNonemptyString(attributionKey))
    && (score === undefined || score === null || isPointScore(score))
    && (candidateReview === undefined || isCandidateReview(candidateReview));
}

export function isAreaFlags(value: Record<string, unknown>): value is Record<string, unknown> & AreaFlags {
  const { farFromAssemblyPoint, noWalkPath, bridgeDependent, tightTiming } = value;
  return [farFromAssemblyPoint, noWalkPath, bridgeDependent, tightTiming]
    .every((flag) => flag === undefined || typeof flag === "boolean");
}

export function isLinearRing(value: unknown): value is LinearRing {
  if (!Array.isArray(value) || value.length < 4 || !value.every(isLngLat)) return false;
  const first = value[0];
  const last = value[value.length - 1];
  return first[0] === last[0] && first[1] === last[1];
}

function isPolygonCoordinates(value: unknown): value is readonly LinearRing[] {
  return Array.isArray(value) && value.length > 0 && value.every(isLinearRing);
}

export function isAreaGeometry(value: unknown): value is AreaGeometry {
  if (!isRecord(value)) return false;
  if (value.type === "Polygon") return isPolygonCoordinates(value.coordinates);
  return value.type === "MultiPolygon" && Array.isArray(value.coordinates)
    && value.coordinates.length > 0 && value.coordinates.every(isPolygonCoordinates);
}

export function isLineGeometry(value: unknown): value is LineGeometry {
  const isLine = (line: unknown): boolean => Array.isArray(line) && line.length >= 2 && line.every(isLngLat);
  if (!isRecord(value)) return false;
  if (value.type === "LineString") return isLine(value.coordinates);
  return value.type === "MultiLineString" && Array.isArray(value.coordinates)
    && value.coordinates.length > 0 && value.coordinates.every(isLine);
}

export function isTimestamp(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const match = /^(\d{4})-(\d{2})-(\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.exec(value);
  if (!match || !Number.isFinite(Date.parse(value))) return false;
  const date = new Date(value.slice(0, 10) + "T00:00:00Z");
  return date.getUTCMonth() + 1 === Number(match[2]) && date.getUTCDate() === Number(match[3]);
}
