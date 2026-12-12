/**
 * Builds area-names.json: place names and county outlines near the pack, used
 * to label a position offline (for example "near Town, County").
 * Places come from the Census Gazetteer, with GNIS communities added when
 * supplied; counties come from the Census county shapefile, simplified.
 */
import { AREA_RADIUS_M, boundingBox, haversineDistance, isAreaNameGeometry, parseAreaNames, pointInPolygon } from "@evacup/core";
import type { AreaGeometry, AreaNameCounty, AreaNames, BBox, LinearRing, LngLat } from "@evacup/core";
import { censusState, readGazetteer } from "./census-places.js";
import { readCountyShapefile } from "./census-shapefile.js";
import { areaTouchesBounds, insideBounds, signedArea } from "./geometry.js";
import { dedupeGnisPlaces, readGnisPlaces } from "./gnis-places.js";
import { censusLicense } from "./licenses.js";

// The tolerance of 0.002 latitude degrees is about 220 m. Longitude distances
// are scaled at the county's midpoint latitude. Slivers are smaller than a
// tolerance-sized triangle in those same units.
const tolerance = 0.002;
const sliverArea = tolerance * tolerance / 2;
const radians = Math.PI / 180;

/** Rounds to 6 decimal places (about 0.1 m); `|| 0` turns -0 into 0. */
function round(value: number): number {
  return Number(value.toFixed(6)) || 0;
}

function geoidOrder(a: { geoid: string }, b: { geoid: string }): number {
  return a.geoid < b.geoid ? -1 : Number(a.geoid > b.geoid);
}

/** Minimizes great-circle distance over the unexpanded pack rectangle. */
export function distanceToPackBounds(point: LngLat, bounds: BBox): number {
  if (insideBounds(point, bounds)) return 0;
  const [west, south, east, north] = bounds;
  const [lon, lat] = point;
  // At any latitude the best longitude maximizes cos(delta longitude).
  const lonCos = (x: number) => Math.cos((x - lon) * radians);
  const x = lon >= west && lon <= east ? lon : lonCos(west) >= lonCos(east) ? west : east;
  // On that meridian the maximum dot product is at a latitude endpoint
  // or at the stationary maximum of A*cos(lat) + B*sin(lat).
  const stationary = Math.atan2(Math.sin(lat * radians), Math.cos(lat * radians) * lonCos(x)) / radians;
  if (stationary >= south && stationary <= north) return haversineDistance(point, [x, stationary]);
  return Math.min(haversineDistance(point, [x, south]), haversineDistance(point, [x, north]));
}

function countyIntersects(geometry: AreaGeometry, bounds: BBox): boolean {
  const [west, south, east, north] = bounds;
  const [left, bottom, right, top] = boundingBox(geometry)!;
  return left <= east && right >= west && bottom <= north && top >= south
    && (areaTouchesBounds(geometry, bounds) || pointInPolygon([west, south], geometry));
}

/** Squared distance from a point to segment a–b in locally scaled degree units. */
function squaredSegmentDistance(point: LngLat, a: LngLat, b: LngLat, longitudeScale: number): number {
  const dx = (b[0] - a[0]) * longitudeScale;
  const dy = b[1] - a[1];
  const x = (point[0] - a[0]) * longitudeScale;
  const y = point[1] - a[1];
  const length = dx * dx + dy * dy;
  const fraction = length === 0 ? 0 : Math.max(0, Math.min(1, (x * dx + y * dy) / length));
  return (x - fraction * dx) ** 2 + (y - fraction * dy) ** 2;
}

/**
 * Douglas–Peucker simplification of a closed ring. Because the first and last
 * points are the same, the ring is first split at the point farthest from the
 * start; each half is then simplified, keeping points more than `epsilon` from
 * the chord. Uses an explicit stack instead of recursion. If fewer than four
 * points would remain, the ring is returned unchanged.
 */
function simplifyRing(ring: LinearRing, epsilon: number, longitudeScale: number): LinearRing {
  const last = ring.length - 1;
  const anchor = ring[0];
  let split = 1;
  for (let i = 2; i < last; i++) {
    if (squaredSegmentDistance(ring[i], anchor, anchor, longitudeScale)
      > squaredSegmentDistance(ring[split], anchor, anchor, longitudeScale)) split = i;
  }
  const kept = new Set([0, split, last]);
  const pending: [number, number][] = [[0, split], [split, last]];
  while (pending.length) {
    const [start, end] = pending.pop()!;
    let farthest = 0;
    let max = epsilon ** 2;
    for (let i = start + 1; i < end; i++) {
      const distance = squaredSegmentDistance(ring[i], ring[start], ring[end], longitudeScale);
      if (distance > max) {
        max = distance;
        farthest = i;
      }
    }
    if (farthest) {
      kept.add(farthest);
      pending.push([start, farthest], [farthest, end]);
    }
  }
  return kept.size >= 4 ? ring.filter((_, index) => kept.has(index)) : ring;
}

