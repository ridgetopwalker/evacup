import { distanceToLineString, pointInPolygon } from "../geo/index.js";
import type {
  LngLat, SafetyGeometry, SafetyInvariantFailure, SafetyInvariantInput, SafetyInvariantResult,
  SafetyInventoryLayer, SafetyPackSize,
} from "../types.js";
import { isAreaGeometry, isLngLat } from "../validation.js";

export const PACK_BUDGET_BYTES = 27_640_539;
/** @deprecated Use PACK_BUDGET_BYTES. */
export const SEASIDE_PACK_BUDGET_BYTES = PACK_BUDGET_BYTES;
export const SAFETY_GEOMETRY_TOLERANCE_M = 2;

function checkConservation(layer: SafetyInventoryLayer, failures: SafetyInvariantFailure[]): void {
  const { sourceId, dataset, version, inputFeatureIds, outputFeatureIds, exclusions } = layer;
  const input = new Set(inputFeatureIds);
  const output = new Set(outputFeatureIds);
  const excluded = new Set(exclusions.map(({ featureId }) => featureId));
  const fail = (message: string, featureId?: string) => {
    failures.push({ code: "conservation", message, sourceId, featureId });
  };
  if (![sourceId, dataset, version].every((value) => value.trim())) fail("Missing source metadata");
  if (input.size !== inputFeatureIds.length || output.size !== outputFeatureIds.length
    || excluded.size !== exclusions.length) fail("Duplicate feature IDs in the inventory");
  for (const { featureId, reason } of exclusions) {
    if (!input.has(featureId) || output.has(featureId) || !reason.trim()) {
      fail("An exclusion must name an intersecting input absent from the output and give a reason", featureId);
    }
  }
  for (const featureId of input) {
    if (!featureId.trim() || (!output.has(featureId) && !excluded.has(featureId))) {
      fail("Intersecting input is missing from the output or has an empty ID", featureId);
    }
  }
  for (const featureId of output) {
    if (!input.has(featureId)) fail("Output feature has no matching input", featureId);
  }
}

type GeometryPart = readonly (readonly LngLat[])[];

function geometryPaths(geometry: SafetyGeometry): readonly GeometryPart[] | null {
  if (isAreaGeometry(geometry)) {
    return geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates;
  }
  if (geometry.type !== "LineString" && geometry.type !== "MultiLineString") return null;
  const paths = geometry.type === "LineString" ? [geometry.coordinates] : geometry.coordinates;
  return paths.length && paths.every((path) => path.length >= 2 && path.every(isLngLat)) ? [paths] : null;
}

function pathsWithinTolerance(source: readonly LngLat[], output: readonly LngLat[]): boolean {
  if (source.length === output.length
    && source.every(([lng, lat], index) => lng === output[index][0] && lat === output[index][1])) return true;
  return source.every((point) => distanceToLineString(point, output) <= SAFETY_GEOMETRY_TOLERANCE_M)
    && output.every((point) => distanceToLineString(point, source) <= SAFETY_GEOMETRY_TOLERANCE_M);
}

function checkGeometry(input: SafetyInvariantInput, failures: SafetyInvariantFailure[]): void {
  const outputIds = new Map(input.inventory.layers.map((layer) => [layer.sourceId, new Set(layer.outputFeatureIds)]));
  const checkedIds = new Map(input.inventory.layers.map((layer) => [layer.sourceId, new Set<string>()]));
  const validTestPoints = input.zoneTestPoints.length > 0 && input.zoneTestPoints.every(isLngLat);
  for (const { sourceId, featureId, source, output } of input.geometryChecks) {
    const sourcePaths = geometryPaths(source);
    const outputPaths = output && geometryPaths(output);
    const sourceIsArea = isAreaGeometry(source);
    const outputIsArea = isAreaGeometry(output);
    if (!outputIds.get(sourceId)?.has(featureId) || !sourcePaths || !outputPaths || sourceIsArea !== outputIsArea
      || sourcePaths.length !== outputPaths.length
      || !sourcePaths.every((part, index) => part.length === outputPaths[index].length
        && part.every((path, pathIndex) => pathsWithinTolerance(path, outputPaths[index][pathIndex])))) {
      failures.push({
        code: "geometry-fidelity", sourceId, featureId,
        message: "Retained geometry must preserve its parts within 2 m of the clipped source",
      });
    }
    checkedIds.get(sourceId)?.add(featureId);
    if (sourceIsArea && outputIsArea && (!validTestPoints
      || input.zoneTestPoints.some((point) => pointInPolygon(point, source) !== pointInPolygon(point, output)))) {
      failures.push({
        code: "zone-classification", sourceId, featureId,
        message: "Source and output must agree at the fixed zone test points",
      });
    }
  }
  for (const { sourceId, geometryFeatureIds } of input.inventory.layers) {
    for (const featureId of geometryFeatureIds ?? []) {
      if (!checkedIds.get(sourceId)?.has(featureId)) {
        failures.push({ code: "geometry-fidelity", sourceId, featureId, message: "Missing geometry comparison" });
      }
    }
  }
}

