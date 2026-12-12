/**
 * Build-time invariant checks ("T2" in the pack builder) that a generated pack
 * kept every piece of evacuation-critical source data it should have.
 *
 * Terms:
 * - Class S file: evacuation-critical data (zones, evacuation points, graph,
 *   inventories). It must never be dropped or altered to fit the size budget.
 * - Class H file: helpful extras (hillshade, labels) that may be trimmed.
 * - Conservation: every source feature that intersects the pack area must either
 *   appear in the output or be listed as an exclusion with a reason.
 * - VES: vertical evacuation structure, a building or berm people climb when
 *   high ground is too far. Only VES confirmed as built may appear.
 *
 * Failures are collected, not thrown, so one build report lists every problem.
 * See docs/PACK-BUILDER.md.
 */
import { distanceToLineString, pointInPolygon } from "../geo/index.js";
import type {
  LngLat, SafetyGeometry, SafetyInvariantFailure, SafetyInvariantInput, SafetyInvariantResult, SafetyInvariantWarning,
  SafetyInventoryLayer, SafetyPackSize,
} from "../types.js";
import { isAreaGeometry, isLngLat } from "../validation.js";

// Maximum download size in bytes, manifest and signature included. The value is
// the "preview budget" stated in docs/PACK-BUILDER.md; its derivation is not
// recorded in the repo.
export const PACK_BUDGET_BYTES = 27_640_539;
// How far (meters) a retained line or polygon vertex may move from the clipped
// source during processing (for example coordinate rounding) and still count as faithful.
export const SAFETY_GEOMETRY_TOLERANCE_M = 2;

/**
 * Accounts for every feature of one source layer: inputs = outputs + exclusions,
 * with no duplicates, no output that did not come from an input, and a reason
 * for every exclusion. A silent loss here could mean a missing zone or point.
 */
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

/**
 * Normalizes polygons and lines into a list of parts, each a list of paths
 * (polygon rings or line strings). Returns null for unsupported or malformed
 * geometry so the caller records a failure.
 */
function geometryPaths(geometry: SafetyGeometry): readonly GeometryPart[] | null {
  if (isAreaGeometry(geometry)) {
    return geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates;
  }
  if (geometry.type !== "LineString" && geometry.type !== "MultiLineString") return null;
  const paths = geometry.type === "LineString" ? [geometry.coordinates] : geometry.coordinates;
  return paths.length && paths.every((path) => path.length >= 2 && path.every(isLngLat)) ? [paths] : null;
}

/**
 * Two paths match if identical, or if every vertex of each lies within the
 * tolerance of the other path (a symmetric check, so neither side may add or
 * lose a stretch of shape).
 */
function pathsWithinTolerance(source: readonly LngLat[], output: readonly LngLat[]): boolean {
  if (source.length === output.length
    && source.every(([lng, lat], index) => lng === output[index][0] && lat === output[index][1])) return true;
  return source.every((point) => distanceToLineString(point, output) <= SAFETY_GEOMETRY_TOLERANCE_M)
    && output.every((point) => distanceToLineString(point, source) <= SAFETY_GEOMETRY_TOLERANCE_M);
}

/**
 * Compares each retained feature's geometry with its clipped source: same type
 * family, same number of parts and paths, shapes within tolerance. For zone
 * polygons it also requires that a fixed set of test points get the same
 * inside/outside answer from source and output, which catches flipped rings or
 * lost holes that a shape-distance check could miss. Every feature the
 * inventory says needs a geometry comparison must have had one.
 */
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

/**
 * Breadth-first search along directed edges from the designated evacuation
 * start nodes (inside the zone), once for walking and once for driving.
 * Returns separate sets by mode. A start node counts as reachable
 * only if an edge from another reachable node leads back into it.
 */
function reachableNodes(input: SafetyInvariantInput, failures: SafetyInvariantFailure[]) {
  const { graph, evacuationStartNodeIds } = input;
  const nodes = new Set(graph.nodes.filter((node) => isLngLat(node.coordinates)
    && Number.isFinite(node.elevationM)).map(({ id }) => id));
  const starts = evacuationStartNodeIds.filter((id) => nodes.has(id));
  if (starts.length !== evacuationStartNodeIds.length) {
    failures.push({ code: "safe-point-reachability", message: "An evacuation start node is missing or invalid" });
  }
  const edges = graph.edges.filter(({ from, to, lengthM, flags }) =>
    nodes.has(from) && nodes.has(to) && Number.isFinite(lengthM) && lengthM > 0 && !flags.includes("closed"));
  const reachable = { walk: new Set<string>(), drive: new Set<string>() };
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
    // The array grows while iterating, which makes this loop a simple FIFO queue.
    for (const node of queue) {
      for (const to of outgoing.get(node) ?? []) {
        if (to !== node) reachable[mode].add(to);
        if (visited.has(to)) continue;
        visited.add(to);
        queue.push(to);
      }
    }
  }
  return reachable;
}

/**
 * Checks official evacuation points against their source inventory:
 * - each official record matches a source feature, and is present in the pack
 *   exactly when its feature is in the output;
 * - each one is reachable by road or path from an evacuation start, or carries
 *   a written reason why not;
 * - points reachable only by driving are reported as warnings;
 * - any VES point is backed by an official record saying it is built.
 */
function checkSafePoints(
  input: SafetyInvariantInput, failures: SafetyInvariantFailure[], warnings: SafetyInvariantWarning[],
): void {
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
      const nodeId = present && isLngLat(point.coordinates) && point.nodeId;
      const canWalk = Boolean(nodeId && reachable.walk.has(nodeId));
      const canDrive = Boolean(nodeId && reachable.drive.has(nodeId));
      if (!canWalk && !canDrive && !unreachableReason?.trim()) {
        failures.push({
          code: "safe-point-reachability", sourceId: layer.sourceId, featureId,
          message: "Official safe point needs a route from an evacuation start or an unreachable reason",
        });
      }
      if (canDrive && !canWalk) {
        warnings.push({
          code: "drive-only-reachability", sourceId: layer.sourceId, featureId,
          message: "Official evacuation point is reachable from an evacuation start only by driving",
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

/** Sums the manifest and file sizes, flagging malformed or duplicate file entries. */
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

/**
 * Enforces the download budget. If the builder trimmed the pack to fit, the
 * trimmed version is the one measured, and trimming may only remove or shrink
 * class H files: every class S file must be byte-identical, and nothing may be
 * added or reclassified.
 */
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
  const warnings: SafetyInvariantWarning[] = [];
  const sources = new Set<string>();
  for (const layer of input.inventory.layers) {
    if (sources.has(layer.sourceId)) {
      failures.push({ code: "conservation", message: "Duplicate safety source layer", sourceId: layer.sourceId });
    }
    sources.add(layer.sourceId);
    checkConservation(layer, failures);
  }
  checkGeometry(input, failures);
  checkSafePoints(input, failures, warnings);
  checkBudget(input, failures);
  const report = warnings.length ? { warnings } : {};
  return failures.length ? { ok: false, failures, ...report } : { ok: true, failures: [], ...report };
}