/** Rounds every position and drops consecutive duplicates created by rounding. */
function quantize(ring: LinearRing): LinearRing {
  const closed: LngLat[] = [];
  for (const [lon, lat] of ring) {
    const point: LngLat = [round(lon), round(lat)];
    const previous = closed.at(-1);
    if (!previous || previous[0] !== point[0] || previous[1] !== point[1]) closed.push(point);
  }
  return closed;
}

/**
 * Simplifies one county for labeling. Sliver polygons and holes are dropped
 * (keeping the largest polygon if all are slivers). The tolerance is then halved
 * step by step, down to no simplification, until the result passes core's
 * area-name geometry check.
 */
function simplifyCounty(geometry: AreaGeometry, geoid: string): AreaGeometry {
  const [, south, , north] = boundingBox(geometry)!;
  const longitudeScale = Math.cos((south + north) * radians / 2);
  const polygons = geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates;
  const retained = polygons.filter(([shell]) => Math.abs(signedArea(shell)) * longitudeScale >= sliverArea);
  // Keep at least one exterior for each county that intersects the pack.
  const largest = polygons.reduce((a, b) => Math.abs(signedArea(a[0])) >= Math.abs(signedArea(b[0])) ? a : b);
  const filtered = (retained.length ? retained : [largest]).map(([shell, ...holes]) => [
    shell, ...holes.filter((hole) => Math.abs(signedArea(hole)) * longitudeScale >= sliverArea),
  ]);
  for (const epsilon of [tolerance, tolerance / 2, tolerance / 4, 0]) {
    const simplified = filtered.map((rings) => rings.map((ring) => quantize(epsilon ? simplifyRing(ring, epsilon, longitudeScale) : ring)));
    const result: AreaGeometry = simplified.length === 1 ? { type: "Polygon", coordinates: simplified[0] }
      : { type: "MultiPolygon", coordinates: simplified };
    if (isAreaNameGeometry(result)) return result;
  }
  throw new Error("Cannot simplify Census county GEOID " + geoid + " to valid label geometry");
}

/**
 * Keeps places within AREA_RADIUS_M (15 miles) of the pack bbox and counties
 * that overlap it. GNIS places that duplicate a Census place or an earlier GNIS
 * place are dropped. Output is sorted by GEOID so the same inputs always give the
 * same bytes.
 */
export function buildCensusAreaNames(
  [gazetteer, shp, dbf, shx]: readonly [Buffer, Buffer, Buffer, Buffer], bounds: BBox,
  gnis: readonly { path: string; bytes: Buffer }[] = [],
): AreaNames {
  const census = readGazetteer(gazetteer);
  const nearBounds = ({ lon, lat }: { lon: number; lat: number }) => distanceToPackBounds([lon, lat], bounds) <= AREA_RADIUS_M;
  const places = census.filter(nearBounds).map((place) => ({
    ...place, lat: round(place.lat), lon: round(place.lon), ...(gnis.length ? { source: "census" as const } : {}),
  }));
  const gnisPlaces = gnis.flatMap(({ path, bytes }) => readGnisPlaces(bytes, path)).filter(nearBounds);
  if (gnisPlaces.length) places.push(...dedupeGnisPlaces(gnisPlaces, census));
  places.sort(geoidOrder);
  const counties: AreaNameCounty[] = [];
  const seen = new Set<string>();
  for (const { attributes, geometry } of readCountyShapefile(shp, dbf, shx)) {
    const { GEOID: geoid, STATEFP, COUNTYFP, NAMELSAD: name, STUSPS } = attributes;
    if (!/^\d{5}$/.test(geoid) || geoid !== STATEFP + COUNTYFP || seen.has(geoid)) {
      throw new Error("Invalid or duplicate Census county GEOID " + geoid);
    }
    seen.add(geoid);
    const state = censusState(STUSPS, STATEFP);
    if (countyIntersects(geometry, bounds)) counties.push({ geoid, name, state, geometry: simplifyCounty(geometry, geoid) });
  }
  counties.sort(geoidOrder);
  const data = parseAreaNames({
    schemaVersion: 1,
    source: {
      id: "us-census-2024", gazetteer: "2024_Gaz_place_national", counties: "cb_2024_us_county_500k",
      attribution: censusLicense.attribution,
    },
    radiusMi: 15, places, counties,
  });
  if (!data) throw new Error("Place and county data did not produce a valid area-names.json");
  return data;
}
