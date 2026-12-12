/**
 * Reading and validating the pack's source inputs.
 *
 * A prepared input directory holds fixed file names (`inputPaths`) and a
 * sources.json that must describe every file present: its origin, dataset,
 * version, license, retrieval time, and a pinned (dated, never "latest") upstream
 * URL. That keeps every build reproducible and its licenses auditable
 * (docs/PACK-BUILDER.md, docs/DATA-LICENSES.md).
 *
 * Input files are opened read-only, without following symlinks, must be regular
 * files, and are hashed. Any change while the build reads them fails the build.
 */
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, readdir } from "node:fs/promises";
import { basename, join } from "node:path";
import {
  isDisclaimerSet, isLngLat, isRecord, isTimestamp, isZoneSemantics, POINT_SOURCE_PROFILES,
  sourceProfileByOrigin, sourceProfileForCreditSource,
} from "@evacup/core";
import type { BBox, LngLat, PackDatasetSource, PackInputProvenance } from "@evacup/core";
import { lightSpriteLicense, resolvedLicenseUrl } from "./licenses.js";
import { readPmtilesMetadata } from "./pmtiles.js";

// Map label fonts in MapLibre's glyph format (.pbf files of 256 code points each),
// plus the font license. Two font sets are supported: the older EvacUp Sans and Noto Sans.
export const legacyGlyphPaths = [
  "glyphs/EvacUpSans-Regular/0-255.pbf",
  "glyphs/EvacUpSans-Regular/256-511.pbf",
  "glyphs/EvacUpSans-Regular/OFL.txt",
] as const;

export const notoGlyphPaths = [
  "glyphs/Noto Sans Regular/0-255.pbf",
  "glyphs/Noto Sans Regular/256-511.pbf",
  "glyphs/Noto Sans Medium/0-255.pbf",
  "glyphs/Noto Sans Medium/256-511.pbf",
  "glyphs/Noto Sans Italic/0-255.pbf",
  "glyphs/Noto Sans Italic/256-511.pbf",
  "glyphs/OFL.txt",
] as const;

// Map icon sheets (index JSON and image, at 1x and 2x pixel density).
export const spritePaths = [
  "sprites/light.json", "sprites/light.png", "sprites/light@2x.json", "sprites/light@2x.png",
] as const;
// Icons the app's map style uses. "US:S-Nchar" are state-route shields for N-character route numbers.
const requiredSpriteIds = [
  "school", "hospital", "fire", "police",
  "US:S-1char", "US:S-2char", "US:S-3char", "US:S-4char", "US:S-5char",
] as const;

const glyphSets = [legacyGlyphPaths, notoGlyphPaths] as const;
export const offlineAssetSets = [...glyphSets, spritePaths] as const;

// U.S. Census files for place and county names (Gazetteer places, county boundary shapefile).
export const censusInputPaths = [
  "census/2024_Gaz_place_national.txt",
  "census/cb_2024_us_county_500k.shp",
  "census/cb_2024_us_county_500k.dbf",
  "census/cb_2024_us_county_500k.shx",
] as const;

// Every supported input file name. The first four are required; the rest are optional.
export const inputPaths = [
  "zones.geojson", "safe-points.geojson", "ways.geojson", "elevation.json",
  "routes.geojson", "wave-arrival.geojson", "basemap.pmtiles", "topo.pmtiles",
  "flood-zones.geojson", "waterways.geojson", "hillshade.pmtiles", ...legacyGlyphPaths, ...notoGlyphPaths, ...spritePaths,
  ...censusInputPaths,
] as const;
// GNIS (USGS Geographic Names Information System) state files, e.g. gnis/DomesticNames_OR.txt.
type GnisInputPath = `gnis/DomesticNames_${string}.txt`;
const isGnisInputPath = (path: string): path is GnisInputPath => /^gnis\/DomesticNames_[A-Z]{2}\.txt$/.test(path);
export type InputPath = typeof inputPaths[number] | GnisInputPath;
// Where an input comes from. The origin selects license rules: "dogami" is Oregon
// DOGAMI, "wadnr" is Washington DNR, "osm" is OpenStreetMap.
type Origin = "dogami" | "wadnr" | "osm" | "elevation" | "census" | "gnis" | "synthetic" | "other";
/** One loaded input: its metadata from sources.json, provenance, hash, and parsed content when JSON. */
export interface InputArtifact {
  path: InputPath;
  filePath: string;
  source: PackDatasetSource & { input: PackInputProvenance; retrievedAt: string };
  origin: Origin;
  layers?: readonly string[];
  archiveLayers?: readonly string[];
  raster?: boolean;
  data?: unknown;
}

