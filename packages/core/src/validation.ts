import type { AreaGeometry, LineGeometry, LinearRing, LngLat } from "./types.js";

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

export function isLngLat(value: unknown): value is LngLat {
  return Array.isArray(value) && value.length === 2
    && isFiniteNumber(value[0]) && Math.abs(value[0]) <= 180
    && isFiniteNumber(value[1]) && Math.abs(value[1]) <= 90;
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
