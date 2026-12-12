import { describe, expect, it } from "vitest";
import { checkSafetyInvariants } from "../src/index.js";
import type { Polygon, RoutingEdge, SafetyGeometry, SafetyInvariantInput } from "../src/index.js";

const sourceId = "synthetic";
const base: SafetyInvariantInput = {
  inventory: { layers: [] },
  geometryChecks: [],
  zoneTestPoints: [],
  safePoints: [],
  graph: { nodes: [], edges: [] },
  evacuationStartNodeIds: [],
  pack: { files: [], manifestBytes: 180 },
};

function geometryInput(source: SafetyGeometry, output: SafetyGeometry): SafetyInvariantInput {
  const featureId = "shape";
  return {
    ...base,
    inventory: { layers: [{
      sourceId, dataset: "Synthetic geometry", version: "1",
      inputFeatureIds: [featureId], outputFeatureIds: [featureId], exclusions: [], geometryFeatureIds: [featureId],
    }] },
    geometryChecks: [{ sourceId, featureId, source, output }],
    zoneTestPoints: [[0.005, 0.000002], [0.02, 0.02]],
  };
}

const square: Polygon = {
  type: "Polygon",
  coordinates: [[[0, 0], [0.01, 0], [0.01, 0.01], [0, 0.01], [0, 0]]],
};

describe("safety geometry", () => {
  it("accepts sub-2 m simplification while measuring drift in both directions", () => {
    const line: SafetyGeometry = { type: "LineString", coordinates: [[0, 0], [0.01, 0]] };
    const bentLine: SafetyGeometry = { type: "LineString", coordinates: [[0, 0], [0.005, 0.00001], [0.01, 0]] };
    const farLine: SafetyGeometry = { type: "LineString", coordinates: [[0, 0], [0.005, 0.00003], [0.01, 0]] };
    expect(checkSafetyInvariants(geometryInput(bentLine, line)).ok).toBe(true);
    for (const input of [geometryInput(farLine, line), geometryInput(line, farLine)]) {
      expect(checkSafetyInvariants(input).failures).toMatchObject([{ code: "geometry-fidelity", featureId: "shape" }]);
    }
  });

  it("rejects a sub-2 m polygon change that changes containment at a fixed point", () => {
    const shifted: Polygon = {
      type: "Polygon",
      coordinates: [[[0, 0.000005], [0.01, 0.000005], [0.01, 0.01], [0, 0.01], [0, 0.000005]]],
    };
    expect(checkSafetyInvariants(geometryInput(square, square)).ok).toBe(true);
    expect(checkSafetyInvariants(geometryInput(square, shifted)).failures).toMatchObject([
      { code: "zone-classification", featureId: "shape" },
    ]);
  });

  it("requires geometry comparisons and fixed zone test points", () => {
    const input = geometryInput(square, square);
    expect(checkSafetyInvariants({ ...input, geometryChecks: [] }).failures).toMatchObject([{ code: "geometry-fidelity" }]);
    expect(checkSafetyInvariants({ ...input, zoneTestPoints: [] }).failures).toMatchObject([{ code: "zone-classification" }]);
  });
});

const approach: RoutingEdge = { id: "approach", from: "start", to: "middle", lengthM: 100, modes: ["walk"], flags: [] };
const exit: RoutingEdge = { ...approach, id: "exit", from: "middle", to: "end" };
const safePoint = { id: "assembly", sourceId, coordinates: [0.002, 0], kind: "assembly-area", nodeId: "end" } as const;
const official = { featureId: "source-assembly", safePointId: safePoint.id };
const safePointLayer = {
  sourceId, dataset: "Synthetic assembly points", version: "1",
  inputFeatureIds: [official.featureId], outputFeatureIds: [official.featureId], exclusions: [], officialSafePoints: [official],
};
const connected: SafetyInvariantInput = {
  ...base,
  inventory: { layers: [safePointLayer] },
  safePoints: [safePoint],
  graph: {
    nodes: [
      { id: "start", coordinates: [0, 0], elevationM: 2 },
      { id: "middle", coordinates: [0.001, 0], elevationM: 4 },
      { id: "end", coordinates: safePoint.coordinates, elevationM: 6 },
    ],
    edges: [approach, exit],
  },
  evacuationStartNodeIds: ["start"],
};

describe("official safe points", () => {
  it("requires a traversable directed path in a single mode from an evacuation start", () => {
    expect(checkSafetyInvariants(connected).ok).toBe(true);
    for (const edges of [
      [exit],
      [approach, { ...exit, from: "end", to: "middle" }],
      [approach, { ...exit, flags: ["closed"] as const }],
      [approach, { ...exit, modes: ["drive"] as const }],
    ]) {
      expect(checkSafetyInvariants({ ...connected, graph: { ...connected.graph, edges } }).failures).toMatchObject([
        { code: "safe-point-reachability", featureId: official.featureId },
      ]);
    }
  });

  it("accepts a reason for an unreachable point and requires conservation evidence when absent", () => {
    const recorded = {
      ...connected,
      inventory: { layers: [{
        ...safePointLayer, officialSafePoints: [{ ...official, unreachableReason: "No traversable trail in the fixture" }],
      }] },
      graph: { ...connected.graph, edges: [] },
    };
    expect(checkSafetyInvariants(recorded).ok).toBe(true);
    expect(checkSafetyInvariants({ ...recorded, safePoints: [] }).failures).toMatchObject([{ code: "safe-point-reachability" }]);
    const layer = recorded.inventory.layers[0];
    expect(checkSafetyInvariants({
      ...recorded, safePoints: [],
      inventory: { layers: [{
        ...layer, outputFeatureIds: [], exclusions: [{ featureId: official.featureId, reason: "Duplicate feature" }],
      }] },
    }).ok).toBe(true);
  });

  it("reports drive-only official points without failing the build check", () => {
    const driveEdges = [approach, exit].map((edge) => ({ ...edge, modes: ["drive"] as const }));
    const input = { ...connected, graph: { ...connected.graph, edges: driveEdges } };
    expect(checkSafetyInvariants(input)).toMatchObject({
      ok: true, failures: [], warnings: [{ code: "drive-only-reachability", sourceId, featureId: official.featureId }],
    });
    expect(checkSafetyInvariants({ ...input, graph: { ...input.graph, edges: [...driveEdges, approach, exit] } }))
      .not.toHaveProperty("warnings");
  });

  it("requires official built status before including a VES", () => {
    const ves = { ...connected, safePoints: [{ ...safePoint, kind: "ves" as const }] };
    expect(checkSafetyInvariants(ves).failures).toMatchObject([{ code: "unbuilt-ves", featureId: safePoint.id }]);
    expect(checkSafetyInvariants({
      ...ves, inventory: { layers: [{ ...safePointLayer, officialSafePoints: [{ ...official, builtVes: true }] }] },
    }).ok).toBe(true);
  });
});