export interface BuildInputs {
  artifacts: readonly InputArtifact[];
  pointSources: ReadonlyMap<string, InputArtifact>;
  bounds?: BBox;
  zoneTestPoints?: readonly LngLat[];
  assemblySnapWarningDistanceM?: number;
  packId?: string;
  packVersion?: string;
  region?: string;
  releaseUrl?: string;
  protomapsStyleVersion?: string;
  config: { path: string; bytes: number; sha256: string };
}

export interface Feature {
  id: string;
  geometry: unknown;
  properties: Record<string, unknown>;
}

export const digest = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

/** Returns the trimmed string, or throws naming the missing field. */
export function requiredText(value: unknown, field: string): string {
  if (typeof value !== "string" || !value.trim()) throw new Error("Expected " + field);
  return value.trim();
}

/**
 * Validates a [west, south, east, north] bbox. It must not cross the
 * antimeridian (±180° longitude) and must be less than 180° wide.
 */
export function parseBounds(value: unknown): BBox {
  if (!Array.isArray(value) || value.length !== 4 || !isLngLat(value.slice(0, 2)) || !isLngLat(value.slice(2))
    || value[0] >= value[2] || value[1] >= value[3] || value[2] - value[0] >= 180) {
    throw new Error("Expected a bbox in west,south,east,north order within one longitude frame");
  }
  return [value[0], value[1], value[2], value[3]];
}

/** Feature IDs may be exact JavaScript integers or nonempty strings, and are always used as text. */
export function featureId(value: unknown): string {
  return typeof value === "number" && Number.isSafeInteger(value) ? String(value) : requiredText(value, "feature ID");
}

/** Reads a GeoJSON FeatureCollection, requiring a unique ID on every feature. */
export function readFeatures(input: InputArtifact): Feature[] {
  const { data, path } = input;
  if (!isRecord(data) || data.type !== "FeatureCollection" || !Array.isArray(data.features)) {
    throw new Error(path + " must be a GeoJSON FeatureCollection");
  }
  const seen = new Set<string>();
  return data.features.map((feature, index) => {
    if (!isRecord(feature) || feature.type !== "Feature"
      || (feature.properties !== null && !isRecord(feature.properties))) {
      throw new Error(path + " has an invalid GeoJSON feature at index " + index);
    }
    const id = featureId(feature.id);
    if (seen.has(id)) throw new Error(path + " has duplicate feature ID " + id);
    seen.add(id);
    return { id, geometry: feature.geometry, properties: feature.properties ?? {} };
  });
}

const origins = new Set<unknown>(["dogami", "wadnr", "osm", "elevation", "census", "gnis", "synthetic", "other"]);
const dogamiName = /(?<![\p{L}\p{N}])[dD][oO][gG][aA][mM][iI](?=$|[^\p{L}]|\p{Lu})/u;
const dogamiCitation = /(?<![\p{L}\p{N}])(?:department of geology and mineral industries|otgc[-_. ]?1|o[-_. ]?(?:13[-_. ]?19|15[-_. ]?02))(?![\p{L}\p{N}])/iu;

/** Recognizes agency names and publication codes, including in paths and source IDs. */
export function hasDogamiReference(text: string): boolean {
  if (dogamiName.test(text) || dogamiCitation.test(text)) return true;
  const words = text.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/([A-Z])([A-Z][a-z])/g, "$1 $2");
  // Preserve letter-digit boundaries in publication codes.
  const splitDigits = words.replace(/(?<=\p{L})(?=\p{N})|(?<=\p{N})(?=\p{L})/gu, " ");
  return dogamiName.test(splitDigits) || dogamiCitation.test(words);
}

