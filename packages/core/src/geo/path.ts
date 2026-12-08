/**
 * Low-level geometry helpers shared by the geo module and the polygon index.
 *
 * Coordinates are [longitude, latitude] in decimal degrees (GeoJSON order).
 * Distances near a query point use a local equirectangular projection:
 * longitude differences are scaled by cos(latitude) so one unit east and one
 * unit north cover about the same ground distance. That is accurate enough for
 * the few-kilometer extent of a local evacuation pack.
 */
import type { AreaGeometry, LngLat } from "../types.js";

// Mean Earth radius in meters (IUGG value), as stated in docs/ARCHITECTURE.md.
export const earthRadiusM = 6_371_008.8;
export const radians = Math.PI / 180;
// Tolerance, in projected degrees (about 0.01 mm on the ground), below which a
// point counts as lying ON a ring. Boundaries count as inside (docs/ARCHITECTURE.md).
export const boundaryEpsilon = 1e-10;

/** Treats a Polygon as a one-element MultiPolygon so callers can loop over one shape. */
export function polygons(geometry: AreaGeometry) {
  return geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates;
}

/** Normalizes a longitude or longitude difference into [-180, 180). The double modulo handles negatives. */
export function wrapLongitude(degrees: number): number {
  return ((degrees + 180) % 360 + 360) % 360 - 180;
}

/**
 * Makes longitudes continuous along a path by taking the short way between
 * each pair of vertices. A ring that crosses the antimeridian (180 degrees)
 * then has, say, 179 followed by 181 instead of -179, so planar math works.
 * Only valid for paths whose consecutive vertices are less than 180 degrees apart.
 */
export function unwrapPath(path: readonly LngLat[]): LngLat[] {
  if (path.length === 0) return [];
  let longitude = path[0][0];
  return path.map(([lng, lat]) => {
    longitude += wrapLongitude(lng - longitude);
    return [longitude, lat];
  });
}

/**
 * Planar distance from the ORIGIN to the segment (x1,y1)-(x2,y2). Callers first
 * shift coordinates so the query point sits at (0,0), which keeps this function
 * small. The projection of the origin onto the line is clamped to the segment.
 */
export function segmentDistance(x1: number, y1: number, x2: number, y2: number): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const squaredLength = dx * dx + dy * dy;
  if (squaredLength === 0) return Math.hypot(x1, y1);
  const offset = Math.max(0, Math.min(1, -(x1 * dx + y1 * dy) / squaredLength));
  return Math.hypot(x1 + offset * dx, y1 + offset * dy);
}
