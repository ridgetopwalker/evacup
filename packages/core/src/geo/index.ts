import type {
  BoundingBox, ClassifyZoneLocation, DistanceToPolygonBoundary,
  HaversineDistance, LinearRing, LngLat, PointInPolygon, ZoneSet, ZoneStatus,
} from "../types.js";
import { isLngLat } from "../validation.js";
import { boundaryEpsilon, earthRadiusM, polygons, radians, segmentDistance, unwrapPath, wrapLongitude } from "./path.js";

/** Unwrap consecutive vertices, then place the query in the path's longitude frame. */
function projectPath(point: LngLat, path: readonly LngLat[]): LngLat[] {
  if (path.length === 0) return [];
  const query = path[0][0] + wrapLongitude(point[0] - path[0][0]);
  return unwrapPath(path).map(([lng, lat]) => [lng - query, lat - point[1]]);
}

/**
 * Point-in-ring test using ray casting (count how many ring edges a ray from the
 * point crosses; odd means inside), with an explicit boundary check first.
 * The ring is shifted so the point is at the origin, and the ray runs due east.
 * Rings with fewer than 3 vertices enclose nothing.
 */
function locateInRing(point: LngLat, ring: LinearRing): "inside" | "outside" | "boundary" {
  const ringInFrame = projectPath(point, ring);
  if (ringInFrame.length < 3) return "outside";
  const lngScale = Math.cos(point[1] * radians);
  let inside = false;
  // Visit each edge (j -> i), starting with the closing edge from the last vertex
  // back to the first. The boundary test uses scaled longitudes so the tolerance is
  // distance-like; the crossing test does not need scaling because scaling x by a
  // positive factor does not change which side of the origin an intersection is on.
  for (let i = 0, j = ringInFrame.length - 1; i < ringInFrame.length; j = i++) {
    const [x1, y1] = ringInFrame[j];
    const [x2, y2] = ringInFrame[i];
    if (segmentDistance(x1 * lngScale, y1, x2 * lngScale, y2) <= boundaryEpsilon) return "boundary";
    if ((y1 > 0) !== (y2 > 0) && x1 - y1 * (x2 - x1) / (y2 - y1) > 0) inside = !inside;
  }
  return inside ? "inside" : "outside";
}

/**
 * True when the point is inside any polygon part, counting its boundary as
 * inside. A point inside a hole is outside, but a point exactly on a hole's
 * edge still counts as inside (the hole only removes its interior).
 */
export const pointInPolygon: PointInPolygon = (point, geometry) => polygons(geometry).some(
  ([exterior, ...holes]) => {
    if (!exterior) return false;
    const outer = locateInRing(point, exterior);
    if (outer !== "inside") return outer === "boundary";
    return holes.every((hole) => locateInRing(point, hole) !== "inside");
  },
);

/**
 * Great-circle distance in meters (haversine formula). The intermediate value is
 * clamped to [0, 1] so rounding error can never produce NaN from asin.
 */
export const haversineDistance: HaversineDistance = (from, to) => {
  const halfLat = (to[1] - from[1]) * radians / 2;
  const halfLng = wrapLongitude(to[0] - from[0]) * radians / 2;
  const a = Math.sin(halfLat) ** 2
    + Math.cos(from[1] * radians) * Math.cos(to[1] * radians) * Math.sin(halfLng) ** 2;
  return 2 * earthRadiusM * Math.asin(Math.sqrt(Math.max(0, Math.min(1, a))));
};

/**
 * [west, south, east, north] over every vertex, in the input's own longitude
 * frame (no antimeridian handling). Returns null for a geometry with no vertices.
 */
export const boundingBox: BoundingBox = (geometry) => {
  let west = Infinity;
  let south = Infinity;
  let east = -Infinity;
  let north = -Infinity;
  for (const polygon of polygons(geometry)) {
    for (const ring of polygon) {
      for (const [lng, lat] of ring) {
        west = Math.min(west, lng);
        south = Math.min(south, lat);
        east = Math.max(east, lng);
        north = Math.max(north, lat);
      }
    }
  }
  return west === Infinity ? null : [west, south, east, north];
};

/**
 * Meters from `point` to the nearest segment of `path`. For a closed ring the
 * loop also measures the closing segment (last vertex back to first); for an
 * open line it starts at the second vertex. Distances within the boundary
 * tolerance are reported as exactly 0.
 */
function distanceToPath(point: LngLat, path: readonly LngLat[], closed: boolean): number {
  const vertices = projectPath(point, path);
  const lngScale = Math.cos(point[1] * radians);
  let closest = Infinity;
  const start = closed ? 0 : 1;
  for (let index = start; index < vertices.length; index++) {
    const [x1, y1] = vertices[(index + vertices.length - 1) % vertices.length];
    const [x2, y2] = vertices[index];
    closest = Math.min(closest, segmentDistance(x1 * lngScale, y1, x2 * lngScale, y2));
  }
  return closest <= boundaryEpsilon ? 0 : closest * radians * earthRadiusM;
}

/** Meters from a point to an open polyline (for example a route shape). */
export function distanceToLineString(point: LngLat, path: readonly LngLat[]): number {
  return distanceToPath(point, path, false);
}

/**
 * Meters to the nearest edge of any ring, holes included, whether the point is
 * inside or outside. Returns null when the geometry has no rings.
 */
export const distanceToPolygonBoundary: DistanceToPolygonBoundary = (point, geometry) => {
  let closest = Infinity;
  for (const polygon of polygons(geometry)) {
    for (const ring of polygon) {
      closest = Math.min(closest, distanceToPath(point, ring, true));
    }
  }
  return closest === Infinity ? null : closest;
};

/**
 * Places a point relative to one zone polygon: "inside" (boundary included),
 * "near" (outside but within `nearDistanceM` meters of an edge), "outside", or
 * "unknown" when the point or geometry is missing or unusable.
 */
export const classifyZoneLocation: ClassifyZoneLocation = (point, geometry, nearDistanceM) => {
  if (!isLngLat(point) || !geometry) return "unknown";
  if (pointInPolygon(point, geometry)) return "inside";
  const distance = distanceToPolygonBoundary(point, geometry);
  if (distance === null) return "unknown";
  return Number.isFinite(nearDistanceM) && distance <= nearDistanceM ? "near" : "outside";
};

/** Classifies tsunami zones for a point within the pack's coverage. */
/**
 * Combines all tsunami zones in a pack into one status for the user's position.
 *
 * A pack may hold two kinds of polygons: evacuation zones (areas modeled to
 * flood, which people should leave) and "outside hazard" polygons that
 * positively mark ground known to be outside the modeled flooding. Precedence:
 * inside any evacuation zone wins immediately; otherwise "near" an evacuation
 * zone beats a plain "outside"; an outside-hazard polygon only fills in a
 * status that is still "unknown".
 */
export function classifyTsunamiZoneLocation(
  point: LngLat | null, zoneSet: ZoneSet | null, nearDistanceM = 0,
): ZoneStatus {
  if (!isLngLat(point) || !zoneSet) return "unknown";
  let status: ZoneStatus = "unknown";
  for (const { hazard, outsideHazard, geometry } of zoneSet.zones) {
    if (hazard !== "tsunami") continue;
    if (outsideHazard) {
      if (status === "unknown" && pointInPolygon(point, geometry)) status = "outside";
      continue;
    }
    // An evacuation polygon takes precedence over any overlapping outside-hazard polygon.
    const classification = classifyZoneLocation(point, geometry, nearDistanceM);
    if (classification === "inside") return "inside";
    if (classification === "near" || status === "unknown") status = classification;
  }
  return status;
}