/** Guard against explicit DOGAMI references in inputs that must remain independent of DOGAMI. */
export function referencesDogami({ origin, source, layers, archiveLayers }: InputArtifact): boolean {
  const { id, dataset, version, license, attribution, input } = source;
  return origin === "dogami" || [id, dataset, version, license, attribution, input.pinnedUrl, input.archivePath,
    ...(layers ?? []), ...(archiveLayers ?? [])].some(hasDogamiReference);
}

/**
 * Throws if a feature carries an ID or property that points at the other data
 * family (DOGAMI or OSM), searching nested values. License rule: DOGAMI and
 * OSM-derived data may not be linked or merged.
 */
export function assertIndependentFeature(feature: Feature, foreign: "dogami" | "osm"): void {
  const idMatches = foreign === "dogami" ? hasDogamiReference
    : (text: string) => /^(?:osm(?:[\W_]|id\b|way|node|relation|\d)|openstreetmap)/i.test(text);
  const keyMatches = foreign === "dogami" ? hasDogamiReference
    : (text: string) => /(?:^|[\W_])osm|openstreetmap/i.test(text);
  function hasReference(value: unknown): boolean {
    if (typeof value === "string") return idMatches(value);
    if (Array.isArray(value)) return value.some(hasReference);
    return isRecord(value) && Object.entries(value).some(([key, entry]) =>
      keyMatches(key) || hasReference(entry));
  }
  if (idMatches(feature.id) || hasReference(feature.properties)) {
    throw new Error("Stored " + foreign.toUpperCase() + " cross-reference on feature " + feature.id);
  }
}

/**
 * Requires a reproducible upstream URL: http(s), no credentials, and nothing
 * named "latest". Known hosts must use dated file names (Protomaps daily builds
 * as YYYYMMDD.pmtiles, Geofabrik extracts with a -YYMMDD or -YYYYMMDD date).
 */
function pinnedUrl(value: unknown, path: InputPath): string {
  const text = requiredText(value, path + " pinnedUrl");
  try {
    const url = new URL(text);
    const address = decodeURIComponent(url.pathname + url.search);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) throw new Error();
    if (/(?:^|[^a-z0-9])latest(?:$|[^a-z0-9])/i.test(address)) throw new Error();
    if (url.hostname === "build.protomaps.com" && !/\/\d{8}\.pmtiles$/.test(url.pathname)) throw new Error();
    if (url.hostname === "download.geofabrik.de"
      && !/-\d{6}(?:\d{2})?(?:-[a-z0-9]+)?\.(?:osm\.pbf|shp\.zip|gpkg\.zip)$/i.test(url.pathname)) throw new Error();
    return text;
  } catch {
    throw new Error(path + " requires a pinned source URL. Use a dated release.");
  }
}

/**
 * Opens an input read-only. O_NOFOLLOW rejects a symlink as the final path part;
 * O_NONBLOCK keeps a named pipe from hanging the open, and the regular-file check
 * then rejects it.
 */
export async function openInput(path: string) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!(await file.stat()).isFile()) throw new Error("Input must be a regular file");
    return file;
  } catch (error) {
    await file.close();
    throw error;
  }
}

/** lstat that returns undefined for a missing path instead of throwing. */
export async function fileStatus(path: string) {
  try {
    return await lstat(path);
  } catch (error) {
    if (isRecord(error) && error.code === "ENOENT") return undefined;
    throw error;
  }
}

/**
 * Reads and hashes an input. JSON must be strict UTF-8. Large binary files
 * (tiles, glyphs, sprite images) are streamed rather than kept in memory, and
 * their size and modification times are compared before and after to catch a
 * file that changed during the read.
 */
