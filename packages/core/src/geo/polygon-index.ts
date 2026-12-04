import type { AreaGeometry, LinearRing, LngLat } from "../types.js";
import { boundaryEpsilon, earthRadiusM, polygons, radians, segmentDistance, unwrapPath, wrapLongitude } from "./path.js";

interface Bounds {
  west: number;
  south: number;
  east: number;
  north: number;
}

type SegmentTree = Bounds & (
  { start: number; end: number } | { left: SegmentTree; right: SegmentTree }
);

interface IndexedRing {
  readonly origin: number;
  readonly vertices: readonly LngLat[];
  readonly tree: SegmentTree;
  readonly searchPadding: number;
}

interface Query {
  readonly lng: number;
  readonly lat: number;
  readonly lngScale: number;
  readonly searchPadding: number;
}

// Nearby segments in ring order share bounds. Splitting by index builds the tree in linear time.
function buildTree(vertices: readonly LngLat[], start: number, end: number): SegmentTree {
  if (end - start <= 8) {
    const [lng, lat] = vertices[start === 0 ? vertices.length - 1 : start - 1];
    const bounds = { west: lng, south: lat, east: lng, north: lat };
    for (let index = start; index < end; index++) {
      const [lng, lat] = vertices[index];
      bounds.west = Math.min(bounds.west, lng);
      bounds.south = Math.min(bounds.south, lat);
      bounds.east = Math.max(bounds.east, lng);
      bounds.north = Math.max(bounds.north, lat);
    }
    return { ...bounds, start, end };
  }
  const middle = Math.floor((start + end) / 2);
  const left = buildTree(vertices, start, middle);
  const right = buildTree(vertices, middle, end);
  return {
    left, right,
    west: Math.min(left.west, right.west), south: Math.min(left.south, right.south),
    east: Math.max(left.east, right.east), north: Math.max(left.north, right.north),
  };
}

function indexRing(ring: LinearRing): IndexedRing | null {
  if (ring.length === 0) return null;
  const vertices = unwrapPath(ring);
  const tree = buildTree(vertices, 0, vertices.length);
  // Allow for projection roundoff, including rings that unwrap over more than one turn.
  const searchPadding = boundaryEpsilon + 8 * Number.EPSILON * (360 + tree.east - tree.west);
  return { origin: ring[0][0], vertices, tree, searchPadding };
}

function ringQuery(point: LngLat, lngScale: number, ring: IndexedRing): Query {
  return {
    lng: ring.origin + wrapLongitude(point[0] - ring.origin),
    lat: point[1], lngScale, searchPadding: ring.searchPadding,
  };
}

// Distance to the projected box is a lower bound on distance to every segment it contains.
function squaredDistanceLowerBound(bounds: Bounds, query: Query): number {
  const x = Math.max(0, bounds.west - query.lng, query.lng - bounds.east) * query.lngScale;
  const y = Math.max(0, bounds.south - query.lat, query.lat - bounds.north);
  return x * x + y * y;
}

type RingLocation = "outside" | "inside" | "boundary";

function locateInTree(tree: SegmentTree, vertices: readonly LngLat[], query: Query): RingLocation {
  const { searchPadding } = query;
  // A subtree can matter only if it crosses the eastward ray or lies within boundary epsilon.
  if (tree.south - query.lat > searchPadding || query.lat - tree.north > searchPadding
    || (query.lng - tree.east) * query.lngScale > searchPadding) return "outside";

  if ("left" in tree) {
    const left = locateInTree(tree.left, vertices, query);
    if (left === "boundary") return left;
    const right = locateInTree(tree.right, vertices, query);
    if (right === "boundary") return right;
    return left === right ? "outside" : "inside";
  }

  let inside = false;
  let previous = vertices[tree.start === 0 ? vertices.length - 1 : tree.start - 1];
  for (let index = tree.start; index < tree.end; index++) {
    const current = vertices[index];
    const x1 = previous[0] - query.lng;
    const y1 = previous[1] - query.lat;
    const x2 = current[0] - query.lng;
    const y2 = current[1] - query.lat;
    if (Math.min(y1, y2) <= searchPadding && Math.max(y1, y2) >= -searchPadding
      && Math.min(x1, x2) * query.lngScale <= searchPadding
      && Math.max(x1, x2) * query.lngScale >= -searchPadding
      && segmentDistance(x1 * query.lngScale, y1, x2 * query.lngScale, y2) <= boundaryEpsilon) return "boundary";
    if ((y1 > 0) !== (y2 > 0) && x1 - y1 * (x2 - x1) / (y2 - y1) > 0) inside = !inside;
    previous = current;
  }
  return inside ? "inside" : "outside";
}

