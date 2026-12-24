/**
 * Place labels for the map header (e.g. "Town, ST"): picks a nearby town name,
 * else the county, else the pack's region name, from an optional
 * area-names.json file in the pack.
 *
 * Labels are display only. They never feed zone status, routing, or alert
 * decisions, and the lookup runs on-device with no position sent anywhere.
 * Sources: U.S. Census place points and county shapes, and USGS GNIS (the
 * Geographic Names Information System) populated places.
 */
import { haversineDistance, pointInPolygon } from "./geo/index.js";
import { unwrapPath } from "./geo/path.js";
import type { AreaGeometry, LinearRing, LngLat, Polygon } from "./types.js";
import { isFiniteNumber, isLngLat, isRecord } from "./validation.js";

// 15 miles in meters (15 x 1609.344): the maximum distance for a town label.
export const AREA_RADIUS_M = 24_140.16;
// 0.5 mile in meters. Hysteresis band so the label does not flip back and forth
// when the user moves along a line roughly equidistant from two towns.
export const AREA_HYSTERESIS_M = 804.672;
export const AREA_NAMES_PATH = "area-names.json";

/**
 * County GEOIDs in `area-names.json` are 5-digit Census FIPS codes. Publisher
 * FIPS scopes use those same codes as an identity check; they never authorize
 * coordinates by themselves.
 */
export function packFipsCodes(areaNames: AreaNames | undefined): string[] {
  if (!areaNames) return [];
  return [...new Set(areaNames.counties.map((county) => county.geoid))];
}

// Towns within 1 cm of the nearest distance count as tied and are ordered by name, state, then ID.
const tieM = 0.01;
// A nanometre absorbs floating-point roundoff at inclusive metre cutoffs.
const distanceEpsilonM = 1e-9;

export interface AreaNameSource {
  readonly id: string;
  readonly gazetteer: string;
  readonly counties: string;
  readonly attribution: string;
}

interface NamedFeature {
  readonly geoid: string;
  readonly name: string;
  readonly state: string;
}

export interface AreaNamePlace extends NamedFeature {
  readonly kind: string;
  readonly source?: "census" | "gnis";
  readonly lat: number;
  readonly lon: number;
}

export interface AreaNameCounty extends NamedFeature {
  readonly geometry: AreaGeometry;
}

export interface AreaNames {
  readonly schemaVersion: 1;
  readonly source: AreaNameSource;
  readonly radiusMi: number;
  readonly places: readonly AreaNamePlace[];
  readonly counties: readonly AreaNameCounty[];
}

export interface AreaNameResult {
  readonly kind: "town" | "county" | "region";
  readonly id?: string;
  readonly name: string;
  readonly state?: string;
  readonly display: string;
  readonly distanceM?: number;
}

export interface NameAreaOptions {
  readonly previous?: Pick<AreaNameResult, "kind" | "id">;
}

/** True when the object has exactly these keys: no missing and no extra fields (strict schema). */
function hasFields(value: Record<string, unknown>, fields: readonly string[]): boolean {
  return Object.keys(value).length === fields.length && fields.every((key) => Object.hasOwn(value, key));
}

