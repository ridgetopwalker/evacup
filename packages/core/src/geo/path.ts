import type { AreaGeometry, LngLat } from "../types.js";

export const earthRadiusM = 6_371_008.8;
export const radians = Math.PI / 180;
export const boundaryEpsilon = 1e-10;

export function polygons(geometry: AreaGeometry) {
  return geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates;
}

export function wrapLongitude(degrees: number): number {
  return ((degrees + 180) % 360 + 360) % 360 - 180;
}

export function unwrapPath(path: readonly LngLat[]): LngLat[] {
  if (path.length === 0) return [];
  let longitude = path[0][0];
  return path.map(([lng, lat]) => {
    longitude += wrapLongitude(lng - longitude);
    return [longitude, lat];
  });
}

export function segmentDistance(x1: number, y1: number, x2: number, y2: number): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const squaredLength = dx * dx + dy * dy;
  if (squaredLength === 0) return Math.hypot(x1, y1);
  const offset = Math.max(0, Math.min(1, -(x1 * dx + y1 * dy) / squaredLength));
  return Math.hypot(x1 + offset * dx, y1 + offset * dy);
}
