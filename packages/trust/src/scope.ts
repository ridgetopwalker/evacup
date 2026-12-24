/**
 * Geo-scope enforcement. A FIPS code is an identity check only: it never
 * authorizes coordinates. Every pack bound, zone vertex, and point must fall
 * inside one publisher bounding box, and the whole geometry must fit in that
 * same box so a polygon cannot span two disconnected authorized regions.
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

function bboxScopes(publisher: PublisherRecord): BBox[] {
  return publisher.scopes.filter((scope): scope is Extract<PublisherScope, { type: "bbox" }> => scope.type === "bbox")
    .map((scope) => scope.bounds);
}

function fipsScopes(publisher: PublisherRecord): string[] {
  return publisher.scopes.flatMap((scope) => scope.type === "fips" ? [...scope.codes] : []);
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
  const boxes = bboxScopes(publisher);
  if (boxes.length === 0) {
    throw new TrustError("out-of-scope", "Publisher has no geographic bounding box");
  }
  const requiredFips = fipsScopes(publisher);
  if (requiredFips.length > 0 && !input.fips?.some((code) => requiredFips.includes(code))) {
    throw new TrustError("out-of-scope", "Pack FIPS codes do not match the publisher scope");
  }

  const points: LngLat[] = [...(input.points ?? [])];
  if (input.zones) {
    for (const zone of input.zones.zones) points.push(...geometryPoints(zone.geometry));
  }
  for (const point of points) {
    if (!isLngLat(point)) throw new TrustError("out-of-scope", "Geometry contains an invalid coordinate");
  }

  const fits = boxes.some((box) => {
    if (input.bounds && !boundsInside(input.bounds, box)) return false;
    return points.every((point) => pointInBBox(point, box));
  });
  if (!fits) throw new TrustError("out-of-scope", "Geometry is outside the publisher scope");
}

export function packPoints(points: readonly SafePoint[]): LngLat[] {
  return points.map((point) => point.coordinates);
}

/** Authorization covers every pack zone geometry, including optional flood-zones.json. */
export function authorizationZones(zones: ZoneSet, floodZones?: ZoneSet): ZoneSet {
  if (!floodZones?.zones.length) return zones;
  return { zones: [...zones.zones, ...floodZones.zones] };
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
