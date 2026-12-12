/**
 * Planar geometry helpers for clipping source data to the pack bbox. Coordinates
 * are WGS84 [longitude, latitude] treated as flat x/y, which is fine at the size
 * of one pack area.
 */
import { pointInPolygon } from "@evacup/core";
import type { AreaGeometry, BBox, LinearRing, LineGeometry, LngLat, Polygon } from "@evacup/core";

type Segment = readonly [LngLat, LngLat];
// Tolerance (in degrees) for snapping computed points onto the bbox edges.
const epsilon = 1e-10;

/** True when the point is inside the bbox or on its edge. */
export function insideBounds([x, y]: LngLat, [west, south, east, north]: BBox): boolean {
  return x >= west && x <= east && y >= south && y <= north;
}

/** Stable text key for a position (10 decimal places), used to match shared points exactly. */
export function positionKey([x, y]: LngLat): string {
  return x.toFixed(10) + "," + y.toFixed(10);
}

/**
 * Clips a segment to the bbox, returning the part inside (possibly a single point)
 * or null if it misses. Clipped end points within epsilon of an edge are set
 * exactly onto it, so later code can compare them with `===`.
 */
export function clipSegment([a, b]: Segment, [west, south, east, north]: BBox): Segment | null {
  let start = 0;
  let end = 1;
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  // Liang–Barsky clipping maintains the interval of the segment inside all four half-planes.
  // Each pair is one side: west, east, south, north. `start`/`end` are the fractions
  // of the segment that are still inside.
  for (const [direction, distance] of [[-dx, a[0] - west], [dx, east - a[0]], [-dy, a[1] - south], [dy, north - a[1]]]) {
    if (direction === 0) {
      if (distance < 0) return null;
    } else {
      const t = distance / direction;
      if (direction < 0) start = Math.max(start, t);
      else end = Math.min(end, t);
      if (start > end) return null;
    }
  }
  const point = (t: number): LngLat => {
    if (t === 0) return a;
    if (t === 1) return b;
    const x = a[0] + t * dx;
    const y = a[1] + t * dy;
    return [Math.abs(x - west) < epsilon ? west : Math.abs(x - east) < epsilon ? east : x,
      Math.abs(y - south) < epsilon ? south : Math.abs(y - north) < epsilon ? north : y];
  };
  return [point(start), point(end)];
}

/** Shoelace area of a closed ring: positive for counterclockwise, negative for clockwise. */
export function signedArea(ring: LinearRing): number {
  const [x, y] = ring[0];
  let area = 0;
  for (let i = 1; i < ring.length; i++) {
    const [ax, ay] = ring[i - 1];
    const [bx, by] = ring[i];
    area += (ax - x) * (by - y) - (bx - x) * (ay - y);
  }
  return area / 2;
}

/**
 * Joins directed boundary segments into closed rings. Where several segments leave
 * the same point, it takes the sharpest left turn, so polygons that touch at a
 * point come out as separate rings. Rings with zero area are dropped.
 */
function traceRings(segments: readonly Segment[]): LinearRing[] {
  const outgoing = new Map<string, Set<Segment>>();
  for (const segment of segments) {
    const key = positionKey(segment[0]);
    const edges = outgoing.get(key) ?? new Set<Segment>();
    edges.add(segment);
    outgoing.set(key, edges);
  }
  const rings: LinearRing[] = [];
  const unused = new Set(segments);
  while (unused.size) {
    const first = unused.values().next().value!;
    const ring: LngLat[] = [first[0]];
    let current = first;
    while (true) {
      const [a, b] = current;
      unused.delete(current);
      outgoing.get(positionKey(a))!.delete(current);
      if (positionKey(b) === positionKey(ring[0])) {
        ring.push(ring[0]);
        break;
      }
      ring.push(b);
      const back = Math.atan2(a[1] - b[1], a[0] - b[0]);
      const nextEdges = outgoing.get(positionKey(b));
      let next: Segment | undefined;
      let smallestTurn = Infinity;
      for (const candidate of nextEdges ?? []) {
        const [, to] = candidate;
        const direction = Math.atan2(to[1] - b[1], to[0] - b[0]);
        // Clockwise angle from the reverse direction; the smallest is the sharpest left turn.
        const turn = (back - direction + 2 * Math.PI) % (2 * Math.PI);
        if (turn < smallestTurn) {
          smallestTurn = turn;
          next = candidate;
        }
      }
      if (!next) throw new Error("Cannot reconstruct clipped polygon boundary");
      current = next;
    }
    if (ring.length >= 4 && signedArea(ring) !== 0) rings.push(ring);
  }
  return rings;
}

/**
 * Clips one polygon (outer ring plus holes) to the bbox; the result may be several polygons.
 *
 * Method:
 * 1. Orient the outer ring counterclockwise and holes clockwise, so the inside is
 *    always on the left of each edge.
 * 2. Clip every edge to the bbox. Edges lying along a bbox side are kept only if they
 *    run the same way as a counterclockwise walk around the bbox.
 * 3. Fill the gaps along each side: split each side at every point where an edge
 *    meets it, and add each interval whose midpoint is inside the source polygon.
 * 4. Trace rings from all these segments. Counterclockwise rings are outer rings,
 *    and each clockwise ring becomes a hole of the outer ring that contains it.
 * Polygons entirely inside the bbox are returned unchanged.
 */
