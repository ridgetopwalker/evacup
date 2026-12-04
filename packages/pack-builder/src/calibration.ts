import { createHash } from "node:crypto";
import { createRouter, haversineDistance, pointInPolygon } from "@evacup/core";
import type { AreaGeometry, LngLat, PackManifest, RouteResult, RoutingGraph, SafePoint, ZoneSet } from "@evacup/core";
import type {
  CalibrationDesign, CalibrationOracle, CalibrationReference, CalibrationStart, ComparisonScenario,
} from "./calibration-input.js";
import { dogamiDisclaimer } from "./licenses.js";

const flatSpeedsMps = { default: 1.12, comparison: 1.22 } as const;
type Pace = keyof typeof flatSpeedsMps;
type ByPace<T> = Readonly<Record<Pace, T>>;
type PackIdentity = Pick<PackManifest, "packId" | "builtAt" | "packVersion">;
type IndexedComparison = Omit<ComparisonScenario, "samples"> & {
  readonly samples: ReadonlyMap<string, ComparisonScenario["samples"][number]>;
};

type CalibrationRoute = { readonly snapDistanceM?: number } & (
  { readonly status: "unreachable" } | {
    readonly status: "ok";
    readonly coordinates: readonly LngLat[];
    readonly distanceM: number;
    readonly etaSeconds: number;
  }
);

interface Comparison {
  readonly reachable?: boolean;
  readonly etaSeconds?: number;
  readonly distanceM?: number;
  readonly results: ByPace<{
    readonly reachable: boolean;
    readonly etaDifferenceSeconds?: number;
    readonly distanceDifferenceM?: number;
    readonly destinationOffsetM?: number;
  }>;
}

interface Summary {
  readonly reachability: {
    readonly count: number;
    readonly agreed: number;
    readonly agreementRate: number | null;
    readonly falseReachable: number;
    readonly falseUnreachable: number;
  };
  readonly etaDifferenceSeconds: ErrorStats;
  readonly distanceDifferenceM: ErrorStats;
  readonly destinationOffsetM: ErrorStats;
}

type ErrorStats = { readonly count: 0 } | {
  readonly count: number;
  readonly mean: number;
  readonly meanAbsolute: number;
  readonly min: number;
  readonly max: number;
};

interface CalibrationRow {
  readonly startId: string;
  readonly routes: ByPace<CalibrationRoute>;
  readonly reference?: Comparison;
  readonly oracle?: Comparison;
}

interface ScenarioReport {
  readonly id: string;
  readonly closedEdgeCount: number;
  readonly rows: readonly CalibrationRow[];
  readonly reference?: { readonly timeLimitSeconds?: number; readonly summary: ByPace<Summary> };
  readonly oracle?: { readonly timeLimitSeconds?: number; readonly summary: ByPace<Summary> };
}

export interface WalkTimeCalibrationInput {
  readonly graph: RoutingGraph;
  readonly safePoints: readonly SafePoint[];
  readonly zones: ZoneSet;
  /** The optional manifest license is accepted for compatibility. Credits use per-source attribution. */
  readonly pack?: PackIdentity & Pick<PackManifest, "license" | "attribution">;
  readonly design: CalibrationDesign;
  readonly reference: CalibrationReference;
  readonly oracle?: CalibrationOracle;
}

export interface WalkTimeCalibrationReport {
  readonly version: 1;
  readonly distribution: "local-only";
  readonly dogami?: {
    readonly license: string;
    readonly licenseUrl?: string;
    readonly attribution: string;
    readonly disclaimer: string;
  };
  readonly pack?: PackIdentity;
  readonly seed: number;
  readonly starts: readonly CalibrationStart[];
  readonly flatSpeedsMps: typeof flatSpeedsMps;
  readonly reference: Pick<CalibrationReference, "source" | "version" | "name">;
  readonly oracle?: Pick<CalibrationOracle, "engine" | "version" | "synthetic" | "name">;
  readonly scenarios: readonly ScenarioReport[];
  readonly recommendation: string;
}

