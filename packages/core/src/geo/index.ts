import type {
  AreaGeometry, BoundingBox, ClassifyZoneLocation, DistanceToPolygonBoundary,
  HaversineDistance, LinearRing, LngLat, PointInPolygon, ZoneSet, ZoneStatus,
} from "../types.js";
import { isLngLat } from "../validation.js";

const earthRadiusM = 6_371_008.8;
const radians = Math.PI / 180;
const boundaryEpsilon = 1e-10;

function polygons(geometry: AreaGeometry) {
  return geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates;
}

function wrapLongitude(degrees: number): number {
  return ((degrees + 180) % 360 + 360) % 360 - 180;
}

/** Unwrap consecutive vertices, then place the query in the path's longitude frame. */
function projectPath(point: LngLat, path: readonly LngLat[]): LngLat[] {
  if (path.length === 0) return [];
  let longitude = path[0][0];
  const vertices = path.map(([lng, lat]) => {
    longitude += wrapLongitude(lng - longitude);
    return [longitude, lat] as const;
  });
  const query = path[0][0] + wrapLongitude(point[0] - path[0][0]);
  return vertices.map(([lng, lat]) => [lng - query, lat - point[1]]);
}

function segmentDistance(x1: number, y1: number, x2: number, y2: number): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const squaredLength = dx * dx + dy * dy;
  if (squaredLength === 0) return Math.hypot(x1, y1);
  const offset = Math.max(0, Math.min(1, -(x1 * dx + y1 * dy) / squaredLength));
  return Math.hypot(x1 + offset * dx, y1 + offset * dy);
}

function locateInRing(point: LngLat, ring: LinearRing): "inside" | "outside" | "boundary" {
  const ringInFrame = projectPath(point, ring);
  if (ringInFrame.length < 3) return "outside";
  const lngScale = Math.cos(point[1] * radians);
  let inside = false;
  for (let i = 0, j = ringInFrame.length - 1; i < ringInFrame.length; j = i++) {
    const [x1, y1] = ringInFrame[j];
    const [x2, y2] = ringInFrame[i];
    if (segmentDistance(x1 * lngScale, y1, x2 * lngScale, y2) <= boundaryEpsilon) return "boundary";
    if ((y1 > 0) !== (y2 > 0) && x1 - y1 * (x2 - x1) / (y2 - y1) > 0) inside = !inside;
  }
  return inside ? "inside" : "outside";
}

export const pointInPolygon: PointInPolygon = (point, geometry) => polygons(geometry).some(
  ([exterior, ...holes]) => {
    if (!exterior) return false;
    const outer = locateInRing(point, exterior);
    if (outer !== "inside") return outer === "boundary";
    return holes.every((hole) => locateInRing(point, hole) !== "inside");
  },
);

export const haversineDistance: HaversineDistance = (from, to) => {
  const halfLat = (to[1] - from[1]) * radians / 2;
  const halfLng = wrapLongitude(to[0] - from[0]) * radians / 2;
  const a = Math.sin(halfLat) ** 2
    + Math.cos(from[1] * radians) * Math.cos(to[1] * radians) * Math.sin(halfLng) ** 2;
  return 2 * earthRadiusM * Math.asin(Math.sqrt(Math.max(0, Math.min(1, a))));
};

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

export function distanceToLineString(point: LngLat, path: readonly LngLat[]): number {
  return distanceToPath(point, path, false);
}

export const distanceToPolygonBoundary: DistanceToPolygonBoundary = (point, geometry) => {
  let closest = Infinity;
  for (const polygon of polygons(geometry)) {
    for (const ring of polygon) {
      closest = Math.min(closest, distanceToPath(point, ring, true));
    }
  }
  return closest === Infinity ? null : closest;
};

export const classifyZoneLocation: ClassifyZoneLocation = (point, geometry, nearDistanceM) => {
  if (!isLngLat(point) || !geometry) return "unknown";
  if (pointInPolygon(point, geometry)) return "inside";
  const distance = distanceToPolygonBoundary(point, geometry);
  if (distance === null) return "unknown";
  return Number.isFinite(nearDistanceM) && distance <= nearDistanceM ? "near" : "outside";
};

/** Classifies tsunami zones for a point within the pack's coverage. */
export function classifyTsunamiZoneLocation(
  point: LngLat | null, zoneSet: ZoneSet | null, nearDistanceM = 0,
): ZoneStatus {
  if (!isLngLat(point) || !zoneSet) return "unknown";
  let status: ZoneStatus = "unknown";
  for (const { hazard, tsunamiSource, outsideHazard, geometry } of zoneSet.zones) {
    if (hazard !== "tsunami") continue;
    if (outsideHazard && tsunamiSource !== "local") {
      if (status === "unknown" && pointInPolygon(point, geometry)) status = "outside";
      continue;
    }
    // An evacuation polygon takes precedence over any overlapping outside-hazard polygon.
    if (pointInPolygon(point, geometry)) return "inside";
    if (status === "unknown") status = "outside";
    if (status !== "near" && Number.isFinite(nearDistanceM) && nearDistanceM > 0) {
      const distance = distanceToPolygonBoundary(point, geometry);
      if (distance !== null && distance <= nearDistanceM) status = "near";
    }
  }
  return status;
}
