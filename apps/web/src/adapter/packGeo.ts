import type { LngLat, PackManifest } from "@evacup/core";

/** West, south, east, north — same order as PackManifest.bounds. */
export type PackBounds = readonly [west: number, south: number, east: number, north: number];

export function isPackBounds(value: unknown): value is PackBounds {
  return (
    Array.isArray(value) &&
    value.length === 4 &&
    value.every((n) => typeof n === "number" && Number.isFinite(n)) &&
    value[0] < value[2] &&
    value[1] < value[3]
  );
}

export function centerOfBounds(bounds: PackBounds): LngLat {
  return [(bounds[0] + bounds[2]) / 2, (bounds[1] + bounds[3]) / 2];
}

/** Expand a bounding box to include [lng, lat]. */
export function includeCoordinate(bounds: PackBounds | undefined, lng: number, lat: number): PackBounds {
  if (!bounds) return [lng, lat, lng, lat];
  return [
    Math.min(bounds[0], lng),
    Math.min(bounds[1], lat),
    Math.max(bounds[2], lng),
    Math.max(bounds[3], lat),
  ];
}

function walkCoords(value: unknown, visit: (lng: number, lat: number) => void): void {
  if (!Array.isArray(value) || value.length === 0) return;
  if (typeof value[0] === "number" && typeof value[1] === "number") {
    visit(value[0], value[1]);
    return;
  }
  for (const item of value) walkCoords(item, visit);
}

/** Collect a bounding box from GeoJSON-like coordinates, nodes, or [lng, lat] pairs. */
export function boundsFromCoordinates(values: Iterable<unknown>): PackBounds | undefined {
  let bounds: PackBounds | undefined;
  const visit = (lng: number, lat: number) => {
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) return;
    bounds = includeCoordinate(bounds, lng, lat);
  };
  for (const value of values) {
    if (Array.isArray(value) && typeof value[0] === "number" && typeof value[1] === "number") {
      visit(value[0], value[1]);
      continue;
    }
    if (value && typeof value === "object" && "coordinates" in value) {
      walkCoords((value as { coordinates: unknown }).coordinates, visit);
      continue;
    }
    walkCoords(value, visit);
  }
  if (!bounds) return undefined;
  if (bounds[0] === bounds[2] || bounds[1] === bounds[3]) {
    const pad = 0.001;
    return [bounds[0] - pad, bounds[1] - pad, bounds[2] + pad, bounds[3] + pad];
  }
  return bounds;
}

/**
 * View bounds for a pack: manifest.bounds when present, otherwise a box computed
 * from pack geometry. No region-specific fallback.
 */
export function packViewBounds(manifest: Pick<PackManifest, "bounds">, fallbackCoords?: Iterable<unknown>): PackBounds | undefined {
  if (isPackBounds(manifest.bounds)) return manifest.bounds;
  return fallbackCoords ? boundsFromCoordinates(fallbackCoords) : undefined;
}
