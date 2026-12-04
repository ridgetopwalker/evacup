import { createHash } from "node:crypto";
import type { KeyObject } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, mkdtemp, readdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { checkSafetyInvariants, isTimestamp, pointInPolygon, SEASIDE_PACK_BUDGET_BYTES } from "@evacup/core";
import type {
  BBox, LngLat, PackAttributionSource, PackFile, PackFileClass, PackLicenseMetadata, PackManifest,
  SafetyInvariantInput, SafetyInvariantResult, SafetyInventory,
} from "@evacup/core";
import {
  convertGraph, convertOverlay, convertSafePoints, convertWaterways, convertZones, elevationSampler, holdExclusion, snapForSafety,
  verifyZoneClassification,
} from "./convert.js";
import { insideBounds } from "./geometry.js";
import { digest, fileStatus, loadInputs, openInput, parseBounds } from "./inputs.js";
import type { InputArtifact, InputPath } from "./inputs.js";
import { dogamiHold, metadataId, metadataLicense, sourceLicense, worldCoverId, worldCoverLicense } from "./licenses.js";
import { signManifest } from "./signing.js";

export const SEASIDE_BOUNDS: BBox = [-123.98, 45.94, -123.85, 46.05];

const defaultTestPoints: readonly LngLat[] = [
  [-123.935, 45.993], [-123.922, 45.993], [-123.907, 46.001], [-123.894, 45.984],
];

type PackOutput = PackFile & { class: PackFileClass; sourceId: string };
type OutputArtifact = { file: PackOutput; content: Buffer | InputArtifact };

