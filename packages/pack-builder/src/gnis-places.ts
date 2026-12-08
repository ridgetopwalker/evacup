/**
 * Reads populated-place names from GNIS (USGS Geographic Names Information
 * System) pipe-delimited state files, to fill in small communities that the
 * Census place list lacks.
 */
import { haversineDistance, isLngLat } from "@evacup/core";
import type { AreaNamePlace } from "@evacup/core";

const columns = ["feature_id", "feature_name", "feature_class", "state_name", "prim_lat_dec", "prim_long_dec"];
const decimal = /^[+-]?\d+(?:\.\d+)?$/;
// Places with the same normalized name in the same state within 8 km are treated as duplicates.
const duplicateDistanceM = 8_000;

/**
 * Keeps only "Populated Place" rows that are not marked "(historical)". Rows with
 * malformed coordinates, or a latitude or longitude of exactly 0 (a common
 * stand-in for "missing"), are skipped. Rows with the wrong field count or a bad
 * ID, name, or state fail the build.
 */
export function readGnisPlaces(bytes: Buffer, path: string): AreaNamePlace[] {
  let text: string;
  try {
    // TextDecoder consumes the UTF-8 BOM.
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new Error("Invalid GNIS UTF-8: " + path);
  }
  const lines = text.trimEnd().split(/\r?\n/);
  const header = lines[0].split("|");
  const indexes = columns.map((column) => header.indexOf(column));
  if (new Set(header).size !== header.length || indexes.includes(-1)) {
    throw new Error("Invalid GNIS header: " + path);
  }
  const places: AreaNamePlace[] = [];
  for (let index = 1; index < lines.length; index++) {
    const fields = lines[index].split("|");
    const [id, name, kind, state, rawLat, rawLon] = indexes.map((column) => fields[column]?.trim());
    if (fields.length !== header.length) throw new Error(`Invalid GNIS row ${index + 1}: ${path}`);
    if (kind !== "Populated Place" || /\(historical\)/i.test(name)) continue;
    const lat = Number(rawLat);
    const lon = Number(rawLon);
    if (!decimal.test(rawLat) || !decimal.test(rawLon) || !isLngLat([lon, lat]) || lat === 0 || lon === 0) continue;
    if (!/^[1-9]\d*$/.test(id) || !name || !state) throw new Error(`Invalid GNIS row ${index + 1}: ${path}`);
    places.push({ geoid: "gnis:" + id, name, state, kind: "populated place", lat, lon, source: "gnis" });
  }
  return places;
}

/**
 * Duplicate-matching key: state plus the name lowercased, without punctuation,
 * with spaces collapsed, and with one trailing "s" removed.
 */
function nameKey({ name, state }: AreaNamePlace): string {
  const normalized = name.toLowerCase().replace(/\p{P}/gu, "").trim().replace(/\s+/g, " ").replace(/s$/, "");
  return JSON.stringify([state, normalized]);
}

function addPlace(index: Map<string, AreaNamePlace[]>, key: string, place: AreaNamePlace): void {
  const entries = index.get(key);
  if (entries) entries.push(place);
  else index.set(key, [place]);
}

/** Census wins by same-state normalized name within 8 km. Then retain GNIS points in ascending numeric ID order. */
export function dedupeGnisPlaces(candidates: AreaNamePlace[], census: readonly AreaNamePlace[]): AreaNamePlace[] {
  const byId = new Map<string, AreaNamePlace>();
  for (const place of candidates) {
    const existing = byId.get(place.geoid);
    if (existing && (existing.name !== place.name || existing.state !== place.state
      || existing.lat !== place.lat || existing.lon !== place.lon)) {
      throw new Error("Conflicting GNIS rows for " + place.geoid);
    }
    byId.set(place.geoid, place);
  }
  // IDs are positive digit strings, so length then text orders them numerically.
  const sorted = [...byId.values()].sort((a, b) =>
    a.geoid.length - b.geoid.length || (a.geoid < b.geoid ? -1 : Number(a.geoid > b.geoid)));
  const names = new Map<string, AreaNamePlace[]>();
  for (const place of census) addPlace(names, nameKey(place), place);
  const retained: AreaNamePlace[] = [];
  for (const place of sorted) {
    const key = nameKey(place);
    if (names.get(key)?.some(({ lat, lon }) =>
      haversineDistance([lon, lat], [place.lon, place.lat]) <= duplicateDistanceM)) continue;
    retained.push(place);
    addPlace(names, key, place);
  }
  return retained;
}
