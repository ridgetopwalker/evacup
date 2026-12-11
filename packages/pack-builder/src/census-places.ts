/**
 * Reads the Census Gazetteer place file: names and representative points for
 * cities, towns, and CDPs (census-designated places, unincorporated communities
 * the Census tracks).
 */
import type { AreaNamePlace } from "@evacup/core";
import { isLngLat, usStateByFips } from "@evacup/core";

/** Full state name for a FIPS code, checked against the USPS abbreviation. */
export function censusState(usps: string, fips: string): string {
  const state = usStateByFips(fips);
  if (!state || state.usps !== usps) throw new Error("Unknown or inconsistent Census state " + usps + "/" + fips);
  return state.name;
}

// Every LSAD in the pinned Gazetteer. 00 has no suffix in the code table.
const lsads = new Map<string, string>([
  ["00", ""], ["21", "borough"], ["25", "city"], ["35", "metro township"],
  ["37", "municipality"], ["43", "town"], ["47", "village"], ["53", "city and borough"],
  ["55", "comunidad"], ["57", "CDP"], ["62", "zona urbana"], ["CG", "consolidated government"],
  ["CN", "corporation"], ["MG", "metropolitan government"], ["UC", "urban county"], ["UG", "unified government"],
]);

/**
 * Removes the legal/statistical area suffix (LSAD) from a place name, for example
 * "Harbor city" -> "Harbor" with kind "city". The name must end with the suffix
 * its LSAD code implies.
 */
export function stripPlaceSuffix(name: string, lsad: string): Pick<AreaNamePlace, "name" | "kind"> {
  const suffix = lsads.get(lsad);
  if (suffix === undefined) throw new Error("Unknown Census place LSAD " + lsad + " for " + name);
  if (!suffix) return { name, kind: "place" };
  if (!name.endsWith(" " + suffix) || name.length <= suffix.length + 1) {
    throw new Error("Census place NAME does not match LSAD " + lsad + " for " + name);
  }
  return { name: name.slice(0, -(suffix.length + 1)), kind: suffix };
}

/**
 * Parses the tab-separated Gazetteer. Every row is validated, but only places
 * with functional status A (active government) or S (statistical entity) are kept.
 */
export function readGazetteer(bytes: Buffer): AreaNamePlace[] {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new Error("Invalid Census Gazetteer UTF-8");
  }
  const lines = text.trimEnd().split(/\r?\n/);
  const header = lines[0].split("\t").map((value) => value.trim());
  const required = ["USPS", "GEOID", "NAME", "LSAD", "FUNCSTAT", "INTPTLAT", "INTPTLONG"];
  if (new Set(header).size !== header.length || required.some((column) => !header.includes(column))) {
    throw new Error("Invalid Census Gazetteer header");
  }
  const columns = required.map((column) => header.indexOf(column));
  const places: AreaNamePlace[] = [];
  const seen = new Set<string>();
  for (let index = 1; index < lines.length; index++) {
    const fields = lines[index].split("\t");
    const [usps, geoid, name, lsad, funcstat, rawLat, rawLon] = columns.map((column) => fields[column]?.trim());
    if (fields.length !== header.length || !/^\d{7}$/.test(geoid) || !name || !funcstat || seen.has(geoid)) {
      throw new Error("Invalid or duplicate Census Gazetteer row " + (index + 1));
    }
    seen.add(geoid);
    if (!lsads.has(lsad)) throw new Error("Unknown Census place LSAD " + lsad + " for " + name);
    if (funcstat !== "A" && funcstat !== "S") continue;
    const lat = Number(rawLat);
    const lon = Number(rawLon);
    if (![rawLat, rawLon].every((value) => /^[+-]?\d+(?:\.\d+)?$/.test(value)) || !isLngLat([lon, lat])) {
      throw new Error("Invalid Census Gazetteer representative point for GEOID " + geoid);
    }
    places.push({ geoid, ...stripPlaceSuffix(name, lsad), state: censusState(usps, geoid.slice(0, 2)), lat, lon });
  }
  return places;
}