export interface BuildPackOptions {
  inputDir: string;
  outDir: string;
  bounds?: BBox;
  distribution?: "public" | "local";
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

function describePmtiles({ path, layers, archiveLayers }: InputArtifact) {
  const declared = layers && new Set(layers);
  const archive = archiveLayers && new Set(archiveLayers);
  return {
    path, declaredLayers: layers, archiveLayers,
    layerListMismatch: !!(declared && archive && (declared.size !== archive.size
      || [...declared].some((name) => !archive.has(name)))),
    landcoverDetected: (archiveLayers ?? layers)?.some((layer) => layer.toLowerCase() === "landcover") ?? null,
  };
}

function pmtilesOutput(
  input: InputArtifact, license: PackLicenseMetadata, landcoverDetected: boolean | null,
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

function withReachabilityReasons(input: SafetyInvariantInput): SafetyInventory {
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
  return {
    layers: input.inventory.layers.map((layer) => ({
      ...layer,
      officialSafePoints: layer.officialSafePoints?.map((point) => missing.get(layer.sourceId)?.has(point.featureId)
        ? { ...point, unreachableReason: "No open directed walking or driving route from an evacuation-zone graph node" }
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
  const bounds = options.bounds === undefined ? inputs.bounds ?? SEASIDE_BOUNDS : parseBounds(options.bounds);
  const distribution = options.distribution === "local" ? "local-only" : "public";
  const testPoints = inputs.zoneTestPoints ?? defaultTestPoints.filter((point) => insideBounds(point, bounds));
  if (inputs.zoneTestPoints?.some((point) => !insideBounds(point, bounds))) throw new Error("zoneTestPoints must be inside the pack bbox");
  const zoneTestPoints: readonly LngLat[] = testPoints.length ? testPoints
    : [[(bounds[0] + bounds[2]) / 2, (bounds[1] + bounds[3]) / 2]];
  const byPath = new Map(inputs.artifacts.map((input) => [input.path, input]));
  const get = (path: InputPath) => byPath.get(path)!;
  const elevation = get("elevation.json");
  const ways = get("ways.geojson");
  if (ways.dogami || elevation.dogami || (distribution === "local-only" && byPath.get("seaside-base.pmtiles")?.dogami)) {
    throw new Error("DOGAMI data cannot be stored in an OSM derivative database or used in the routing elevation grid");
  }

  const excludedInputs = distribution === "public" ? inputs.artifacts.filter((input) => input.dogami) : [];
  const excludedIds = new Set(excludedInputs.map(({ source }) => source.id));
  const held = (input: InputArtifact) => excludedIds.has(input.source.id);
  const active = inputs.artifacts.filter((input) => !held(input));
  const activeSources = new Map(active.map((input) => [input.source.id, input]));
  const zonesInput = get("zones.geojson");
  const pointsInput = get("safe-points.geojson");
  const zones = convertZones(zonesInput, bounds, held(zonesInput));
  const points = convertSafePoints(pointsInput, bounds, held(pointsInput));
  if (!held(zonesInput)) verifyZoneClassification(zonesInput, zones.output, zoneTestPoints);
  const graph = convertGraph(ways, bounds, elevationSampler(elevation));
  const routesInput = byPath.get("routes.geojson");
  const waveInput = byPath.get("wave-arrival.geojson");
  const floodZonesInput = byPath.get("flood-zones.geojson");
  const waterwaysInput = byPath.get("waterways.geojson");
  const routes = routesInput && convertOverlay(routesInput, bounds, held(routesInput));
  const wave = waveInput && convertOverlay(waveInput, bounds, held(waveInput));
  const floodZones = floodZonesInput && convertZones(floodZonesInput, bounds, held(floodZonesInput));
  const waterways = waterwaysInput && convertWaterways(waterwaysInput, bounds, held(waterwaysInput));
  if (floodZones && floodZonesInput && !held(floodZonesInput)) {
    verifyZoneClassification(floodZonesInput, floodZones.output, zoneTestPoints);
  }
  const layers = [zones, points, graph, routes, wave, floodZones, waterways].filter((layer) => layer !== undefined);
  const featureAudit = new Map(layers.map(({ audit, layer }) => [layer.sourceId, audit]));
  const snapped = snapForSafety(graph.output, points.output);
  const evacuationZones = zones.output.filter((zone) => !zone.outsideHazard);
  const evacuationStartNodeIds = graph.output.nodes.filter((node) =>
    evacuationZones.some((zone) => pointInPolygon(node.coordinates, zone.geometry))).map(({ id }) => id);
  const invariantInput: SafetyInvariantInput = {
    inventory: { layers: layers.map(({ layer }) => layer) }, geometryChecks: layers.flatMap(({ checks }) => checks),
    zoneTestPoints, safePoints: snapped, graph: graph.output, evacuationStartNodeIds,
    pack: { files: [], manifestBytes: 0 },
  };
  const inventory = withReachabilityReasons(invariantInput);
  const packInventory = { layers: inventory.layers.filter(({ sourceId }) => !excludedIds.has(sourceId)) };

  // Required loader entries always exist. Held optional inputs contribute neither records nor metadata.
  const sourceOutputs = new Map<string, { path: string; license: PackLicenseMetadata }>();
  function outputLicense(input: InputArtifact, path: string) {
    const license = sourceLicense(input, elevation, path);
    sourceOutputs.set(input.source.id, { path, license });
    return license;
  }
  const license = (input: InputArtifact) => sourceOutputs.get(input.source.id)?.license
    ?? sourceLicense(input, elevation, input === elevation ? "graph.json" : undefined);
  function outputFor(input: InputArtifact, path: string, data: object) {
    if (held(input)) return jsonOutput(path, metadataId, metadataLicense, data);
    return jsonOutput(path, input.source.id, outputLicense(input, path), data);
  }
  const inventoryPath = "safety-inventory.json";
  const outputs: OutputArtifact[] = [
    outputFor(zonesInput, "zones.json", { zones: zones.output }),
    outputFor(pointsInput, "safe-points.json", { safePoints: points.output }),
    outputFor(ways, "graph.json", graph.output),
    jsonOutput(inventoryPath, metadataId, metadataLicense, packInventory),
  ];
  if (routes && routesInput && !held(routesInput)) outputs.push(outputFor(routesInput, "routes.json", { features: routes.output }));
  if (wave && waveInput && !held(waveInput)) outputs.push(outputFor(waveInput, "wave-arrival.json", { features: wave.output }));
  if (floodZones && floodZonesInput && !held(floodZonesInput)) {
    outputs.push(outputFor(floodZonesInput, "flood-zones.json", { zones: floodZones.output }));
  }
  if (waterways && waterwaysInput && !held(waterwaysInput)) {
    outputs.push(outputFor(waterwaysInput, "waterways.geojson", { type: "FeatureCollection", features: waterways.output }));
  }

  const pmtilesLayerChecks = inputs.artifacts.filter(({ path }) => path.endsWith(".pmtiles")).map(describePmtiles);
  const tileChecks = new Map(pmtilesLayerChecks.map((check) => [check.path, check]));
  const tiles = active.filter(({ path }) => tileChecks.has(path));
  for (const tile of tiles) {
    outputs.push(pmtilesOutput(tile, outputLicense(tile, tile.path), tileChecks.get(tile.path)!.landcoverDetected));
  }
  const worldCoverTiles = tiles.map(({ path }) => tileChecks.get(path)!)
    .filter(({ landcoverDetected, layerListMismatch }) => landcoverDetected !== false || layerListMismatch);
  const attribution: PackAttributionSource[] = active.map((input) => ({
    id: input.source.id,
    files: [sourceOutputs.get(input.source.id)?.path ?? "graph.json (node elevations)"],
    ...license(input), upstream: input.source.dataset + " " + input.source.version,
    landcoverDetected: tileChecks.get(input.path)?.landcoverDetected,
  }));
  if (worldCoverTiles.length) {
    attribution.push({
      id: worldCoverId, files: worldCoverTiles.map((tile) => tile.path + " (landcover layer)"), ...worldCoverLicense,
      landcoverDetected: worldCoverTiles.some(({ landcoverDetected }) => landcoverDetected === true) ? true
        : worldCoverTiles.some(({ landcoverDetected }) => landcoverDetected === null) ? null : false,
    });
  }
  attribution.push({
    id: metadataId,
    files: [...outputs.filter(({ file }) => file.sourceId === metadataId).map(({ file }) => file.path), "attribution.json"],
    ...metadataLicense,
  });
  outputs.push(jsonOutput("attribution.json", metadataId, metadataLicense, { sources: attribution }));

  // Audit the actual file entries before writing any pack. Artifact paths are fixed by the builder.
  if (distribution === "public" && outputs.some(({ file }) =>
    activeSources.get(file.sourceId)?.dogami || excludedIds.has(file.sourceId) || file.license === dogamiHold)) {
    throw new Error("Public output would include a DOGAMI-derived file");
  }

  const manifestBase: PackManifest = {
    schemaVersion: 2, packId: "seaside-or", region: inputs.region ?? "Seaside, Oregon", builtAt,
    packVersion: inputs.packVersion ?? builtAt, bounds, distribution,
    license: distribution === "local-only" ? dogamiHold : undefined,
    sources: [
      ...active.map((input) => ({ ...input.source, ...license(input) })),
      { id: metadataId, dataset: "EvacUp pack metadata", version: "1", ...metadataLicense },
      ...(worldCoverTiles.length ? [{ id: worldCoverId, dataset: "ESA WorldCover", version: "2020/2021", ...worldCoverLicense }] : []),
    ],
    files: [], safetyInventory: inventoryPath, attribution,
    signature: { algorithm: "Ed25519", keyId: options.signing?.keyId ?? "unsigned",
      value: options.signing ? "A".repeat(86) + "==" : "" },
  };
  const candidate = (outputs: readonly OutputArtifact[]) => {
    const files = outputs.map(({ file }) => file);
    const manifest = { ...manifestBase, files };
    return { manifest, size: packSize(files, json(manifest).byteLength) };
  };
  const original = candidate(outputs);
  let selected = outputs;
  let final = original;
  const trimmed: PackOutput[] = [];
  const helpful = outputs.filter(({ file }) => file.class === "H").sort((a, b) => b.file.bytes - a.file.bytes);
  for (const artifact of helpful) {
    if (final.size.totalBytes <= SEASIDE_PACK_BUDGET_BYTES) break;
    trimmed.push(artifact.file);
    selected = selected.filter((item) => item !== artifact);
    final = candidate(selected);
  }

  const invariants = checkSafetyInvariants({
    ...invariantInput, inventory, pack: original.size, trimmedPack: trimmed.length ? final.size : undefined,
  });
  const report: PackBuildReport = {
    _license: metadataLicense, distribution,
    manifest: { path: "manifest.json", class: "S", bytes: final.size.manifestBytes },
    files: final.manifest.files, attribution,
    excluded: excludedInputs.map(({ path, source }) => ({ path, sourceId: source.id, reason: holdExclusion })),
    trimmed, pmtilesLayerChecks: pmtilesLayerChecks.length ? pmtilesLayerChecks : undefined,
    counts: {
      zones: zones.output.length, safePoints: points.output.length, graphNodes: graph.output.nodes.length,
      graphEdges: graph.output.edges.length, routes: routes?.output.length ?? 0, waveArrival: wave?.output.length ?? 0,
    },
    invariants,
    budget: {
      limitBytes: SEASIDE_PACK_BUDGET_BYTES, originalBytes: original.size.totalBytes, manifestBytes: final.size.manifestBytes,
      totalBytes: final.size.totalBytes, ok: final.size.totalBytes <= SEASIDE_PACK_BUDGET_BYTES,
    },
    previousBuild: options.previousManifest && compareFiles(options.previousManifest.files, final.manifest.files),
  };
  await writeDirectory(auditDir, async (temporary) => {
    await writeFile(join(temporary, "source-manifest.json"), auditJson({
      _license: metadataLicense, bounds, config: inputs.config,
      sources: inputs.artifacts.map((input) => ({
        ...input.source, ...license(input), status: held(input) ? holdExclusion
          : trimmed.some(({ path }) => path === input.path) ? "trimmed: 25 MB budget" : "used",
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
    for (const artifact of selected) await writeArtifact(temporary, artifact);
    await writeFile(join(temporary, "manifest.json"), json(manifest));
  });
  return { manifest, report, outDir, auditDir };
}
