import { pointInPolygon } from "@evacup/core";
import type { AreaGeometry, BBox, CapAlert, LngLat } from "@evacup/core";
import type { AlertFeed } from "./alert-feeds.js";

// Proposed M1 pack bounds (W, S, E, N). Align with the final T3 pack.
const seasideBounds: BBox = [-123.98, 45.94, -123.85, 46.05];
const [west, south, east, north] = seasideBounds;
const corners: readonly LngLat[] = [[west, south], [east, south], [east, north], [west, north]];

function segmentIntersectsBox(from: LngLat, to: LngLat): boolean {
  // Clip against both bounding intervals. Use the nearest longitude frame for a dateline crossing.
  const difference = to[0] - from[0];
  const dx = Math.abs(difference) <= 180 ? difference : difference - Math.sign(difference) * 360;
  const dy = to[1] - from[1];
  const longitude = from[0] + Math.round(((west + east) / 2 - from[0]) / 360) * 360;
  let start = 0;
  let end = 1;
  for (const [origin, delta, min, max] of [[longitude, dx, west, east], [from[1], dy, south, north]]) {
    if (delta === 0) {
      if (origin < min || origin > max) return false;
      continue;
    }
    const first = (min - origin) / delta;
    const last = (max - origin) / delta;
    start = Math.max(start, Math.min(first, last));
    end = Math.min(end, Math.max(first, last));
    if (start > end) return false;
  }
  return true;
}

function intersectsSeaside(geometry: AreaGeometry): boolean {
  const polygons = geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates;
  return polygons.some((polygon) => polygon.some(
    (ring) => ring.some((point, index) => index > 0 && segmentIntersectsBox(ring[index - 1], point)),
  )) || corners.some((corner) => pointInPolygon(corner, geometry));
}

// Match explicit coastal segment names in NTWC areaDesc, not the earthquake epicenter or bulletin prose.
const ntwcSeasideSegment = /\b(?:Clatsop County|north(?:ern)? Oregon coast|Seaside\s*,\s*(?:Oregon|OR))\b/i;
const ntwcOregonCoast = /(?:^|;)\s*(?:Oregon coast|coastal Oregon)\s*(?:;|$)/i;
const oregonCaliforniaBorder = /\bOregon\s*\/\s*(?:California|Cal\.?)\s+border\b/i;
const oregonWashingtonBorder = /\bOregon\s*\/\s*(?:Washington|Wash\.?)\s+border\b/i;

function matchesNtwcSegment(area: string): boolean {
  return ntwcSeasideSegment.test(area) || ntwcOregonCoast.test(area)
    || area.split(";").some((segment) =>
      oregonCaliforniaBorder.test(segment) && oregonWashingtonBorder.test(segment));
}

export function filterAlertArea(alert: CapAlert, feed: AlertFeed, zones: ReadonlySet<string>): CapAlert {
  const hasPolygon = alert.info.some((info) => info.areas.some((area) => area.polygons.length > 0));
  return {
    ...alert,
    info: alert.info.filter((info) => info.areas.some((area) => hasPolygon
      ? area.polygons.some(intersectsSeaside)
      : area.geocodes.some((code) => zones.has(code.value.toUpperCase()))
        || (feed === "ntwc" && matchesNtwcSegment(area.areaDesc)))),
  };
}
