import { pointInPolygon, type AreaGeometry, type LngLat } from "@evacup/core";

/**
 * Which official evacuation points the app adds on its own (Sean, Dec 21, 2026 6:10 AM PT):
 * "The official points that are on the border of the safe zone are fine but the ones inside the
 * danger zone should not be auto added."
 *
 * Rule, applied to every official point in a pack when the pack is loaded:
 * - safe:   the point is outside every mapped tsunami hazard polygon. Kept.
 * - border: the point is inside the hazard, but no more than OFFICIAL_POINT_BORDER_TOLERANCE_M
 *           from the edge of the hazard, i.e. safe ground is within that distance. Kept.
 * - danger: the point is inside the hazard and farther than the tolerance from its edge. Left out
 *           of the automatic set: it is not drawn on the Map, not listed on Points, not offered in
 *           Change destination, and never picked by GO NOW or Practice.
 *
 * Why 10 m: the published local points (Washington DNR Ocean Park brochure) were placed by
 * geocoding street names and intersections, and the prep checks assign those placements a 10 m
 * horizontal uncertainty (intersectionUncertaintyM and wayExtentLateralUncertaintyM in
 * packages/pack-builder/prep/params/candidate-checks.v1.json). A point that lands a few metres
 * inside the mapped line is within mapping/geocoding error of the border. On the Long Beach pack
 * the three border points are 0.03 m, 5.7 m and 7.0 m inside; the one point deep inside is 422 m
 * inside, so the split does not depend on the exact value between about 8 m and 400 m.
 *
 * The signed pack files are not changed (their SHA-256 values are in the signed manifest); the
 * filter runs at load time, so web, Android and iOS apply the same rule to the same pack.
 *
 * Custom points the user saved are never touched by this rule.
 */

export const OFFICIAL_POINT_BORDER_TOLERANCE_M = 10;

/** How far to step off an edge's midpoint when deciding whether that edge faces safe ground. */
const EDGE_PROBE_M = 0.5;

const METERS_PER_DEGREE_LAT = 110_946;
const METERS_PER_DEGREE_LNG_EQUATOR = 111_319.49;

export type OfficialPointPlacement = "safe" | "border" | "danger" | "unknown";

export interface OfficialPointHazardCheck {
  placement: OfficialPointPlacement;
  /** True when the point is covered by a tsunami hazard polygon (boundary counts as covered). */
  insideHazard: boolean;
  /**
   * Metres from the point to the nearest edge of the hazard area that faces safe ground.
   * Edges where two hazard polygons merely overlap are ignored, because crossing them does not
   * leave the danger zone. Null when the pack has no usable hazard polygons, and for points
   * outside the hazard (the edge search is skipped for them because they are always kept).
   */
  boundaryDistanceM: number | null;
}

type ZoneLike = { hazard?: string; outsideHazard?: boolean; geometry: AreaGeometry };

function polygonsOf(g: AreaGeometry): readonly (readonly (readonly LngLat[])[])[] {
  return g.type === "Polygon" ? [g.coordinates] : g.coordinates;
}

export function hazardZonesOf<T extends ZoneLike>(zones: readonly T[] | undefined): T[] {
  return (zones ?? []).filter((z) => {
    if (z.outsideHazard === true) return false;
    if (z.hazard !== undefined && z.hazard !== "tsunami") return false;
    const t = (z.geometry as { type?: string } | undefined)?.type;
    return t === "Polygon" || t === "MultiPolygon";
  });
}

type Box = { minX: number; minY: number; maxX: number; maxY: number };

/**
 * Each hazard polygon paired with its bounding box, cached per zones array. The edge search probes
 * thousands of spots, and most probes are far from most polygons, so the box check skips the
 * slower point-in-polygon test for polygons that cannot contain the probe.
 */
const polygonCache = new WeakMap<object, { geometry: AreaGeometry; box: Box }[]>();

function hazardPolygons(zones: readonly ZoneLike[]): { geometry: AreaGeometry; box: Box }[] {
  const cached = polygonCache.get(zones);
  if (cached) return cached;
  const out: { geometry: AreaGeometry; box: Box }[] = [];
  for (const z of zones) {
    for (const poly of polygonsOf(z.geometry)) {
      const box: Box = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
      for (const c of poly[0] ?? []) {
        box.minX = Math.min(box.minX, c[0]);
        box.maxX = Math.max(box.maxX, c[0]);
        box.minY = Math.min(box.minY, c[1]);
        box.maxY = Math.max(box.maxY, c[1]);
      }
      out.push({ geometry: { type: "Polygon", coordinates: poly }, box });
    }
  }
  polygonCache.set(zones, out);
  return out;
}

function coveredByAny(p: LngLat, zones: readonly ZoneLike[]): boolean {
  for (const { geometry, box } of hazardPolygons(zones)) {
    if (p[0] < box.minX || p[0] > box.maxX || p[1] < box.minY || p[1] > box.maxY) continue;
    try {
      if (pointInPolygon([p[0], p[1]], geometry)) return true;
    } catch {
      // An unreadable polygon cannot cover the point.
    }
  }
  return false;
}

/**
 * Distance in metres from `point` to the nearest hazard edge that has safe ground on one side.
 * Works in a local flat projection centred on the point, the same approximation core uses for
 * boundary distances.
 */