function indexBy<T>(values: readonly T[], getId: (value: T) => string, label: string): Map<string, T> {
  const indexed = new Map<string, T>();
  for (const value of values) {
    const id = getId(value);
    if (indexed.has(id)) throw new Error("Duplicate " + label + ": " + id);
    indexed.set(id, value);
  }
  return indexed;
}

function indexComparisons(
  scenarios: readonly ComparisonScenario[], scenarioIds: ReadonlySet<string>, startIds: ReadonlySet<string>, label: string,
): Map<string, IndexedComparison> {
  return indexBy(scenarios.map((scenario) => {
    if (!scenarioIds.has(scenario.id)) throw new Error("Unknown " + label + " scenario: " + scenario.id);
    const samples = indexBy(scenario.samples, ({ startId }) => startId, label + " start in " + scenario.id);
    for (const startId of samples.keys()) {
      if (!startIds.has(startId)) throw new Error("Unknown " + label + " start: " + startId);
    }
    return { ...scenario, samples };
  }), ({ id }) => id, label + " scenario");
}

function localZone(zones: ZoneSet): AreaGeometry {
  const polygons = zones.zones.flatMap((zone) => {
    if (zone.hazard !== "tsunami" || zone.tsunamiSource !== "local" || zone.outsideHazard) return [];
    return zone.geometry.type === "Polygon" ? [zone.geometry.coordinates] : zone.geometry.coordinates;
  });
  if (polygons.length === 0) throw new Error("The pack has no Local tsunami evacuation zone");
  return { type: "MultiPolygon", coordinates: polygons };
}

function dogamiSourceNotice({ reference, pack, zones }: WalkTimeCalibrationInput): WalkTimeCalibrationReport["dogami"] {
  const routeReference = reference.source === "dogami-o-15-02";
  const metadata = routeReference
    ? pack?.attribution?.find(({ files }) => files.includes("routes.json"))
    : zones._license;
  if (metadata?.disclaimer?.startsWith(dogamiDisclaimer)) {
    const { license, licenseUrl, attribution, disclaimer } = metadata;
    return { license, licenseUrl, attribution, disclaimer };
  }
  if (routeReference) {
    return {
      license: "License metadata unavailable",
      attribution: `Evacuation routes from Oregon DOGAMI, Open-File Report O-15-02 (${reference.version}).`,
      disclaimer: dogamiDisclaimer,
    };
  }
  return undefined;
}

/** Project routes to geometry and measures so the report stores no graph or safe-point IDs. */
function routeMetrics(route: RouteResult): CalibrationRoute {
  if (route.status === "unreachable") return { status: route.status, snapDistanceM: route.snapDistanceM };
  const { status, coordinates, distanceM, etaSeconds, snapDistanceM } = route;
  return { status, coordinates, distanceM, etaSeconds, snapDistanceM };
}

function comparison(
  scenario: IndexedComparison | undefined, start: CalibrationStart, routes: ByPace<CalibrationRoute>,
): Comparison | undefined {
  if (!scenario) return undefined;
  const { timeLimitSeconds: limit, reachableArea } = scenario;
  const { reachable: observedReachability, etaSeconds, distanceM, destination } = scenario.samples.get(start.id) ?? {};
  const reachable = observedReachability
    ?? (reachableArea && pointInPolygon(start.coordinates, reachableArea))
    ?? (etaSeconds === undefined ? undefined : limit === undefined || etaSeconds <= limit);
  if (reachable === undefined && distanceM === undefined && destination === undefined) return undefined;
  function compareRoute(route: CalibrationRoute): Comparison["results"][Pace] {
    if (route.status === "unreachable") return { reachable: false };
    return {
      reachable: limit === undefined || route.etaSeconds <= limit,
      etaDifferenceSeconds: etaSeconds === undefined ? undefined : route.etaSeconds - etaSeconds,
      distanceDifferenceM: distanceM === undefined ? undefined : route.distanceM - distanceM,
      destinationOffsetM: destination === undefined ? undefined
        : haversineDistance(route.coordinates[route.coordinates.length - 1], destination),
    };
  }
  return {
    reachable, etaSeconds, distanceM,
    results: { default: compareRoute(routes.default), comparison: compareRoute(routes.comparison) },
  };
}

