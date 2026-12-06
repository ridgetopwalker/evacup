import { createHash } from "node:crypto";
import type { KeyObject } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import {
  AREA_NAMES_PATH, classifyTsunamiZoneLocation, checkSafetyInvariants, isTimestamp, pointInPolygon, PACK_BUDGET_BYTES,
} from "@evacup/core";
import type {
  BBox, LngLat, PackAttributionSource, PackFile, PackFileClass, PackLicenseMetadata, PackManifest,
  SafetyInvariantInput, SafetyInvariantResult, SafetyInventory, ZoneSemantics,
} from "@evacup/core";
import { buildCensusAreaNames } from "./census-area-names.js";
import {
  convertGraph, convertOverlay, convertSafePoints, convertWaterways, convertZones, elevationSampler, snapForSafety,
  verifyZoneClassification,
} from "./convert.js";
import { insideBounds } from "./geometry.js";
import {
  censusInputPaths, digest, fileStatus, loadInputs, notoGlyphPaths, offlineAssetSets, openInput,
  parseBounds, referencesDogami, requiredText, spritePaths,
} from "./inputs.js";
import type { InputArtifact, InputPath } from "./inputs.js";
import {
  isOdblDerivative, metadataId, metadataLicense, protomapsStyleCredit, sourceLicense, thirdPartyNoticesPath,
  thirdPartyNoticesSource, waZoneSemanticsKey, worldCoverId, worldCoverLicense,
} from "./licenses.js";
import { signManifest } from "./signing.js";

type PackOutput = PackFile & { class: PackFileClass; sourceId: string };
type OutputArtifact = { file: PackOutput; content: Buffer | InputArtifact };

export interface BuildPackOptions {
  inputDir: string;
  outDir: string;
  bounds?: BBox;
  packId?: string;
  region?: string;
  distribution?: "public" | "local";
  releaseUrl?: string;
  builtAt?: string;
  signing?: { keyId: string; loadKey: () => KeyObject | Promise<KeyObject> };
  previousManifest?: Pick<PackManifest, "files">;
}

export interface PackBuildReport {
  _license: PackLicenseMetadata;
  distribution: "public" | "local-only";
  manifest: { path: "manifest.json"; class: "S"; bytes: number };
  files: readonly PackOutput[];
  attribution: readonly PackAttributionSource[];
  excluded: readonly { path: string; sourceId: string; reason: string }[];
  trimmed: readonly PackOutput[];
  pmtilesLayerChecks?: readonly ReturnType<typeof describePmtiles>[];
  counts: { zones: number; safePoints: number; graphNodes: number; graphEdges: number; routes: number; waveArrival: number };
  invariants: SafetyInvariantResult;
  budget: { limitBytes: number; originalBytes: number; manifestBytes: number; totalBytes: number; ok: boolean };
  previousBuild?: {
    added: readonly string[];
    removed: readonly string[];
    changed: readonly { path: string; beforeBytes: number; afterBytes: number }[];
  };
}

export interface BuildPackResult {
  manifest: PackManifest;
  report: PackBuildReport;
  outDir: string;
  auditDir: string;
}

const json = (data: unknown): Buffer => Buffer.from(JSON.stringify(data) + "\n");
const auditJson = (data: unknown): string => JSON.stringify(data, null, 2) + "\n";

function jsonOutput(path: string, sourceId: string, _license: PackLicenseMetadata, data: object): OutputArtifact {
  const content = json({ _license, ...data });
  return { file: { path, class: "S", sourceId, ..._license, bytes: content.length, sha256: digest(content) }, content };
}

function describePmtiles({ path, layers, archiveLayers, raster }: InputArtifact) {
  const declared = layers && new Set(layers);
  const archive = archiveLayers && new Set(archiveLayers);
  return {
    path, declaredLayers: layers, archiveLayers,
    layerListMismatch: !!(declared && archive && (declared.size !== archive.size
      || [...declared].some((name) => !archive.has(name)))),
    landcoverDetected: (archiveLayers ?? layers)?.some((layer) => layer.toLowerCase() === "landcover") ?? (raster ? false : null),
  };
}