async function readInput(path: string, format: "json" | "pmtiles" | "binary" | "area-names" = "json") {
  const file = await openInput(path);
  try {
    if (format === "area-names") {
      const data = await file.readFile();
      return { bytes: data.byteLength, sha256: digest(data), data };
    }
    if (format === "json") {
      const bytes = await file.readFile();
      let data: unknown;
      try {
        data = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
      } catch {
        throw new Error("Invalid JSON input: " + basename(path));
      }
      return { bytes: bytes.byteLength, sha256: digest(bytes), data };
    }
    const before = await file.stat({ bigint: true });
    const { layers: archiveLayers, raster } = format === "pmtiles" ? await readPmtilesMetadata(file) : {};
    const hash = createHash("sha256");
    let bytes = 0;
    for await (const chunk of file.createReadStream({ autoClose: false })) {
      hash.update(chunk);
      bytes += chunk.length;
    }
    const after = await file.stat({ bigint: true });
    if (BigInt(bytes) !== before.size || before.size !== after.size
      || before.mtimeNs !== after.mtimeNs || before.ctimeNs !== after.ctimeNs) {
      throw new Error("Input changed during build: " + basename(path));
    }
    return { bytes, sha256: hash.digest("hex"), archiveLayers, raster };
  } finally {
    await file.close();
  }
}

/**
 * Validates one sources.json entry and normalizes it into source metadata plus
 * provenance. Rules:
 * - The disclaimer set defaults from the origin (DOGAMI -> "dogami-or",
 *   WA DNR -> "wadnr-wa"). DOGAMI must use "dogami-or" and nothing else may;
 *   Census and GNIS take none. Washington point IDs require the WA DNR origin
 *   or an explicit "wadnr-wa" disclaimer set.
 * - A Washington source with an attribution key but no attribution text gets
 *   a "[TEST ONLY: <key>]" placeholder.
 * - Zone semantics may be set only on zone layers.
 * - A pinned archive needs both its SHA-256 and its byte size.
 * - A layer list is allowed only for PMTiles inputs.
 */
function readSource(entry: unknown, path: InputPath) {
  if (!isRecord(entry) || !origins.has(entry.origin) || !isTimestamp(entry.retrievedAt)) {
    throw new Error(path + " requires origin and an ISO 8601 retrievedAt");
  }
  const id = requiredText(entry.id, path + " source ID");
  const dataset = requiredText(entry.dataset, path + " dataset");
  const version = requiredText(entry.version, path + " version");
  const license = requiredText(entry.license, path + " license");
  const origin = entry.origin as Origin;
  if (entry.disclaimerSet !== undefined && !isDisclaimerSet(entry.disclaimerSet)) {
    throw new Error(path + " has an invalid disclaimerSet");
  }
  const originProfile = sourceProfileByOrigin(origin);
  const idProfile = sourceProfileForCreditSource(id)?.id;
  const pointInput = path === "safe-points.geojson";
  const disclaimerSet = entry.disclaimerSet ?? originProfile?.id;
  if (pointInput && idProfile === "wadnr-wa" && disclaimerSet === undefined) {
    throw new Error(`${path}: Washington point source ID ${id} requires origin wadnr or explicit disclaimerSet wadnr-wa`);
  }
  if ((disclaimerSet === "dogami-or" && origin !== "dogami")
    || (origin === "dogami" && disclaimerSet !== "dogami-or")
    || (disclaimerSet !== undefined && (origin === "census" || origin === "gnis"))) {
    throw new Error(path + " has an invalid disclaimerSet for its origin");
  }
  // The dataset ID selects point source lines in the app; it must not name another agency.
  if (idProfile !== undefined && disclaimerSet !== undefined && idProfile !== disclaimerSet) {
    throw new Error(path + " source ID names a different agency than its disclaimerSet");
  }
  if (pointInput && disclaimerSet === "wadnr-wa" && !Object.values(POINT_SOURCE_PROFILES).some((profile) =>
    profile.profile === disclaimerSet && (profile.sourceExactIds.includes(id)
      || profile.sourceIdPrefixes.some((prefix) => id.startsWith(prefix))))) {
    throw new Error(path + ": Washington point source ID " + id + " matches no point source profile");
  }
  const attributionKey = entry.attributionKey === undefined ? undefined : requiredText(entry.attributionKey, path + " attributionKey");
  const attribution = disclaimerSet === "wadnr-wa" && attributionKey && entry.attribution === undefined
    ? `[TEST ONLY: ${attributionKey}]`
    : requiredText(entry.attribution, path + " attribution");
  const { zoneSemantics } = entry;
  if (zoneSemantics !== undefined && (!isZoneSemantics(zoneSemantics)
    || (path !== "zones.geojson" && path !== "flood-zones.geojson"))) {
    throw new Error(path + " has invalid zoneSemantics for this input");
  }
  const licenseUrl = entry.licenseUrl === undefined ? undefined : requiredText(entry.licenseUrl, path + " license URL");
  const url = pinnedUrl(entry.pinnedUrl, path);
  const archivePath = requiredText(entry.archivePath, path + " archive path");
  const { archiveSha256, archiveBytes } = entry;
  if ((archiveSha256 !== undefined || archiveBytes !== undefined)
    && (typeof archiveSha256 !== "string" || !/^[a-f\d]{64}$/i.test(archiveSha256)
      || typeof archiveBytes !== "number" || !Number.isSafeInteger(archiveBytes) || archiveBytes < 0)) {
    throw new Error(path + " requires both archiveSha256 and archiveBytes when pinning a distinct upstream archive");
  }
  const layers = entry.layers;
  if (layers !== undefined && (!path.endsWith(".pmtiles") || !Array.isArray(layers)
    || !layers.every((layer) => typeof layer === "string" && layer.trim()))) {
    throw new Error(path + " layers must list PMTiles layer names");
  }
  return {
    origin, layers: (layers as string[] | undefined)?.map((layer) => layer.trim()),
    source: { id, dataset, version, license, licenseUrl, attribution, retrievedAt: entry.retrievedAt,
      disclaimerSet, attributionKey, zoneSemantics } satisfies Omit<InputArtifact["source"], "input">,
    provenance: { inputPath: path, pinnedUrl: url, archivePath,
      archiveSha256: typeof archiveSha256 === "string" ? archiveSha256 : undefined,
      archiveBytes: typeof archiveBytes === "number" ? archiveBytes : undefined },
  };
}