function errorStats(values: readonly number[]): ErrorStats {
  if (values.length === 0) return { count: 0 };
  let sum = 0;
  let sumAbsolute = 0;
  let min = Infinity;
  let max = -Infinity;
  for (const value of values) {
    sum += value;
    sumAbsolute += Math.abs(value);
    min = Math.min(min, value);
    max = Math.max(max, value);
  }
  return { count: values.length, mean: sum / values.length, meanAbsolute: sumAbsolute / values.length, min, max };
}

function summarize(rows: readonly CalibrationRow[], source: "reference" | "oracle", pace: Pace): Summary {
  let count = 0;
  let agreed = 0;
  let falseReachable = 0;
  let falseUnreachable = 0;
  const times: number[] = [];
  const distances: number[] = [];
  const offsets: number[] = [];
  for (const row of rows) {
    const compared = row[source];
    if (!compared) continue;
    const result = compared.results[pace];
    if (compared.reachable !== undefined) {
      count++;
      if (compared.reachable === result.reachable) agreed++;
      else if (result.reachable) falseReachable++;
      else falseUnreachable++;
    }
    if (result.etaDifferenceSeconds !== undefined) times.push(result.etaDifferenceSeconds);
    if (result.distanceDifferenceM !== undefined) distances.push(result.distanceDifferenceM);
    if (result.destinationOffsetM !== undefined) offsets.push(result.destinationOffsetM);
  }
  return {
    reachability: { count, agreed, agreementRate: count ? agreed / count : null, falseReachable, falseUnreachable },
    etaDifferenceSeconds: errorStats(times), distanceDifferenceM: errorStats(distances), destinationOffsetM: errorStats(offsets),
  };
}

export function referenceName(reference: WalkTimeCalibrationReport["reference"]): string {
  return reference.name ?? {
    synthetic: "Synthetic reference", "dogami-o-15-02": "DOGAMI O-15-02", regional: "Regional reference",
  }[reference.source];
}

function recommend(scenarios: readonly ScenarioReport[], reference: CalibrationReference, oracle?: CalibrationOracle): string {
  const retain = "Retain 1.12 m/s and the current grade factor.";
  if (reference.source === "synthetic" || !oracle || oracle.synthetic) {
    const dataset = reference.name || reference.source !== "synthetic" ? referenceName(reference) : "an official regional dataset";
    const oracleName = oracle ? "an independent " + (oracle.name ?? oracle.engine) + " run" : "an independent regional oracle run";
    return retain + ` Evaluate the model with ${dataset} and ${oracleName}.`;
  }
  const summaries = (source: "reference" | "oracle") => scenarios.flatMap((scenario) => {
    const summary = scenario[source]?.summary;
    return summary ? [summary] : [];
  });
  const official = summaries("reference");
  const independent = summaries("oracle");
  if (![official, independent].every((source) => source.some(({ default: baseline, comparison }) =>
    baseline.etaDifferenceSeconds.count > 0 && comparison.etaDifferenceSeconds.count > 0))) {
    return retain + " Both sources need paired route times to evaluate the alternate flat speed.";
  }
  const all = [...official, ...independent];
  const timeErrors = all.flatMap(({ default: baseline, comparison }) => {
    const a = baseline.etaDifferenceSeconds;
    const b = comparison.etaDifferenceSeconds;
    return "meanAbsolute" in a && "meanAbsolute" in b ? [b.meanAbsolute - a.meanAbsolute] : [];
  });
  if (timeErrors.some((change) => change < 0) && timeErrors.every((change) => change <= 0)
    && all.every(({ default: baseline, comparison }) =>
      baseline.etaDifferenceSeconds.count === comparison.etaDifferenceSeconds.count
      && comparison.reachability.falseReachable <= baseline.reachability.falseReachable
      && comparison.reachability.falseUnreachable <= baseline.reachability.falseUnreachable)) {
    return "Consider 1.22 m/s with the current grade factor for independent review. "
      + "It lowered mean absolute ETA error in at least one comparison with no increase in the others or in reachability errors.";
  }
  return retain + " The 1.22 m/s run did not improve paired ETA error consistently with the observed reachability.";
}