function reachableNodes(input: SafetyInvariantInput, failures: SafetyInvariantFailure[]): Set<string> {
  const { graph, evacuationStartNodeIds } = input;
  const nodes = new Set(graph.nodes.filter((node) => isLngLat(node.coordinates)
    && Number.isFinite(node.elevationM)).map(({ id }) => id));
  const starts = evacuationStartNodeIds.filter((id) => nodes.has(id));
  if (starts.length !== evacuationStartNodeIds.length) {
    failures.push({ code: "safe-point-reachability", message: "An evacuation start node is missing or invalid" });
  }
  const edges = graph.edges.filter(({ from, to, lengthM, flags }) =>
    nodes.has(from) && nodes.has(to) && Number.isFinite(lengthM) && lengthM > 0 && !flags.includes("closed"));
  const reachable = new Set<string>();
  for (const mode of ["walk", "drive"] as const) {
    const outgoing = new Map<string, string[]>();
    for (const { from, to, modes } of edges) {
      if (!modes.includes(mode)) continue;
      const targets = outgoing.get(from) ?? [];
      targets.push(to);
      outgoing.set(from, targets);
    }
    const visited = new Set(starts);
    const queue = [...visited];
    for (const node of queue) {
      for (const to of outgoing.get(node) ?? []) {
        if (to !== node) reachable.add(to);
        if (visited.has(to)) continue;
        visited.add(to);
        queue.push(to);
      }
    }
  }
  return reachable;
}

function checkSafePoints(input: SafetyInvariantInput, failures: SafetyInvariantFailure[]): void {
  const reachable = reachableNodes(input, failures);
  const points = new Map(input.safePoints.map((point) => [point.id, point]));
  const officialIds = new Set<string>();
  const builtVes = new Map<string, string>();
  for (const layer of input.inventory.layers) {
    const sourceIds = new Set(layer.inputFeatureIds);
    const outputIds = new Set(layer.outputFeatureIds);
    for (const record of layer.officialSafePoints ?? []) {
      const { safePointId, featureId, unreachableReason } = record;
      const point = points.get(safePointId);
      const present = point?.sourceId === layer.sourceId;
      if (!sourceIds.has(featureId) || !safePointId.trim() || officialIds.has(safePointId)
        || present !== outputIds.has(featureId)) {
        failures.push({
          code: "safe-point-reachability", sourceId: layer.sourceId, featureId,
          message: "Official safe point does not match its source or output inventory",
        });
      } else if (record.builtVes === true && present) {
        builtVes.set(safePointId, layer.sourceId);
      }
      officialIds.add(safePointId);
      if ((!present || !isLngLat(point.coordinates) || !point.nodeId || !reachable.has(point.nodeId))
        && !unreachableReason?.trim()) {
        failures.push({
          code: "safe-point-reachability", sourceId: layer.sourceId, featureId,
          message: "Official safe point needs a route from an evacuation start or an unreachable reason",
        });
      }
    }
  }
  for (const point of input.safePoints) {
    if (point.kind === "ves" && builtVes.get(point.id) !== point.sourceId) {
      failures.push({
        code: "unbuilt-ves", sourceId: point.sourceId, featureId: point.id,
        message: "VES safe point needs an official source record confirming it is built",
      });
    }
  }
}

function measurePack({ files, manifestBytes }: SafetyPackSize, failures: SafetyInvariantFailure[]): number {
  const paths = new Set<string>();
  let bytes = manifestBytes;
  for (const file of files) {
    if (!file.path.trim() || file.path === "manifest.json" || paths.has(file.path)
      || (file.class !== "S" && file.class !== "H") || !/^[a-f\d]{64}$/i.test(file.sha256)
      || !Number.isSafeInteger(file.bytes) || file.bytes < 0) {
      failures.push({ code: "budget-input", message: "Invalid or duplicate pack file", path: file.path });
    }
    paths.add(file.path);
    bytes += file.bytes;
  }
  if (!Number.isSafeInteger(manifestBytes) || manifestBytes < 0 || !Number.isSafeInteger(bytes)) {
    failures.push({ code: "budget-input", message: "Invalid manifest or total byte count" });
  }
  return bytes;
}

function checkBudget({ pack, trimmedPack }: SafetyInvariantInput, failures: SafetyInvariantFailure[]): void {
  let bytes = measurePack(pack, failures);
  if (trimmedPack) {
    bytes = measurePack(trimmedPack, failures);
    const original = new Map(pack.files.map((file) => [file.path, file]));
    const trimmed = new Map(trimmedPack.files.map((file) => [file.path, file]));
    for (const file of pack.files) {
      const next = trimmed.get(file.path);
      if (file.class === "S" && (next?.class !== "S" || next.bytes !== file.bytes
        || next.sha256.toLowerCase() !== file.sha256.toLowerCase())) {
        failures.push({ code: "safety-file-changed", message: "Trimming changed a class-S file", path: file.path });
      }
    }
    for (const file of trimmedPack.files) {
      const before = original.get(file.path);
      if (!before || (before.class === "H" && (file.class !== "H" || file.bytes > before.bytes))) {
        failures.push({ code: "budget-input", message: "Trimming added, reclassified, or grew a file", path: file.path });
      }
    }
  }
  if (bytes > PACK_BUDGET_BYTES) {
    failures.push({ code: "budget-exceeded", message: `Pack exceeds the ${PACK_BUDGET_BYTES}-byte download budget` });
  }
}

/** Checks the builder's source inventory, final outputs, and optional H-only trim. */
export function checkSafetyInvariants(input: SafetyInvariantInput): SafetyInvariantResult {
  const failures: SafetyInvariantFailure[] = [];
  const sources = new Set<string>();
  for (const layer of input.inventory.layers) {
    if (sources.has(layer.sourceId)) {
      failures.push({ code: "conservation", message: "Duplicate safety source layer", sourceId: layer.sourceId });
    }
    sources.add(layer.sourceId);
    checkConservation(layer, failures);
  }
  checkGeometry(input, failures);
  checkSafePoints(input, failures);
  checkBudget(input, failures);
  return failures.length ? { ok: false, failures } : { ok: true, failures: [] };
}