/** Declares additional datasets in the points input, with optional references from the prep output. */
function readPointSources(
  entries: unknown, input: InputArtifact, seenIds: Set<string>,
): Map<string, InputArtifact> {
  const sources = new Map([[input.source.id, input]]);
  if (entries === undefined) return sources;
  if (!Array.isArray(entries)) throw new Error("pointSources in sources.json must be an array");
  const primary = input.source;
  const primaryLicenseUrl = resolvedLicenseUrl(primary);
  const { bytes, sha256 } = primary.input;
  for (const entry of entries) {
    const { source, provenance, origin } = readSource(entry, input.path);
    if (origin === "census" || origin === "gnis") throw new Error("Invalid origin for point source " + source.id);
    const mismatches: string[] = [];
    if (source.license !== primary.license) mismatches.push("license");
    if (resolvedLicenseUrl(source) !== primaryLicenseUrl) mismatches.push("licenseUrl");
    if (source.disclaimerSet !== primary.disclaimerSet) mismatches.push("disclaimerSet");
    if (origin !== input.origin) mismatches.push("origin");
    if (mismatches.length) {
      throw new Error(`Point source ${source.id} differs from ${primary.id} in ${mismatches.join(", ")}`);
    }
    const references = entry.featureSourceIds === undefined ? [] : entry.featureSourceIds;
    if (!Array.isArray(references)) throw new Error("featureSourceIds for " + source.id + " must be an array");
    const artifact: InputArtifact = { path: input.path, filePath: input.filePath, origin,
      source: { ...source, input: { ...provenance, bytes, sha256 } } };
    for (const id of [source.id, ...references.map((ref) => requiredText(ref, "featureSourceIds entry"))]) {
      if (seenIds.has(id)) throw new Error("Duplicate or reserved source ID " + id);
      seenIds.add(id);
      sources.set(id, artifact);
    }
  }
  return sources;
}

/** Checks that a sprite index has every icon the style needs, at the right pixel ratio. */
function validateSpriteIndex(data: unknown, path: InputPath, pixelRatio: number) {
  if (!isRecord(data)) throw new Error(path + " must be a sprite index object");
  for (const id of requiredSpriteIds) {
    const icon = Object.hasOwn(data, id) ? data[id] : undefined;
    if (!isRecord(icon) || icon.pixelRatio !== pixelRatio
      || ![icon.x, icon.y].every((value) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0)
      || ![icon.width, icon.height].every((value) => typeof value === "number" && Number.isSafeInteger(value) && value > 0)) {
      throw new Error(path + " requires a valid " + id + " entry at " + pixelRatio + "x");
    }
  }
}

