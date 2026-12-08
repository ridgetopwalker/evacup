/**
 * Parsers for the walk-time calibration inputs (docs/WALK-TIME-CALIBRATION.md):
 * - design: start candidates, random seed, sample count, road-closure scenarios;
 * - reference: observed times from an official or regional source;
 * - oracle: results from an independent router (Valhalla or GraphHopper).
 * Every field is validated and anything malformed is rejected.
 */
import { isAreaGeometry, isLngLat, isRecord } from "@evacup/core";
import type { AreaGeometry, LngLat } from "@evacup/core";

export interface CalibrationStart {
  readonly id: string;
  readonly coordinates: LngLat;
}

export interface CalibrationDesign {
  readonly seed: number;
  readonly sampleCount: number;
  readonly candidates: readonly CalibrationStart[];
  readonly scenarios: readonly { id: string; closedEdgeIds: readonly string[] }[];
}

interface Observation {
  readonly startId: string;
  readonly reachable?: boolean;
  readonly etaSeconds?: number;
  readonly distanceM?: number;
  readonly destination?: LngLat;
}

/**
 * Observations for one scenario. `reachableArea` is a polygon of starts that can
 * reach an assembly area within `timeLimitSeconds`, so it requires that limit.
 */
export interface ComparisonScenario {
  readonly id: string;
  readonly timeLimitSeconds?: number;
  readonly reachableArea?: AreaGeometry;
  readonly samples: readonly Observation[];
}

interface ComparisonInput {
  readonly name?: string;
  readonly version: string;
  readonly scenarios: readonly ComparisonScenario[];
}

export interface CalibrationReference extends ComparisonInput {
  readonly source: "synthetic" | "dogami-o-15-02" | "regional";
}

export interface CalibrationOracle extends ComparisonInput {
  readonly engine: "valhalla" | "graphhopper";
  readonly synthetic: boolean;
}

function record(value: unknown, label: string): Record<string, unknown> {
  if (!isRecord(value)) throw new Error("Expected an object for " + label);
  return value;
}

function list(value: unknown, label: string): unknown[] {
  if (!Array.isArray(value)) throw new Error("Expected an array for " + label);
  return value;
}

function text(value: unknown, label: string): string {
  if (typeof value !== "string" || !value.trim() || /[\r\n]/.test(value)) {
    throw new Error("Expected a nonempty single-line string for " + label);
  }
  return value;
}

function id(value: unknown, label: string): string {
  if (typeof value !== "string" || !/^[a-z0-9][a-z0-9._-]*$/i.test(value)) {
    throw new Error("Expected a stable ID for " + label);
  }
  return value;
}

function quantity(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new Error("Expected a nonnegative finite number for " + label);
  }
  return value;
}

function coordinates(value: unknown, label: string): LngLat {
  if (!isLngLat(value)) throw new Error("Expected WGS84 longitude and latitude for " + label);
  return value;
}

export function parseCalibrationDesign(value: unknown): CalibrationDesign {
  const input = record(value, "calibration design");
  const seed = quantity(input.seed, "seed");
  const sampleCount = quantity(input.sampleCount, "sampleCount");
  const candidates = list(input.candidates, "candidates").map((candidate) => {
    const start = record(candidate, "start candidate");
    const key = id(start.id, "start candidate");
    return { id: key, coordinates: coordinates(start.coordinates, "start " + key) };
  });
  const scenarios = list(input.scenarios, "scenarios").map((value) => {
    const scenario = record(value, "scenario");
    const key = id(scenario.id, "scenario");
    const closedEdgeIds = list(scenario.closedEdgeIds, "closedEdgeIds for " + key).map((edge) =>
      text(edge, "closed edge ID for " + key));
    return { id: key, closedEdgeIds };
  });
  return { seed, sampleCount, candidates, scenarios };
}

function parseComparisons(input: Record<string, unknown>): ComparisonInput {
  const name = input.name === undefined ? undefined : text(input.name, "comparison name").trim();
  const version = text(input.version, "comparison version");
  const scenarios = list(input.scenarios, "comparison scenarios").map((value) => {
    const scenario = record(value, "comparison scenario");
    const key = id(scenario.id, "comparison scenario");
    const timeLimitSeconds = scenario.timeLimitSeconds === undefined ? undefined
      : quantity(scenario.timeLimitSeconds, "timeLimitSeconds for " + key);
    const reachableArea = scenario.reachableArea;
    if (reachableArea !== undefined && (!isAreaGeometry(reachableArea) || timeLimitSeconds === undefined)) {
      throw new Error("Expected a Polygon or MultiPolygon and timeLimitSeconds for reachableArea in " + key);
    }
    const samples = list(scenario.samples, "samples for " + key).map((value) => {
      const sample = record(value, "comparison sample in " + key);
      const startId = id(sample.startId, "comparison start");
      const reachable = sample.reachable;
      if (reachable !== undefined && typeof reachable !== "boolean") {
        throw new Error("Expected a boolean reachable for " + key + "/" + startId);
      }
      const etaSeconds = sample.etaSeconds === undefined ? undefined : quantity(sample.etaSeconds, "etaSeconds for " + startId);
      const distanceM = sample.distanceM === undefined ? undefined : quantity(sample.distanceM, "distanceM for " + startId);
      const destination = sample.destination === undefined ? undefined : coordinates(sample.destination, "destination for " + startId);
      if (reachable === undefined && etaSeconds === undefined && distanceM === undefined && destination === undefined) {
        throw new Error("Empty comparison sample for " + key + "/" + startId);
      }
      return { startId, reachable, etaSeconds, distanceM, destination };
    });
    return { id: key, timeLimitSeconds, reachableArea, samples };
  });
  return { name, version, scenarios };
}

export function parseCalibrationReference(value: unknown): CalibrationReference {
  const input = record(value, "reference");
  if (input.source !== "synthetic" && input.source !== "dogami-o-15-02" && input.source !== "regional") {
    throw new Error("Expected reference source synthetic, dogami-o-15-02 or regional");
  }
  return { ...parseComparisons(input), source: input.source };
}

export function parseCalibrationOracle(value: unknown): CalibrationOracle {
  const input = record(value, "oracle");
  if (input.engine !== "valhalla" && input.engine !== "graphhopper") {
    throw new Error("Expected oracle engine valhalla or graphhopper");
  }
  if (typeof input.synthetic !== "boolean") throw new Error("Expected oracle synthetic flag");
  return { ...parseComparisons(input), engine: input.engine, synthetic: input.synthetic };
}