function copyOutput(
  input: InputArtifact, license: PackLicenseMetadata, landcoverDetected?: boolean | null,
): OutputArtifact {
  const { bytes, sha256 } = input.source.input;
  return {
    file: { path: input.path, class: "H", sourceId: input.source.id, ...license, bytes, sha256, landcoverDetected },
    content: input,
  };
}

function packSize(files: readonly PackOutput[], manifestBytes: number) {
  return { files, manifestBytes, totalBytes: files.reduce((sum, file) => sum + file.bytes, manifestBytes) };
}

function withReachabilityReasons(input: SafetyInvariantInput, zoneSemantics?: ZoneSemantics): SafetyInventory {
  const reachability = checkSafetyInvariants({
    ...input, geometryChecks: [],
    inventory: { layers: input.inventory.layers.map((layer) => ({ ...layer, geometryFeatureIds: [] })) },
    pack: { files: [], manifestBytes: 0 },
  });
  const missing = new Map<string, Set<string>>();
  for (const failure of reachability.failures) {
    if (failure.code !== "safe-point-reachability" || failure.sourceId === undefined || failure.featureId === undefined) continue;
    const ids = missing.get(failure.sourceId) ?? new Set<string>();
    ids.add(failure.featureId);
    missing.set(failure.sourceId, ids);
  }
  const unreachableReason = zoneSemantics === "modeled-inundation"
    ? "No open directed walking or driving route from a graph node in the modeled flooding area"
    : "No open directed walking or driving route from an evacuation-zone graph node";
  return {
    layers: input.inventory.layers.map((layer) => ({
      ...layer,
      officialSafePoints: layer.officialSafePoints?.map((point) => missing.get(layer.sourceId)?.has(point.featureId)
        ? { ...point, unreachableReason }
        : point),
    })),
  };
}

async function assertEmptyDirectory(path: string): Promise<void> {
  const stat = await fileStatus(path);
  if (stat && (!stat.isDirectory() || (await readdir(path)).length)) {
    throw new Error("Build destination must be absent or an empty directory: " + path);
  }
}