function nonempty(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isSource(value: unknown): value is AreaNameSource {
  const fields = ["id", "gazetteer", "counties", "attribution"];
  return isRecord(value) && hasFields(value, fields) && fields.every((key) => nonempty(value[key]));
}

function isNamedFeature(value: Record<string, unknown>, geoidPattern: RegExp): boolean {
  return typeof value.geoid === "string" && geoidPattern.test(value.geoid)
    && nonempty(value.name) && nonempty(value.state);
}

/** True when the number has at most six decimal places, the precision of Census coordinates. */
function isRounded(value: number): boolean {
  return Number(value.toFixed(6)) === value;
}

/**
 * A town point. GNIS entries use "gnis:<id>" IDs, must be populated places, and
 * may not sit at exactly 0 (a common placeholder for a missing coordinate).
 * Census entries use 7-digit place GEOIDs and six-decimal coordinates.
 */
function isPlace(value: unknown): value is AreaNamePlace {
  if (!isRecord(value)) return false;
  const fields = ["geoid", "name", "state", "kind", "lat", "lon"];
  const hasSource = Object.hasOwn(value, "source");
  if (hasSource) fields.push("source");
  const point = [value.lon, value.lat];
  if (!hasFields(value, fields) || !isLngLat(point)) return false;
  if (hasSource && value.source === "gnis") {
    return isNamedFeature(value, /^gnis:[1-9]\d*$/) && value.kind === "populated place" && point.every((n) => n !== 0);
  }
  return (!hasSource || value.source === "census") && isNamedFeature(value, /^\d{7}$/)
    && nonempty(value.kind) && point.every(isRounded);
}

/** Cross product sign: positive if a->b->c turns left, negative if right, 0 if collinear. */
function turn(a: LngLat, b: LngLat, c: LngLat): number {
  return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
}

/**
 * True when segments a-b and c-d touch or cross (shared endpoints and
 * collinear overlap count). A bounding-box overlap test runs first, then the
 * orientation test: each segment's endpoints must not lie strictly on the same
 * side of the other segment.
 */
function segmentsMeet(a: LngLat, b: LngLat, c: LngLat, d: LngLat): boolean {
  for (const axis of [0, 1] as const) {
    if (Math.max(a[axis], b[axis]) < Math.min(c[axis], d[axis])
      || Math.max(c[axis], d[axis]) < Math.min(a[axis], b[axis])) return false;
  }
  return turn(a, b, c) * turn(a, b, d) <= 0 && turn(c, d, a) * turn(c, d, b) <= 0;
}

/**
 * True when a closed ring does not touch itself: no repeated consecutive
 * vertices, no spike that doubles straight back, no two non-adjacent edges
 * meeting, and non-zero area (shoelace sum). This is O(n^2), acceptable for
 * the simplified county outlines in a pack.
 */
function simpleRing(ring: readonly LngLat[]): boolean {
  const end = ring.length - 1;
  let area = 0;
  for (let i = 0; i < end; i++) {
    const a = ring[i];
    const b = ring[i + 1];
    if (a[0] === b[0] && a[1] === b[1]) return false;
    const c = ring[(i + 2) % end];
    if (turn(a, b, c) === 0 && (b[0] - a[0]) * (c[0] - b[0]) + (b[1] - a[1]) * (c[1] - b[1]) < 0) {
      return false;
    }
    area += turn(ring[0], a, b);
    // Compare edge i with every later non-adjacent edge. The first and last edges
    // share the closing vertex, so that pair is skipped.
    for (let j = i + 2; j < end; j++) {
      if (i === 0 && j === end - 1) continue;
      if (segmentsMeet(a, b, ring[j], ring[j + 1])) return false;
    }
  }
  return area !== 0;
}

/**
 * Polygon rules: every ring is simple; each hole starts inside the outer ring;
 * holes do not nest inside each other; and no hole edge touches the outer ring
 * or another hole.
 */
function validPolygon([outer, ...holes]: Polygon["coordinates"]): boolean {
  const unwrapped = [outer, ...holes].map((ring) => {
    const path = unwrapPath(ring);
    // Compare holes and their shell in the same longitude frame.
    const shift = 360 * Math.round((outer[0][0] - path[0][0]) / 360);
    return ring.map(([lon, lat], index): LngLat => [lon + 360 * Math.round((path[index][0] - lon) / 360) + shift, lat]);
  });
  if (!unwrapped.every(simpleRing)) return false;
  return holes.every((hole, index) => {
    if (!pointInPolygon(hole[0], { type: "Polygon", coordinates: [outer] })) return false;
    if (holes.slice(0, index).some((other) =>
      pointInPolygon(hole[0], { type: "Polygon", coordinates: [other] })
      || pointInPolygon(other[0], { type: "Polygon", coordinates: [hole] }))) return false;
    const path = unwrapped[index + 1];
    return unwrapped.slice(0, index + 1).every((other) =>
      !path.slice(1).some((b, i) => other.slice(1).some((d, j) => segmentsMeet(path[i], b, other[j], d))));
  });
}

/** A closed ring of at least four six-decimal positions. */
function isRing(value: unknown): value is LinearRing {
  if (!Array.isArray(value) || value.length < 4
    || !Array.from(value).every((point) => isLngLat(point) && point.every(isRounded))) return false;
  const first = value[0];
  const last = value[value.length - 1];
  return first[0] === last[0] && first[1] === last[1];
}

function isPolygon(value: unknown): value is Polygon["coordinates"] {
  return Array.isArray(value) && value.length > 0 && Array.from(value).every(isRing) && validPolygon(value);
}

/** Checks the geometry rules of the area labels schema. */
export function isAreaNameGeometry(value: unknown): value is AreaGeometry {
  if (!isRecord(value) || !hasFields(value, ["type", "coordinates"])) return false;
  if (value.type === "Polygon") return isPolygon(value.coordinates);
  return value.type === "MultiPolygon" && Array.isArray(value.coordinates) && value.coordinates.length > 0
    && Array.from(value.coordinates).every(isPolygon);
}

/** A county: 5-digit Census GEOID (state + county code), name, state, and valid geometry. */
function isCounty(value: unknown): value is AreaNameCounty {
  return isRecord(value) && hasFields(value, ["geoid", "name", "state", "geometry"])
    && isNamedFeature(value, /^\d{5}$/) && isAreaNameGeometry(value.geometry);
}

/** Strictly increasing IDs; this also rules out duplicates and makes "first match" mean "lowest GEOID". */
function inGeoidOrder(features: readonly NamedFeature[]): boolean {
  return features.every(({ geoid }, index) => index === 0 || features[index - 1].geoid < geoid);
}

/** Validates schema v1, including strictly increasing IDs and legacy six-decimal Census coordinates. */
export function parseAreaNames(value: unknown): AreaNames | null {
  if (!isRecord(value) || !hasFields(value, ["schemaVersion", "source", "radiusMi", "places", "counties"])
    || value.schemaVersion !== 1 || !isSource(value.source) || !isFiniteNumber(value.radiusMi) || value.radiusMi <= 0
    || !Array.isArray(value.places) || !Array.from(value.places).every(isPlace) || !inGeoidOrder(value.places)
    || !Array.isArray(value.counties) || !Array.from(value.counties).every(isCounty) || !inGeoidOrder(value.counties)) return null;
  return {
    schemaVersion: 1, source: value.source, radiusMi: value.radiusMi, places: value.places, counties: value.counties,
  };
}

/** Code-unit order, not locale order, so results are identical on every device. */
function compareText(a: string, b: string): number {
  if (a < b) return -1;
  return a === b ? 0 : 1;
}

function comparePlaces(a: AreaNamePlace, b: AreaNamePlace): number {
  return compareText(a.name, b.name) || compareText(a.state, b.state) || compareText(a.geoid, b.geoid);
}

function featureResult(kind: "town" | "county", { geoid, name, state }: NamedFeature): AreaNameResult {
  return { kind, id: geoid, name, state, display: name + ", " + state };
}

/**
 * Looks up a map area label locally, without transmitting a fix, and without
 * making any safety decision about zones, routes, or alerts. Uses the closest
 * Census representative point or GNIS primary point within 15 miles, across
 * any state or county line.
 * Ties are measured from the true minimum distance within the active cutoff,
 * with name, state, then ID compared by code unit. The serialized radius is
 * data provenance. The lookup uses the fixed 15-mile rule.
 *
 * A previous town can stay up to 15.5 miles away unless an eligible town is
 * more than 0.5 miles closer. A previous county or region blocks entry until
 * 14.5 miles and retains its label only in the band above 14.5 through 15 miles.
 * Previous counties are looked up by ID, with the ordinary fallback if absent.
 * If multiple county polygons contain the fix (including a shared boundary),
 * the lowest GEOID wins. An invalid fix or absent data returns the region.
 */
export function nameArea(
  point: LngLat, data: AreaNames | undefined, fallbackRegion: string, { previous }: NameAreaOptions = {},
): AreaNameResult {
  const region: AreaNameResult = { kind: "region", name: fallbackRegion, display: fallbackRegion };
  if (!data || !isLngLat(point)) return region;

  const cutoffM = previous && previous.kind !== "town" ? AREA_RADIUS_M - AREA_HYSTERESIS_M : AREA_RADIUS_M;
  let nearestM = Infinity;
  let previousTown: { place: AreaNamePlace; distanceM: number } | undefined;
  const candidates = [];
  // One pass over all towns: the nearest distance within 15 miles, the previous
  // town (if any) wherever it is, and the towns inside the active cutoff.
  for (const place of data.places) {
    const distanceM = haversineDistance(point, [place.lon, place.lat]);
    const candidate = { place, distanceM };
    if (previous?.kind === "town" && previous.id === place.geoid) previousTown = candidate;
    if (distanceM <= AREA_RADIUS_M + distanceEpsilonM) nearestM = Math.min(nearestM, distanceM);
    if (distanceM <= cutoffM + distanceEpsilonM) candidates.push(candidate);
  }
  // Keep the previous town while it is within 15.5 miles and no more than 0.5 mile
  // farther than the nearest town.
  if (previousTown && previousTown.distanceM <= AREA_RADIUS_M + AREA_HYSTERESIS_M + distanceEpsilonM
    && previousTown.distanceM <= nearestM + AREA_HYSTERESIS_M + distanceEpsilonM) {
    return { ...featureResult("town", previousTown.place), distanceM: previousTown.distanceM };
  }
  let best: typeof previousTown;
  // Among towns tied for nearest, choose by name, then state, then ID.
  for (const candidate of candidates) {
    if (candidate.distanceM - nearestM <= tieM + distanceEpsilonM
      && (!best || comparePlaces(candidate.place, best.place) < 0)) best = candidate;
  }
  if (best) return { ...featureResult("town", best.place), distanceM: best.distanceM };

  // A town exists between 14.5 and 15 miles but the previous label was a county or
  // region: keep that label instead of switching (the other half of the hysteresis band).
  if (nearestM !== Infinity) {
    if (previous?.kind === "region") return region;
    if (previous?.kind === "county") {
      const county = data.counties.find(({ geoid }) => geoid === previous.id);
      if (county) return featureResult("county", county);
    }
  }
  const county = data.counties.find(({ geometry }) => pointInPolygon(point, geometry));
  return county ? featureResult("county", county) : region;
}

/** Looks up a label with the previous result as the hysteresis reference. */
export function nameAreaStable(
  point: LngLat, data: AreaNames | undefined, fallbackRegion: string, previous: NameAreaOptions["previous"],
): AreaNameResult {
  return nameArea(point, data, fallbackRegion, { previous });
}
