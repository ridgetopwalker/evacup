/**
 * Geo-scope enforcement. Every pack bounds, zone vertex, and point must fall
 * inside at least one publisher scope. A FIPS-only publisher is accepted only
 * when the pack declares matching FIPS codes; geometry still has to sit in a
 * bbox when the publisher lists one, so a stolen county key cannot publish
 * another state's map.
 */
import { isLngLat } from "@evacup/core";
import type { AreaGeometry, BBox, LngLat, PackManifest, SafePoint, ZoneSet } from "@evacup/core";
import type { PublisherCapability, PublisherRecord, PublisherScope } from "./types.js";
import { TrustError } from "./verify.js";

function pointInBBox(point: LngLat, bounds: BBox): boolean {
  return point[0] >= bounds[0] && point[0] <= bounds[2] && point[1] >= bounds[1] && point[1] <= bounds[3];
}

function boundsInside(inner: BBox, outer: BBox): boolean {
  return inner[0] >= outer[0] && inner[1] >= outer[1] && inner[2] <= outer[2] && inner[3] <= outer[3];
}

function geometryPoints(geometry: AreaGeometry): LngLat[] {
  const polygons = geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates;
  return polygons.flatMap((rings) => rings.flatMap((ring) => [...ring]));
}

function scopeContainsPoint(scope: PublisherScope, point: LngLat, fips: readonly string[] | undefined): boolean {
  if (scope.type === "bbox") return pointInBBox(point, scope.bounds);
  return Boolean(fips?.some((code) => scope.codes.includes(code)));
}

function scopeContainsBounds(scope: PublisherScope, bounds: BBox, fips: readonly string[] | undefined): boolean {
  if (scope.type === "bbox") return boundsInside(bounds, scope.bounds);
  return Boolean(fips?.some((code) => scope.codes.includes(code)));
}

export function assertCapability(publisher: PublisherRecord, capability: PublisherCapability): void {
  if (publisher.status !== "active") {
    throw new TrustError("publisher-inactive", "Publisher is not active");
  }
  if (!publisher.capabilities.includes(capability)) {
    throw new TrustError("capability", "Publisher lacks capability " + capability);
  }
}

export function assertGeometryInScope(
  publisher: PublisherRecord,
  input: {
    bounds?: BBox;
    points?: readonly LngLat[];
    zones?: ZoneSet;
    fips?: readonly string[];
  },
): void {
  const points: LngLat[] = [...(input.points ?? [])];
  if (input.zones) {
    for (const zone of input.zones.zones) points.push(...geometryPoints(zone.geometry));
  }
  if (input.bounds) {
    const inside = publisher.scopes.some((scope) => scopeContainsBounds(scope, input.bounds!, input.fips));
    if (!inside) throw new TrustError("out-of-scope", "Pack bounds are outside the publisher scope");
  }
  for (const point of points) {
    if (!isLngLat(point)) throw new TrustError("out-of-scope", "Geometry contains an invalid coordinate");
    const inside = publisher.scopes.some((scope) => scopeContainsPoint(scope, point, input.fips));
    if (!inside) throw new TrustError("out-of-scope", "Geometry is outside the publisher scope");
  }
}

export function packPoints(points: readonly SafePoint[]): LngLat[] {
  return points.map((point) => point.coordinates);
}

export function assertPackInScope(
  publisher: PublisherRecord, manifest: PackManifest, zones: ZoneSet, points: readonly SafePoint[],
  fips?: readonly string[],
): void {
  assertCapability(publisher, "pack");
  if (manifest.publisherId && manifest.publisherId !== publisher.publisherId) {
    throw new TrustError("publisher-mismatch", "Manifest publisherId does not match the directory entry");
  }
  assertGeometryInScope(publisher, {
    bounds: manifest.bounds, points: packPoints(points), zones, fips,
  });
}