async function writeDirectory(destination: string, write: (temporary: string) => Promise<void>): Promise<void> {
  const temporary = await mkdtemp(join(dirname(destination), ".evacup-pack-"));
  try {
    await write(temporary);
    await rename(temporary, destination);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

async function writeArtifact(directory: string, artifact: OutputArtifact): Promise<void> {
  const { file, content } = artifact;
  const destination = join(directory, file.path);
  await mkdir(dirname(destination), { recursive: true });
  if (Buffer.isBuffer(content)) {
    await writeFile(destination, content);
    return;
  }

  const hash = createHash("sha256");
  let size = 0;
  const meter = new Transform({
    transform(chunk: Buffer, _, done) {
      size += chunk.length;
      hash.update(chunk);
      done(null, chunk);
    },
  });
  const opened = await openInput(content.filePath);
  try {
    await pipeline(opened.createReadStream({ autoClose: false }), meter, createWriteStream(destination));
  } finally {
    await opened.close();
  }
  if (size !== file.bytes || hash.digest("hex") !== file.sha256) {
    throw new Error("Input changed during build: " + file.path);
  }
}

function compareFiles(previous: readonly PackFile[], current: readonly PackFile[]) {
  const old = new Map(previous.map((file) => [file.path, file]));
  const next = new Set(current.map(({ path }) => path));
  return {
    added: current.filter(({ path }) => !old.has(path)).map(({ path }) => path),
    removed: previous.filter(({ path }) => !next.has(path)).map(({ path }) => path),
    changed: current.flatMap(({ path, sha256, bytes }) => {
      const before = old.get(path);
      return before && (before.sha256 !== sha256 || before.bytes !== bytes)
        ? [{ path, beforeBytes: before.bytes, afterBytes: bytes }] : [];
    }),
  };
}

/** Builds a pack in a new or empty output directory. Audit files are written alongside it. */
export async function buildPack(options: BuildPackOptions): Promise<BuildPackResult> {
  const inputDir = await realpath(options.inputDir);
  const destination = resolve(options.outDir);
  await mkdir(dirname(destination), { recursive: true });
  const outDir = join(await realpath(dirname(destination)), basename(destination));
  const auditDir = outDir + ".audit";
  await assertEmptyDirectory(outDir);
  await assertEmptyDirectory(auditDir);
  const builtAt = options.builtAt ?? new Date().toISOString();
  if (!isTimestamp(builtAt)) throw new Error("Invalid builtAt timestamp");
  if (options.distribution !== undefined && options.distribution !== "public" && options.distribution !== "local") {
    throw new Error("Expected public or local distribution");
  }
  if (options.signing && !options.signing.keyId.trim()) throw new Error("A signing key ID is required");

  const inputs = await loadInputs(inputDir);
  const packId = requiredText(options.packId ?? inputs.packId, "packId in sources.json or build options");
  const region = requiredText(options.region ?? inputs.region, "region in sources.json or build options");
  const bounds = parseBounds(options.bounds ?? inputs.bounds);
  const distribution = options.distribution === "local" ? "local-only" : "public";
  const packVersion = inputs.packVersion ?? builtAt;
  const releaseUrl = (options.releaseUrl ?? inputs.releaseUrl)?.trim();
  if (!releaseUrl && distribution === "public") {
    throw new Error("Public builds require a release URL. Set --release-url or releaseUrl in sources.json.");
  }
  if (releaseUrl) {
    const url = URL.canParse(releaseUrl) ? new URL(releaseUrl) : null;
    if (!/^https?:\/\//i.test(releaseUrl) || !url || url.username || url.password) {
      throw new Error("Release URL must be an absolute HTTP or HTTPS URL without credentials.");
    }
  }
  const offer = { packVersion, releaseUrl };
  if (inputs.zoneTestPoints?.some((point) => !insideBounds(point, bounds))) throw new Error("zoneTestPoints must be inside the pack bbox");
  const zoneTestPoints: readonly LngLat[] = inputs.zoneTestPoints ?? [[(bounds[0] + bounds[2]) / 2, (bounds[1] + bounds[3]) / 2]];
  const byPath = new Map(inputs.artifacts.map((input) => [input.path, input]));
  const get = (path: InputPath) => byPath.get(path)!;
  const elevation = get("elevation.json");
  const ways = get("ways.geojson");
  if (referencesDogami(ways) || referencesDogami(elevation)
    || inputs.artifacts.some((input) => isOdblDerivative(input) && referencesDogami(input))) {
    throw new Error("DOGAMI data cannot be stored in an OSM derivative database or used in the routing elevation grid");
  }

  const zonesInput = get("zones.geojson");
  const pointsInput = get("safe-points.geojson");
  const zones = convertZones(zonesInput, bounds);
  const points = convertSafePoints(pointsInput, bounds);
  verifyZoneClassification(zonesInput, zones.output, zoneTestPoints);
  const graph = convertGraph(ways, bounds, elevationSampler(elevation));
  const routesInput = byPath.get("routes.geojson");
  const waveInput = byPath.get("wave-arrival.geojson");
  const floodZonesInput = byPath.get("flood-zones.geojson");
  const waterwaysInput = byPath.get("waterways.geojson");
  const routes = routesInput && convertOverlay(routesInput, bounds);
  const wave = waveInput && convertOverlay(waveInput, bounds);
  const floodZones = floodZonesInput && convertZones(floodZonesInput, bounds);
  const waterways = waterwaysInput && convertWaterways(waterwaysInput, bounds);
  if (floodZones && floodZonesInput) {
    verifyZoneClassification(floodZonesInput, floodZones.output, zoneTestPoints);
  }
  const layers = [zones, points, graph, routes, wave, floodZones, waterways].filter((layer) => layer !== undefined);
  const featureAudit = new Map(layers.map(({ audit, layer }) => [layer.sourceId, audit]));
  const snapped = snapForSafety(graph.output, points.output);
  const zoneSet = { zones: zones.output };
  const otherEvacuationZones = zones.output.filter(({ hazard, outsideHazard }) => hazard !== "tsunami" && !outsideHazard);
  const evacuationStartNodeIds = graph.output.nodes.filter((node) =>
    classifyTsunamiZoneLocation(node.coordinates, zoneSet) === "inside"
      || otherEvacuationZones.some((zone) => pointInPolygon(node.coordinates, zone.geometry))).map(({ id }) => id);
  const invariantInput: SafetyInvariantInput = {
    inventory: { layers: layers.map(({ layer }) => layer) }, geometryChecks: layers.flatMap(({ checks }) => checks),
    zoneTestPoints, safePoints: snapped, graph: graph.output, evacuationStartNodeIds,
    pack: { files: [], manifestBytes: 0 },
  };
  const inventory = withReachabilityReasons(invariantInput, zones.zoneSemantics);

  const pointKinds = new Set(points.output.map(({ kind }) => kind));
  const sourceOutputs = new Map<string, { path: string; license: PackLicenseMetadata }>();
  function outputLicense(input: InputArtifact, path: string) {
    const license = sourceLicense(input, elevation, offer, path, input === pointsInput ? pointKinds : undefined);
    sourceOutputs.set(input.source.id, { path, license });
    return license;
  }
  const license = (input: InputArtifact) => sourceOutputs.get(input.source.id)?.license
    ?? sourceLicense(input, elevation, offer, input === elevation ? "graph.json" : undefined);
  function sourceMetadata(input: InputArtifact) {
    const zoneSemantics = input === zonesInput ? zones.zoneSemantics
      : input === floodZonesInput ? floodZones?.zoneSemantics : undefined;
    const zoneSemanticsKey = zoneSemantics === "modeled-inundation" && input.source.disclaimerSet === "wadnr-wa"
      ? waZoneSemanticsKey : undefined;
    return { ...input.source, ...license(input), zoneSemantics, zoneSemanticsKey };
  }
  function outputFor(input: InputArtifact, path: string, data: object) {
    return jsonOutput(path, input.source.id, outputLicense(input, path), data);
  }
  const inventoryPath = "safety-inventory.json";
  const outputs: OutputArtifact[] = [
    outputFor(zonesInput, "zones.json", { zones: zones.output }),
    outputFor(pointsInput, "safe-points.json", { safePoints: points.output }),
    outputFor(ways, "graph.json", graph.output),
    jsonOutput(inventoryPath, metadataId, metadataLicense, inventory),
  ];
  if (routes && routesInput) outputs.push(outputFor(routesInput, "routes.json", { features: routes.output }));
  if (wave && waveInput) outputs.push(outputFor(waveInput, "wave-arrival.json", { features: wave.output }));
  if (floodZones && floodZonesInput) {
    outputs.push(outputFor(floodZonesInput, "flood-zones.json", { zones: floodZones.output }));
  }
  if (waterways && waterwaysInput) {
    outputs.push(outputFor(waterwaysInput, "waterways.geojson", { type: "FeatureCollection", features: waterways.output }));
  }

  const pmtilesLayerChecks = inputs.artifacts.filter(({ path }) => path.endsWith(".pmtiles")).map(describePmtiles);
  const tileChecks = new Map<string, ReturnType<typeof describePmtiles>>(pmtilesLayerChecks.map((check) => [check.path, check]));
  const tiles = inputs.artifacts.filter(({ path }) => tileChecks.has(path));
  const trimGroups: OutputArtifact[][] = [];
  const census = inputs.artifacts.filter(({ origin }) => origin === "census");
  const gnis = inputs.artifacts.filter(({ origin }) => origin === "gnis");
  if (census.length) {
    function areaNameInput(input: InputArtifact) {
      if (!Buffer.isBuffer(input.data)) throw new Error("Missing area-name input bytes for " + input.path);
      outputLicense(input, AREA_NAMES_PATH);
      return input.data;
    }
    const [gazetteer, shp, dbf, shx] = censusInputPaths.map((path) => areaNameInput(get(path)));
    const gnisFiles = gnis.map((input) => ({ path: input.path, bytes: areaNameInput(input) }));
    const content = json(buildCensusAreaNames([gazetteer, shp, dbf, shx], bounds, gnisFiles));
    const areaNames: OutputArtifact = {
      file: {
        path: AREA_NAMES_PATH, class: "H", sourceId: census[0].source.id,
        ...license(census[0]), bytes: content.length, sha256: digest(content),
      },
      content,
    };
    outputs.push(areaNames);
    trimGroups.push([areaNames]);
  }
  for (const tile of tiles) {
    const output = copyOutput(tile, outputLicense(tile, tile.path), tileChecks.get(tile.path)!.landcoverDetected);
    outputs.push(output);
    trimGroups.push([output]);
  }
  for (const paths of offlineAssetSets) {
    if (!byPath.has(paths[0])) continue;
    const group = paths.map((path) => {
      const asset = get(path);
      return copyOutput(asset, outputLicense(asset, path));
    });
    outputs.push(...group);
    trimGroups.push(group);
  }
  const includeSprites = byPath.has(spritePaths[0]);
  const styleSource = inputs.protomapsStyleVersion
    ? { ...protomapsStyleCredit, version: inputs.protomapsStyleVersion }
    : undefined;
  const includeNotices = byPath.has(notoGlyphPaths[0]) || includeSprites || styleSource !== undefined;
  if (includeNotices) {
    const content = await readFile(new URL("../../../THIRD-PARTY-NOTICES", import.meta.url));
    const { id: sourceId, license, attribution } = thirdPartyNoticesSource;
    outputs.push({
      file: {
        path: thirdPartyNoticesPath, class: "S", sourceId, license, attribution,
        bytes: content.length, sha256: digest(content),
      },
      content,
    });
  }
  if (includeSprites) {
    const content = await readFile(new URL("../../../LICENSE", import.meta.url));
    outputs.push({
      file: {
        path: "LICENSE", class: "S", sourceId: metadataId, ...metadataLicense,
        bytes: content.length, sha256: digest(content),
      },
      content,
    });
  }
  const attributionPath = "attribution.json";
  const manifestBase: PackManifest = {
    schemaVersion: 2, packId, region, builtAt, packVersion, bounds, distribution,
    sources: [], files: [], safetyInventory: inventoryPath,
    signature: { algorithm: "Ed25519", keyId: options.signing?.keyId ?? "unsigned",
      value: options.signing ? "A".repeat(86) + "==" : "" },
  };
  function candidate(payload: readonly OutputArtifact[]) {
    const shippedIds = new Set(payload.map(({ file }) => file.sourceId));
    const areaNames = payload.some(({ file }) => file.path === AREA_NAMES_PATH) ? AREA_NAMES_PATH : undefined;
    // The elevation grid is represented by node elevations in the routing graph.
    const included = inputs.artifacts.filter((input) =>
      input === elevation || shippedIds.has(input.source.id)
        || (areaNames && sourceOutputs.get(input.source.id)?.path === AREA_NAMES_PATH));
    const worldCoverTiles = payload.flatMap(({ file }) => {
      const check = tileChecks.get(file.path);
      return check && (check.landcoverDetected !== false || check.layerListMismatch) ? [check] : [];
    });
    const attribution: PackAttributionSource[] = included.filter((input) =>
      (input.origin !== "census" || input === census[0]) && (input.origin !== "gnis" || input === gnis[0]))
      .map((input) => ({
        id: input.source.id,
        files: [sourceOutputs.get(input.source.id)?.path ?? "graph.json (node elevations)"],
        ...license(input),
        upstream: input.origin === "census" ? [...new Set(census.map(({ source }) => source.dataset))].join("; ")
          : input.origin === "gnis" ? [...new Set(gnis.map(({ source }) => source.dataset + " " + source.version))].join("; ")
          : input.source.dataset + " " + input.source.version,
        landcoverDetected: tileChecks.get(input.path)?.landcoverDetected,
      }));
    if (worldCoverTiles.length) {
      attribution.push({
        id: worldCoverId, files: worldCoverTiles.map((tile) => tile.path + " (landcover layer)"), ...worldCoverLicense,
        landcoverDetected: worldCoverTiles.some(({ landcoverDetected }) => landcoverDetected === true) ? true
          : worldCoverTiles.some(({ landcoverDetected }) => landcoverDetected === null) ? null : false,
      });
    }
    if (includeNotices) {
      const { id, license, attribution: credit } = thirdPartyNoticesSource;
      attribution.push({ id, files: [thirdPartyNoticesPath], license, attribution: credit });
    }
    if (styleSource) {
      const { id, dataset, version, license, licenseUrl, attribution: credit } = styleSource;
      // The style is a separately credited dependency. It has no file in the pack.
      attribution.push({ id, files: [], license, licenseUrl, attribution: credit, upstream: dataset + " " + version });
    }
    attribution.push({
      id: metadataId, files: [inventoryPath, attributionPath, ...(includeSprites ? ["LICENSE"] : [])],
      ...metadataLicense,
    });
    const credits = jsonOutput(attributionPath, metadataId, metadataLicense, { sources: attribution });
    const files = [...payload.map(({ file }) => file), credits.file];
    const manifest = {
      ...manifestBase, areaNames, files, attribution,
      sources: [
        ...included.map(sourceMetadata),
        { id: metadataId, dataset: "EvacUp pack metadata", version: "1", ...metadataLicense },
        ...(includeNotices ? [thirdPartyNoticesSource] : []),
        ...(styleSource ? [styleSource] : []),
        ...(worldCoverTiles.length
          ? [{ id: worldCoverId, dataset: "ESA WorldCover", version: "2020/2021", ...worldCoverLicense }] : []),
      ],
    } satisfies PackManifest;
    return { manifest, credits, size: packSize(files, json(manifest).byteLength) };
  }
  const original = candidate(outputs);
  let selected = outputs;
  let final = original;
  const trimmed: PackOutput[] = [];
  const groupBytes = (group: OutputArtifact[]) => group.reduce((sum, { file }) => sum + file.bytes, 0);
  trimGroups.sort((a, b) => groupBytes(b) - groupBytes(a));
  for (const group of trimGroups) {
    if (final.size.totalBytes <= PACK_BUDGET_BYTES) break;
    trimmed.push(...group.map(({ file }) => file));
    selected = selected.filter((item) => !group.includes(item));
    final = candidate(selected);
  }

  // Attribution is generated from the selected payload, like the manifest. Compare payload
  // safety files with the same generated credits in both candidates.
  const originalWithFinalCredits = packSize([...outputs.map(({ file }) => file), final.credits.file], original.size.manifestBytes);
  const invariants = checkSafetyInvariants({
    ...invariantInput, inventory, pack: originalWithFinalCredits, trimmedPack: trimmed.length ? final.size : undefined,
  });
  const report: PackBuildReport = {
    _license: metadataLicense, distribution,
    manifest: { path: "manifest.json", class: "S", bytes: final.size.manifestBytes },
    files: final.manifest.files, attribution: final.manifest.attribution,
    excluded: [],
    trimmed, pmtilesLayerChecks: pmtilesLayerChecks.length ? pmtilesLayerChecks : undefined,
    counts: {
      zones: zones.output.length, safePoints: points.output.length, graphNodes: graph.output.nodes.length,
      graphEdges: graph.output.edges.length, routes: routes?.output.length ?? 0, waveArrival: wave?.output.length ?? 0,
    },
    invariants,
    budget: {
      limitBytes: PACK_BUDGET_BYTES, originalBytes: original.size.totalBytes, manifestBytes: final.size.manifestBytes,
      totalBytes: final.size.totalBytes, ok: final.size.totalBytes <= PACK_BUDGET_BYTES,
    },
    previousBuild: options.previousManifest && compareFiles(options.previousManifest.files, final.manifest.files),
  };
  await writeDirectory(auditDir, async (temporary) => {
    await writeFile(join(temporary, "source-manifest.json"), auditJson({
      _license: metadataLicense, packId, region, bounds, config: inputs.config,
      sources: inputs.artifacts.map((input) => ({
        ...sourceMetadata(input),
        status: trimmed.some(({ path }) => path === (sourceOutputs.get(input.source.id)?.path ?? input.path))
          ? "trimmed: pack budget" : "used",
        layers: input.layers, archiveLayers: input.archiveLayers,
        landcoverDetected: tileChecks.get(input.path)?.landcoverDetected,
        layerListMismatch: tileChecks.get(input.path)?.layerListMismatch,
        features: featureAudit.get(input.source.id),
      })),
    }));
    await writeFile(join(temporary, "build-report.json"), auditJson(report));
  });
  if (!invariants.ok) {
    const { code, message, featureId, path } = invariants.failures[0];
    throw new Error(code + ": " + message + (featureId || path ? " (" + (featureId ?? path) + ")" : ""));
  }
  const manifest = options.signing
    ? signManifest(final.manifest, options.signing.keyId, await options.signing.loadKey())
    : final.manifest;
  await writeDirectory(outDir, async (temporary) => {
    for (const artifact of [...selected, final.credits]) await writeArtifact(temporary, artifact);
    await writeFile(join(temporary, "manifest.json"), json(manifest));
  });
  return { manifest, report, outDir, auditDir };
}
