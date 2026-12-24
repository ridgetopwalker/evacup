/**
 * 10 m official-point border rule used after overlay merge. Official points more
 * than 10 m inside a tsunami hazard polygon are rejected; points on the border
 * (within 10 m of safe ground) stay. This matches the web, Android, and iOS
 * load-time filter so an overlay cannot add a deep-inside official point.
 */
import { pointInPolygon } from "../geo/index.js";
import type { AreaGeometry, LngLat, ZoneSet } from "../types.js";

export const OFFICIAL_POINT_BORDER_TOLERANCE_M = 10;
const EDGE_PROBE_M = 0.5;
const METERS_PER_DEGREE_LAT = 110_946;
const METERS_PER_DEGREE_LNG_EQUATOR = 111_319.49;

type ZoneLike = { hazard?: string; outsideHazard?: boolean; geometry: AreaGeometry };

function polygonsOf(geometry: AreaGeometry): readonly (readonly (readonly LngLat[])[])[] {
  return geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates;
}

function hazardZonesOf(zones: readonly ZoneLike[] | undefined): ZoneLike[] {
  return (zones ?? []).filter((zone) => {
    if (zone.outsideHazard === true) return false;
    if (zone.hazard !== undefined && zone.hazard !== "tsunami") return false;
    const type = zone.geometry?.type;
    return type === "Polygon" || type === "MultiPolygon";
  });
}

function coveredByAny(point: LngLat, zones: readonly ZoneLike[]): boolean {
  for (const zone of zones) {
    try {
      if (pointInPolygon(point, zone.geometry)) return true;
    } catch {
      // An unreadable polygon cannot cover the point.
    }
  }
  return false;
}

function distanceToSafeGroundEdgeM(point: LngLat, hazard: readonly ZoneLike[]): number | null {
  const [lng0, lat0] = point;
  const mx = METERS_PER_DEGREE_LNG_EQUATOR * Math.cos((lat0 * Math.PI) / 180);
  const my = METERS_PER_DEGREE_LAT;
  const toXY = (coord: LngLat): [number, number] => [(coord[0] - lng0) * mx, (coord[1] - lat0) * my];
  const toLngLat = (x: number, y: number): LngLat => [lng0 + x / mx, lat0 + y / my];
  const edges: { ax: number; ay: number; bx: number; by: number; d: number }[] = [];
  for (const zone of hazard) {
    for (const poly of polygonsOf(zone.geometry)) {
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
  for (const edge of edges) {
    if (edge.d >= best) break;
    const dx = edge.bx - edge.ax;
    const dy = edge.by - edge.ay;
    const len = Math.hypot(dx, dy);
    const cx = (edge.ax + edge.bx) / 2;
    const cy = (edge.ay + edge.by) / 2;
    const nx = (-dy / len) * EDGE_PROBE_M;
    const ny = (dx / len) * EDGE_PROBE_M;
    const sideA = coveredByAny(toLngLat(cx + nx, cy + ny), hazard);
    const sideB = coveredByAny(toLngLat(cx - nx, cy - ny), hazard);
    if (sideA && sideB) continue;
    best = edge.d;
  }
  return Number.isFinite(best) ? best : null;
}

export type OfficialPointPlacement = "safe" | "border" | "danger" | "unknown";

export function classifyOfficialPoint(
  point: LngLat, zones: readonly ZoneLike[] | ZoneSet["zones"] | undefined,
  toleranceM = OFFICIAL_POINT_BORDER_TOLERANCE_M,
): OfficialPointPlacement {
  const hazard = hazardZonesOf(zones);
  if (!hazard.length) return "unknown";
  if (!coveredByAny(point, hazard)) return "safe";
  const distance = distanceToSafeGroundEdgeM(point, hazard);
  if (distance !== null && distance <= toleranceM) return "border";
  return "danger";
}