export function distanceToSafeGroundEdgeM(point: LngLat, hazard: readonly ZoneLike[]): number | null {
  const [lng0, lat0] = point;
  const mx = METERS_PER_DEGREE_LNG_EQUATOR * Math.cos((lat0 * Math.PI) / 180);
  const my = METERS_PER_DEGREE_LAT;
  const toXY = (c: LngLat): [number, number] => [(c[0] - lng0) * mx, (c[1] - lat0) * my];
  const toLngLat = (x: number, y: number): LngLat => [lng0 + x / mx, lat0 + y / my];

  // Project every edge once, then visit edges from nearest to farthest. Once an edge is farther
  // away than the best safe-ground edge found so far, every later edge is too, so the search stops.
  const edges: { ax: number; ay: number; bx: number; by: number; d: number }[] = [];
  for (const z of hazard) {
    for (const poly of polygonsOf(z.geometry)) {
      for (const ring of poly) {
        for (let i = 0; i + 1 < ring.length; i++) {
          const [ax, ay] = toXY(ring[i]);
          const [bx, by] = toXY(ring[i + 1]);
          const dx = bx - ax;
          const dy = by - ay;
          const len2 = dx * dx + dy * dy;
          if (len2 === 0) continue;
          const t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2));
          edges.push({ ax, ay, bx, by, d: Math.hypot(ax + t * dx, ay + t * dy) });
        }
      }
    }
  }
  edges.sort((a, b) => a.d - b.d);

  let best = Infinity;
  for (const e of edges) {
    if (e.d >= best) break;
    const dx = e.bx - e.ax;
    const dy = e.by - e.ay;
    const len = Math.hypot(dx, dy);
    // Probe both sides of the edge midpoint: if both are still hazard, this edge is an
    // internal overlap edge and does not lead to safe ground.
    const cx = (e.ax + e.bx) / 2;
    const cy = (e.ay + e.by) / 2;
    const nx = (-dy / len) * EDGE_PROBE_M;
    const ny = (dx / len) * EDGE_PROBE_M;
    const sideA = coveredByAny(toLngLat(cx + nx, cy + ny), hazard);
    const sideB = coveredByAny(toLngLat(cx - nx, cy - ny), hazard);
    if (sideA && sideB) continue;
    best = e.d;
  }
  return Number.isFinite(best) ? best : null;
}

const resultCache = new WeakMap<object, Map<string, OfficialPointHazardCheck>>();

export function classifyOfficialPoint(
  point: LngLat,
  zones: readonly ZoneLike[] | undefined,
  toleranceM: number = OFFICIAL_POINT_BORDER_TOLERANCE_M,
): OfficialPointHazardCheck {
  // Loading a pack, listing points and drawing the map ask about the same official points, so
  // remember each answer for the zones array it was computed from.
  let perZones = zones ? resultCache.get(zones) : undefined;
  const key = `${point[0]},${point[1]},${toleranceM}`;
  if (perZones?.has(key)) return perZones.get(key)!;
  const result = classifyOfficialPointUncached(point, zones, toleranceM);
  if (zones) {
    if (!perZones) {
      perZones = new Map();
      resultCache.set(zones, perZones);
    }
    perZones.set(key, result);
  }
  return result;
}

function classifyOfficialPointUncached(
  point: LngLat,
  zones: readonly ZoneLike[] | undefined,
  toleranceM: number,
): OfficialPointHazardCheck {
  const hazard = hazardZonesOf(zones);
  if (!hazard.length) return { placement: "unknown", insideHazard: false, boundaryDistanceM: null };
  const inside = coveredByAny(point, hazard);
  // A point outside the hazard is always kept, so skip the slower edge search for it.
  if (!inside) return { placement: "safe", insideHazard: false, boundaryDistanceM: null };
  const distance = distanceToSafeGroundEdgeM(point, hazard);
  if (distance !== null && distance <= toleranceM) {
    return { placement: "border", insideHazard: true, boundaryDistanceM: distance };
  }
  return { placement: "danger", insideHazard: true, boundaryDistanceM: distance };
}

/**
 * Keeps the official points that are safe or on the safe-zone border. When the pack has no
 * hazard polygons the check cannot tell, so every official point is kept (as before this rule).
 */
export function autoAddedOfficialPoints<P extends { coordinates: LngLat }>(
  points: readonly P[],
  zones: readonly ZoneLike[] | undefined,
): P[] {
  return points.filter((p) => classifyOfficialPoint(p.coordinates, zones).placement !== "danger");
}

/**
 * True when a kept official point is inside the hazard but on its border. Such a point is shown
 * without the "inside hazard zone" warning, because Sean said border points are fine.
 */
export function isOfficialBorderPoint(point: LngLat, zones: readonly ZoneLike[] | undefined): boolean {
  return classifyOfficialPoint(point, zones).placement === "border";
}

/**
 * True when a CUSTOM point must be treated as inside the danger zone: strictly inside the hazard
 * and more than the 10 m border tolerance from safe ground. Sean (Dec 21, 2026 6:26 AM PT):
 * "Custom points on the border are also allowed", so a custom point outside the hazard or on its
 * border is treated as safe: no two-step warning, no reason dropdown, no inside-hazard warning,
 * and it may be picked by automatic GO NOW routing. Unknown zone data returns false here; callers
 * keep their existing "unknown is treated with care" behaviour.
 */
export function isDeepInsideDangerZone(point: LngLat, zones: readonly ZoneLike[] | undefined): boolean {
  return classifyOfficialPoint(point, zones).placement === "danger";
}

/** Same zones, taken from the map layer features (properties carry hazard / outsideHazard). */
export function zoneFeaturesAsZones(
  features: readonly { properties?: unknown; geometry?: unknown }[] | undefined,
): ZoneLike[] {
  return (features ?? []).map((f) => {
    const props = (f.properties ?? {}) as Record<string, unknown>;
    return {
      hazard: typeof props.hazard === "string" ? props.hazard : undefined,
      outsideHazard: props.outsideHazard === true,
      geometry: f.geometry as AreaGeometry,
    };
  });
}