/** Run both paces with the existing core grade model and compare local observations in memory. */
export function calibrateWalkTime(input: WalkTimeCalibrationInput): WalkTimeCalibrationReport {
  const { graph, safePoints, zones, design, reference, oracle, pack } = input;
  if (!Number.isInteger(design.seed) || design.seed < 0 || design.seed > 0xffffffff) {
    throw new Error("Expected an unsigned 32-bit seed");
  }
  if (!Number.isSafeInteger(design.sampleCount) || design.sampleCount < 1 || design.sampleCount > design.candidates.length) {
    throw new Error("sampleCount must be a positive integer no greater than the number of candidates");
  }
  if (design.scenarios.length === 0) throw new Error("Expected at least one scenario");
  const hazardZone = localZone(zones);
  const candidates = indexBy(design.candidates, ({ id }) => id, "start candidate");
  const starts = [...candidates.values()].map(({ id, coordinates }) => {
    if (!pointInPolygon(coordinates, hazardZone)) throw new Error("Start outside the Local zone: " + id);
    const rank = createHash("sha256").update(design.seed + ":" + id).digest("hex");
    return { start: { id, coordinates }, rank };
  }).sort((a, b) => a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : 0)
    .slice(0, design.sampleCount).map(({ start }) => start);

  const scenarioIds = new Set(indexBy(design.scenarios, ({ id }) => id, "scenario").keys());
  const startIds = new Set(candidates.keys());
  const referenceByScenario = indexComparisons(reference.scenarios, scenarioIds, startIds, "reference");
  const oracleByScenario = indexComparisons(oracle?.scenarios ?? [], scenarioIds, startIds, "oracle");
  const graphEdges = new Set(graph.edges.map(({ id }) => id));
  const router = createRouter(graph, safePoints, { hazardZone });
  const scenarios = design.scenarios.map(({ id, closedEdgeIds }): ScenarioReport => {
    const closed = indexBy(closedEdgeIds, (edge) => edge, "closed edge in " + id);
    for (const edge of closed.keys()) {
      if (!graphEdges.has(edge)) throw new Error("Unknown closed edge in " + id + ": " + edge);
    }
    const referenceScenario = referenceByScenario.get(id);
    const oracleScenario = oracleByScenario.get(id);
    const rows = starts.map((start): CalibrationRow => {
      const request = { start: start.coordinates, mode: "walk", closedEdgeIds } as const;
      const routes = {
        default: routeMetrics(router.route(request)),
        comparison: routeMetrics(router.route({ ...request, walkSpeedMps: flatSpeedsMps.comparison })),
      };
      return {
        startId: start.id, routes,
        reference: comparison(referenceScenario, start, routes), oracle: comparison(oracleScenario, start, routes),
      };
    });
    const sourceSummary = (scenario: IndexedComparison | undefined, source: "reference" | "oracle") => scenario && ({
      timeLimitSeconds: scenario.timeLimitSeconds,
      summary: { default: summarize(rows, source, "default"), comparison: summarize(rows, source, "comparison") },
    });
    return {
      id, closedEdgeCount: closed.size, rows,
      reference: sourceSummary(referenceScenario, "reference"),
      oracle: sourceSummary(oracleScenario, "oracle"),
    };
  });
  return {
    version: 1, distribution: "local-only",
    dogami: dogamiSourceNotice(input),
    pack: pack && { packId: pack.packId, builtAt: pack.builtAt, packVersion: pack.packVersion },
    seed: design.seed, starts, flatSpeedsMps: { ...flatSpeedsMps },
    reference: { source: reference.source, version: reference.version, name: reference.name },
    oracle: oracle && { engine: oracle.engine, version: oracle.version, synthetic: oracle.synthetic, name: oracle.name },
    scenarios, recommendation: recommend(scenarios, reference, oracle),
  };
}
