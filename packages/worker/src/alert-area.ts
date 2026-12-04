import { pointInPolygon } from "@evacup/core";
import type { AreaGeometry, BBox, CapAlert, LngLat } from "@evacup/core";
import type { AlertFeed } from "./alert-feeds.js";

import type { AlertRegion } from "./alert-regions.js";

function segmentIntersectsBox(from: LngLat, to: LngLat, [west, south, east, north]: BBox): boolean {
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

function intersectsBox(geometry: AreaGeometry, bounds: BBox): boolean {
  const [west, south, east, north] = bounds;
  const corners: readonly LngLat[] = [[west, south], [east, south], [east, north], [west, north]];
  const polygons = geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates;
  return polygons.some((polygon) => polygon.some(
    (ring) => ring.some((point, index) => index > 0 && segmentIntersectsBox(ring[index - 1], point, bounds)),
  )) || corners.some((corner) => pointInPolygon(corner, geometry));
}

export function filterAlertArea(alert: CapAlert, feed: AlertFeed, region: AlertRegion): CapAlert {
  return {
    ...alert,
    info: alert.info.filter((info) => info.areas.some((area) => area.polygons.length > 0
      ? area.polygons.some((geometry) => intersectsBox(geometry, region.bounds))
      : area.geocodes.some((code) => region.alertZones.has(code.value.toUpperCase()))
        || (feed === "ntwc" && area.areaDesc.split(";").some((segment) =>
          region.ntwcSegments.some((group) => group.every((pattern) => pattern.test(segment))))))),
  };
}
