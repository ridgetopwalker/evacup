import { describe, expect, it } from "vitest";
import type { AreaGeometry, RoutingGraph, SafePoint } from "../src/index.js";
import { createRouter } from "../src/index.js";

const graph: RoutingGraph = {
  nodes: [
    { id: "a", coordinates: [0, 0], elevationM: 0 },
    { id: "b", coordinates: [0, 0.001], elevationM: 10 },
    { id: "c", coordinates: [0.001, 0.001], elevationM: 10 },
  ],
  edges: [
    { id: "ab", from: "a", to: "b", lengthM: 100, modes: ["walk", "drive"], flags: [], name: "North" },
    { id: "bc", from: "b", to: "c", lengthM: 100, modes: ["walk", "drive"], flags: [], name: "East" },
  ],
};
const point = (node: number): SafePoint => ({
  id: graph.nodes[node].id, coordinates: graph.nodes[node].coordinates,
  nodeId: graph.nodes[node].id, sourceId: "synthetic", kind: "assembly-area",
});

describe("router", () => {
  it("respects edge direction and reports the snapped distance when unreachable", () => {
    const router = createRouter(graph, [point(0)]);
    expect(router.route({ start: graph.nodes[2].coordinates, mode: "walk" }))
      .toEqual({ status: "unreachable", snapDistanceM: 0 });
  });

  it("applies the grade hook in travel direction and generates turn hints from geometry", () => {
    const grades: number[] = [];
    const router = createRouter(graph, [point(2)], { walkSpeedFactor: (grade) => {
      grades.push(grade);
      return grade > 0 ? 0.5 : 1;
    } });
    const result = router.route({ start: [0, 0], mode: "walk", walkSpeedMps: 1 });
    expect(grades).toEqual([0, 0.1]);
    expect(result).toMatchObject({
      status: "ok", pathNodeIds: ["a", "b", "c"], etaSeconds: 300, distanceM: 200,
      steps: [
        { maneuver: "start", edgeName: "North", distanceM: 100 },
        { maneuver: "turn-right", edgeName: "East", distanceM: 100 },
        { maneuver: "arrive", distanceM: 0 },
      ],
    });
  });

  it("slows the default walking profile uphill while keeping drive time independent of grade", () => {
    const router = createRouter(graph, [point(2)]);
    const walk = router.route({ start: [0, 0], mode: "walk" });
    const drive = router.route({ start: [0, 0], mode: "drive" });
    expect(drive).toMatchObject({ status: "ok", etaSeconds: 24 });
    if (walk.status !== "ok") throw new Error("Expected a walking route");
    expect(walk.etaSeconds).toBeGreaterThan(200 / 1.12);
  });

  it("excludes built-in closures and respects missing targets or invalid requests", () => {
    const closed: RoutingGraph = { ...graph, edges: [{ ...graph.edges[0], flags: ["closed"] }, graph.edges[1]] };
    const start = { start: [0, 0] as const, mode: "walk" as const };
    expect(createRouter(closed, [point(2)]).route(start)).toMatchObject({ status: "unreachable" });
    expect(createRouter(graph, [{ ...point(2), nodeId: "missing" }]).route(start)).toMatchObject({ status: "unreachable" });
    expect(createRouter(graph, [point(2)]).route({ ...start, walkSpeedMps: 0 })).toMatchObject({ status: "unreachable" });
    expect(createRouter({ nodes: [], edges: [] }, []).route(start)).toEqual({ status: "unreachable" });
  });

  it("prefers a path out of the zone that does not move deeper when that path exists", () => {
    const hazardZone: AreaGeometry = {
      type: "Polygon",
      coordinates: [[[-0.02, -0.0001], [0.02, -0.0001], [0.02, 0.02], [-0.02, 0.02], [-0.02, -0.0001]]],
    };
    const extra = { id: "d", coordinates: [0, -0.001] as const, elevationM: 0 };
    const exitGraph: RoutingGraph = {
      nodes: [...graph.nodes, extra],
      edges: [...graph.edges, { id: "ad", from: "a", to: "d", lengthM: 500, modes: ["walk"], flags: [] }],
    };
    const outside = { ...point(0), id: "outside", nodeId: extra.id, coordinates: extra.coordinates };
    const start = { start: [0, 0] as const, mode: "walk" as const };
    const router = createRouter(exitGraph, [point(2), outside], { hazardZone });
    expect(router.route(start)).toMatchObject({ status: "ok", targetSafePointId: "outside" });
    expect(router.route({ ...start, closedEdgeIds: ["ad"] })).toMatchObject({ status: "ok", targetSafePointId: "c" });
    const computed = { ...point(2), kind: "computed-boundary-node" } as const;
    expect(createRouter(exitGraph, [computed], { hazardZone }).route(start)).toMatchObject({ status: "unreachable" });
  });
});