function clipPolygon(rings: Polygon["coordinates"], bounds: BBox): Polygon["coordinates"][] {
  if (rings.every((ring) => ring.every((position) => insideBounds(position, bounds)))) return [rings];

  const [west, south, east, north] = bounds;
  // The four bbox sides in counterclockwise order. `axis` is the fixed coordinate
  // (0 = x, 1 = y); `forward` says whether a counterclockwise walk goes toward larger values.
  const sides = [
    { axis: 1, at: south, start: west, end: east, forward: true },
    { axis: 0, at: east, start: south, end: north, forward: true },
    { axis: 1, at: north, start: west, end: east, forward: false },
    { axis: 0, at: west, start: south, end: north, forward: false },
  ] as const;
  // Points along each side where the boundary meets it (corners always included).
  const markers = sides.map(({ start, end }) => new Set([start, end]));
  const onRim = sides.map(() => [] as Segment[]);
  const boundary: Segment[] = [];
  for (const [index, sourceRing] of rings.entries()) {
    const ring = (signedArea(sourceRing) > 0) === (index === 0) ? sourceRing : [...sourceRing].reverse();
    for (let i = 1; i < ring.length; i++) {
      const clipped = clipSegment([ring[i - 1], ring[i]], bounds);
      if (!clipped) continue;
      const [a, b] = clipped;
      let onSide = false;
      for (const [sideIndex, { axis, at, forward }] of sides.entries()) {
        const other = 1 - axis;
        if (a[axis] === at) markers[sideIndex].add(a[other]);
        if (b[axis] === at) markers[sideIndex].add(b[other]);
        if (a[axis] === at && b[axis] === at && positionKey(a) !== positionKey(b)) {
          onSide = true;
          onRim[sideIndex].push(clipped);
          if ((b[other] > a[other]) === forward) boundary.push(clipped);
        }
      }
      if (!onSide && positionKey(a) !== positionKey(b)) boundary.push(clipped);
    }
  }
  // Close the clipped source edges with the intervals of the rectangle rim lying inside the source.
  const source: Polygon = { type: "Polygon", coordinates: rings };
  for (const [index, { axis, at, forward }] of sides.entries()) {
    const positions = [...markers[index]].sort((a, b) => a - b);
    const onSide = (value: number): LngLat => axis === 0 ? [at, value] : [value, at];
    for (let i = 1; i < positions.length; i++) {
      const a = positions[i - 1];
      const b = positions[i];
      if (b - a < epsilon) continue;
      const mid = (a + b) / 2;
      // Skip intervals already covered by a source edge lying on this side.
      if (onRim[index].some(([from, to]) => mid >= Math.min(from[1 - axis], to[1 - axis])
        && mid <= Math.max(from[1 - axis], to[1 - axis]))) continue;
      if (pointInPolygon(onSide(mid), source)) {
        boundary.push(forward ? [onSide(a), onSide(b)] : [onSide(b), onSide(a)]);
      }
    }
  }
  const output = traceRings(boundary);
  const polygons = output.filter((ring) => signedArea(ring) > 0).map((ring) => [ring]);
  for (const hole of output.filter((ring) => signedArea(ring) < 0)) {
    const polygon = polygons.find(([ring]) => pointInPolygon(hole[0], { type: "Polygon", coordinates: [ring] }));
    if (!polygon) throw new Error("Clipped polygon has an unassigned hole");
    polygon.push(hole);
  }
  return polygons;
}

/** Clips a Polygon or MultiPolygon to the bbox; null when nothing with area remains. */
export function clipArea(geometry: AreaGeometry, bounds: BBox): AreaGeometry | null {
  const source = geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates;
  const polygons = source.flatMap((polygon) => clipPolygon(polygon, bounds));
  if (polygons.length === 0) return null;
  return polygons.length === 1 ? { type: "Polygon", coordinates: polygons[0] }
    : { type: "MultiPolygon", coordinates: polygons };
}

/** True when any ring edge reaches the bbox, even at a single point. */
export function areaTouchesBounds(geometry: AreaGeometry, bounds: BBox): boolean {
  const polygons = geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates;
  return polygons.some((polygon) => polygon.some((ring) =>
    ring.slice(1).some((end, index) => clipSegment([ring[index], end], bounds) !== null)));
}

/** Wraps paths as a LineString (one path) or MultiLineString. */
export function lineGeometry(paths: readonly (readonly LngLat[])[]): LineGeometry {
  return paths.length === 1 ? { type: "LineString", coordinates: paths[0] }
    : { type: "MultiLineString", coordinates: paths };
}

/**
 * Joins consecutive clipped segments into paths. A null (outside) segment ends the
 * current path; zero-length segments are skipped.
 */
export function mergeSegments(segments: readonly (Segment | null)[]): LngLat[][] {
  const paths: LngLat[][] = [];
  let path: LngLat[] | undefined;
  for (const segment of segments) {
    if (!segment) {
      path = undefined;
    } else if (positionKey(segment[0]) !== positionKey(segment[1])) {
      if (path && positionKey(path.at(-1)!) === positionKey(segment[0])) path.push(segment[1]);
      else {
        path = [...segment];
        paths.push(path);
      }
    }
  }
  return paths;
}
