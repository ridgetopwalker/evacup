import { haversineDistance, pointInPolygon } from "./geo/index.js";
import { unwrapPath } from "./geo/path.js";
import type { AreaGeometry, LinearRing, LngLat, Polygon } from "./types.js";
import { isFiniteNumber, isLngLat, isRecord } from "./validation.js";

export const AREA_RADIUS_M = 24_140.16;
export const AREA_HYSTERESIS_M = 804.672;
export const AREA_NAMES_PATH = "area-names.json";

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

function isRounded(value: number): boolean {
  return Number(value.toFixed(6)) === value;
}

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

function turn(a: LngLat, b: LngLat, c: LngLat): number {
  return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
}

function segmentsMeet(a: LngLat, b: LngLat, c: LngLat, d: LngLat): boolean {
  for (const axis of [0, 1] as const) {
    if (Math.max(a[axis], b[axis]) < Math.min(c[axis], d[axis])
      || Math.max(c[axis], d[axis]) < Math.min(a[axis], b[axis])) return false;
  }
  return turn(a, b, c) * turn(a, b, d) <= 0 && turn(c, d, a) * turn(c, d, b) <= 0;
}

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
    for (let j = i + 2; j < end; j++) {
      if (i === 0 && j === end - 1) continue;
      if (segmentsMeet(a, b, ring[j], ring[j + 1])) return false;
    }
  }
  return area !== 0;
}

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

function isCounty(value: unknown): value is AreaNameCounty {
  return isRecord(value) && hasFields(value, ["geoid", "name", "state", "geometry"])
    && isNamedFeature(value, /^\d{5}$/) && isAreaNameGeometry(value.geometry);
}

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
  for (const place of data.places) {
    const distanceM = haversineDistance(point, [place.lon, place.lat]);
    const candidate = { place, distanceM };
    if (previous?.kind === "town" && previous.id === place.geoid) previousTown = candidate;
    if (distanceM <= AREA_RADIUS_M + distanceEpsilonM) nearestM = Math.min(nearestM, distanceM);
    if (distanceM <= cutoffM + distanceEpsilonM) candidates.push(candidate);
  }
  if (previousTown && previousTown.distanceM <= AREA_RADIUS_M + AREA_HYSTERESIS_M + distanceEpsilonM
    && previousTown.distanceM <= nearestM + AREA_HYSTERESIS_M + distanceEpsilonM) {
    return { ...featureResult("town", previousTown.place), distanceM: previousTown.distanceM };
  }
  let best: typeof previousTown;
  for (const candidate of candidates) {
    if (candidate.distanceM - nearestM <= tieM + distanceEpsilonM
      && (!best || comparePlaces(candidate.place, best.place) < 0)) best = candidate;
  }
  if (best) return { ...featureResult("town", best.place), distanceM: best.distanceM };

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