function locateRing(point: LngLat, lngScale: number, ring: IndexedRing | null): RingLocation {
  if (!ring || ring.vertices.length < 3) return "outside";
  const query = ringQuery(point, lngScale, ring);
  if (squaredDistanceLowerBound(ring.tree, query) > query.searchPadding ** 2) return "outside";
  return locateInTree(ring.tree, ring.vertices, query);
}

function nearestSegment(
  tree: SegmentTree, vertices: readonly LngLat[], query: Query, squaredLowerBound: number, closest: number,
): number {
  const paddedClosest = closest + query.searchPadding;
  if (squaredLowerBound > paddedClosest * paddedClosest || closest <= boundaryEpsilon) return closest;
  if ("left" in tree) {
    const leftBound = squaredDistanceLowerBound(tree.left, query);
    const rightBound = squaredDistanceLowerBound(tree.right, query);
    if (leftBound <= rightBound) {
      closest = nearestSegment(tree.left, vertices, query, leftBound, closest);
      return nearestSegment(tree.right, vertices, query, rightBound, closest);
    }
    closest = nearestSegment(tree.right, vertices, query, rightBound, closest);
    return nearestSegment(tree.left, vertices, query, leftBound, closest);
  }

  let previous = vertices[tree.start === 0 ? vertices.length - 1 : tree.start - 1];
  for (let index = tree.start; index < tree.end; index++) {
    const current = vertices[index];
    closest = Math.min(closest, segmentDistance(
      (previous[0] - query.lng) * query.lngScale, previous[1] - query.lat,
      (current[0] - query.lng) * query.lngScale, current[1] - query.lat,
    ));
    previous = current;
  }
  return closest;
}

/** Prepare repeated queries in the same longitude frames and units as the unindexed geometry. */
export function indexPolygon(geometry: AreaGeometry) {
  const indexedPolygons = polygons(geometry).filter((polygon) => polygon.length > 0)
    .map(([exterior, ...holes]) => ({ exterior: indexRing(exterior), holes: holes.map(indexRing) }));
  const rings = indexedPolygons.flatMap(({ exterior, holes }) => [exterior, ...holes]).filter((ring) => ring !== null);
  return {
    contains(point: LngLat): boolean {
      const lngScale = Math.abs(Math.cos(point[1] * radians));
      return indexedPolygons.some(({ exterior, holes }) => {
        const outer = locateRing(point, lngScale, exterior);
        if (outer !== "inside") return outer === "boundary";
        return holes.every((hole) => locateRing(point, lngScale, hole) !== "inside");
      });
    },
    distanceToBoundary(point: LngLat): number | null {
      const lngScale = Math.abs(Math.cos(point[1] * radians));
      let closest = Infinity;
      // Every ring participates, including those in polygons that do not contain the query.
      for (const ring of rings) {
        const query = ringQuery(point, lngScale, ring);
        closest = nearestSegment(ring.tree, ring.vertices, query, squaredDistanceLowerBound(ring.tree, query), closest);
        if (closest <= boundaryEpsilon) return 0;
      }
      return closest === Infinity ? null : closest * radians * earthRadiusM;
    },
  };
}