/**
 * Loads sources.json and every input it declares. Rules enforced here:
 * - Declared and present known inputs must match: a missing declared file is an
 *   error, and so is an undeclared file at a supported input path or under `gnis/*.txt`.
 *   A declared name that is not a supported input path is also an error.
 * - The basemap input is `basemap.pmtiles` only; the old `seaside-base.pmtiles`
 *   input name is no longer supported, so a pack has at most one basemap.
 * - Glyph and sprite sets are all-or-nothing.
 * - Census needs all four files, each pinned by SHA-256. GNIS needs Census.
 * - Source IDs are unique and may not reuse the builder's reserved IDs.
 * - Sprites require the Protomaps style version, for the style credit.
 */
export async function loadInputs(directory: string): Promise<BuildInputs> {
  const { data: config, bytes, sha256 } = await readInput(join(directory, "sources.json"));
  if (!isRecord(config) || !isRecord(config.inputs)) throw new Error("sources.json must have an inputs object");
  const sources = config.inputs;
  const names = new Set<string>(inputPaths);
  const declaredPaths = Object.keys(sources);
  const gnisPaths = declaredPaths.filter(isGnisInputPath).sort();
  for (const path of declaredPaths) {
    if (!names.has(path) && !isGnisInputPath(path)) throw new Error("Unsupported declared input " + path);
  }
  // The zones, evacuation points, ways, and elevation inputs are required in every pack.
  for (const path of inputPaths.slice(0, 4)) {
    if (!Object.hasOwn(sources, path)) throw new Error("Missing source metadata for " + path);
  }
  for (const paths of glyphSets) {
    const count = paths.filter((path) => Object.hasOwn(sources, path)).length;
    if (count !== 0 && count !== paths.length) {
      throw new Error("Offline glyphs require both Latin ranges for each stack and the font license");
    }
  }
  const spriteCount = spritePaths.filter((path) => Object.hasOwn(sources, path)).length;
  if (spriteCount !== 0 && spriteCount !== spritePaths.length) {
    throw new Error("Offline light sprites require JSON and PNG at both 1x and 2x");
  }
  const testPoints = config.zoneTestPoints;
  if (testPoints !== undefined && (!Array.isArray(testPoints) || testPoints.length === 0 || !testPoints.every(isLngLat))) {
    throw new Error("zoneTestPoints must be a nonempty array of WGS84 positions");
  }
  const snapWarningDistance = config.assemblySnapWarningDistanceM;
  if (snapWarningDistance !== undefined && (typeof snapWarningDistance !== "number"
    || !Number.isFinite(snapWarningDistance) || snapWarningDistance <= 0)) {
    throw new Error("assemblySnapWarningDistanceM in sources.json must be a positive finite number");
  }
  const styleVersion = config.protomapsStyleVersion !== undefined || spriteCount !== 0
    ? requiredText(config.protomapsStyleVersion, "protomapsStyleVersion in sources.json")
    : undefined;
  const censusDir = await fileStatus(join(directory, "census"));
  if (censusDir && !censusDir.isDirectory()) throw new Error("census must be an input directory");
  const censusCount = (await Promise.all(censusInputPaths.map((path) => fileStatus(join(directory, path)))))
    .filter(Boolean).length;
  const censusDeclared = censusInputPaths.some((path) => Object.hasOwn(sources, path));
  if ((censusCount || censusDeclared) && censusCount !== censusInputPaths.length) {
    throw new Error("Census input requires both the Gazetteer .txt and the county .shp, .dbf, and .shx");
  }
  const gnisDirectory = join(directory, "gnis");
  const gnisDir = await fileStatus(gnisDirectory);
  if (gnisDir && !gnisDir.isDirectory()) throw new Error("gnis must be an input directory");
  if (gnisDir) {
    for (const name of (await readdir(gnisDirectory)).sort()) {
      if (/\.txt$/i.test(name) && !Object.hasOwn(sources, "gnis/" + name)) {
        throw new Error("Missing GNIS source metadata for gnis/" + name);
      }
    }
  }
  for (const path of gnisPaths) {
    if (!(await fileStatus(join(directory, path)))?.isFile()) throw new Error("Missing or non-regular GNIS input: " + path);
  }
  if (gnisPaths.length && !censusDeclared) throw new Error("GNIS input requires the complete pinned Census input set");
  // IDs the builder uses for its own attribution entries (licenses.ts).
  const seenIds = new Set(["pack-metadata", "esa-worldcover", "protomaps-style", "third-party-notices"]);
  const artifacts: InputArtifact[] = [];
  for (const path of [...inputPaths, ...gnisPaths]) {
    const filePath = join(directory, path);
    if (!Object.hasOwn(sources, path)) {
      if (await fileStatus(filePath)) throw new Error("Missing source metadata for " + path);
      continue;
    }
    const { source, provenance, origin, layers } = readSource(sources[path], path);
    if (seenIds.has(source.id)) throw new Error("Duplicate or reserved source ID " + source.id);
    seenIds.add(source.id);
    const glyph = path.startsWith("glyphs/");
    const census = path.startsWith("census/");
    const gnis = isGnisInputPath(path);
    if ((origin === "census") !== census || (census && provenance.archiveSha256 === undefined)) {
      throw new Error(path + " requires matching Census origin and pinned archive provenance for Census inputs");
    }
    if ((origin === "gnis") !== gnis || (gnis && provenance.archiveSha256 === undefined)) {
      throw new Error(path + " requires matching GNIS origin and pinned archive provenance for GNIS inputs");
    }
    const sprite = path.startsWith("sprites/");
    const assetLicense = glyph ? "OFL-1.1" : sprite ? lightSpriteLicense : undefined;
    if (assetLicense && (origin !== "other" || source.license !== assetLicense)) {
      throw new Error(path + " requires an " + assetLicense + " source with origin other");
    }
    const format = census || gnis ? "area-names"
      : path.endsWith(".pmtiles") ? "pmtiles" : assetLicense && !path.endsWith(".json") ? "binary" : "json";
    const { data, bytes, sha256, archiveLayers, raster } = await readInput(filePath, format);
    if (census || gnis) {
      const expected = requiredText((sources[path] as Record<string, unknown>).sha256, path + " sha256");
      if (sha256 !== expected.toLowerCase()) throw new Error((gnis ? "GNIS" : "Census") + " input SHA-256 mismatch: " + path);
    }
    if (assetLicense && bytes === 0) throw new Error("Empty offline asset input: " + path);
    if (sprite && format === "json") validateSpriteIndex(data, path, path === "sprites/light@2x.json" ? 2 : 1);
    artifacts.push({
      path, filePath, data, origin, layers, archiveLayers, raster,
      source: { ...source, input: { ...provenance, bytes, sha256 } },
    });
  }
  if (config.releaseUrl !== undefined && typeof config.releaseUrl !== "string") {
    throw new Error("Expected releaseUrl to be a string");
  }
  const pointsInput = artifacts.find(({ path }) => path === "safe-points.geojson")!;
  const pointsEntry = sources[pointsInput.path];
  if (isRecord(pointsEntry) && Object.hasOwn(pointsEntry, "featureSourceIds")) {
    throw new Error("featureSourceIds is only allowed on additional pointSources entries in sources.json");
  }
  return {
    artifacts, pointSources: readPointSources(config.pointSources, pointsInput, seenIds),
    config: { path: "sources.json", bytes, sha256 },
    bounds: config.bounds === undefined ? undefined : parseBounds(config.bounds),
    zoneTestPoints: testPoints,
    assemblySnapWarningDistanceM: snapWarningDistance,
    packId: config.packId === undefined ? undefined : requiredText(config.packId, "packId"),
    packVersion: config.packVersion === undefined ? undefined : requiredText(config.packVersion, "packVersion"),
    region: config.region === undefined ? undefined : requiredText(config.region, "region"),
    releaseUrl: config.releaseUrl,
    protomapsStyleVersion: styleVersion,
  };
}
