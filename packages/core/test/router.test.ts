import { describe, expect, it, vi } from "vitest";
import * as geo from "../src/geo/index.js";
import { earthRadiusM, radians } from "../src/geo/path.js";
import { indexPolygon } from "../src/geo/polygon-index.js";
import type { AreaGeometry, LngLat, RoutingGraph, SafePoint } from "../src/index.js";
import { createRouter, distanceToPolygonBoundary, pointInPolygon } from "../src/index.js";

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

function referenceDepth(point: LngLat, hazardZone: AreaGeometry): number {
  return pointInPolygon(point, hazardZone) ? distanceToPolygonBoundary(point, hazardZone) ?? 0 : 0;
}

function referenceDeeperM(shape: readonly LngLat[], hazardZone: AreaGeometry): number {
  let deeperM = 0;
  let last = referenceDepth(shape[0], hazardZone);
  for (let index = 1; index < shape.length; index++) {
    const [a, b] = [shape[index - 1], shape[index]];
    const delta = ((b[0] - a[0] + 540) % 360) - 180;
    const midpoint: LngLat = [((a[0] + delta / 2 + 540) % 360) - 180, (a[1] + b[1]) / 2];
    for (const point of [midpoint, b]) {
      const next = referenceDepth(point, hazardZone);
      deeperM += Math.max(0, next - last - 0.01);
      last = next;
    }
  }
  return deeperM;
}

describe("router", () => {
  it("limits initial snaps to 100 m by default and validates overrides", () => {
    const router = createRouter(graph, [point(2)]);
    const requestAt = (distanceM: number) => ({ start: [0, -distanceM / earthRadiusM / radians] as LngLat, mode: "walk" as const });
    expect(router.route(requestAt(99))).toMatchObject({ status: "ok", pathNodeIds: ["a", "b", "c"] });
    const far = requestAt(101);
    expect(router.route(far)).toEqual({ status: "unreachable", snapDistanceM: expect.closeTo(101, 6) });
    expect(router.route(far, { maxSnapDistanceM: 101.1 }).status).toBe("ok");
    expect(router.route({ start: [0, 0], mode: "walk" }, { maxSnapDistanceM: 0 }).status).toBe("ok");
    for (const maxSnapDistanceM of [-1, NaN, Infinity]) {
      expect(() => router.route(requestAt(0), { maxSnapDistanceM })).toThrow(RangeError);
    }
  });

  it("matches a seeded linear snap for starts and targets while searching fewer nodes", () => {
    let seed = 49613;
    const offset = () => {
      seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
      return seed / 2 ** 32 - 0.5;
    };
    const wrap = (lng: number) => ((lng + 540) % 360) - 180;
    const clusters: LngLat[] = [[-123, 46], [179.999, 0], [30, 89.99], [18, -60]];
    const samples = ([lng, lat]: LngLat): LngLat => [wrap(lng + offset() * 0.12), lat + offset() * 0.015];
    const nodes = clusters.flatMap((center, cluster) => Array.from({ length: 350 }, (_, index) => ({
      id: `${cluster}-${index}`, coordinates: samples(center), elevationM: 0,
    })));
    nodes.push(
      { id: "z", coordinates: [0, 0.0002], elevationM: 0 },
      { id: "a", coordinates: [0, -0.0002], elevationM: 0 },
      { id: "aa", coordinates: [0, -0.0002], elevationM: 0 },
    );
    const localQueries = clusters.flatMap((center) => Array.from({ length: 20 }, () => samples(center)));
    const queries: LngLat[] = [...localQueries, [0, 0], [180, 0], [-180, 0], [0, 90], [0, -90], [0, 45]];
    const reference = queries.map((query) => {
      let best = { id: "", distanceM: Infinity };
      for (const { id, coordinates } of nodes) {
        const distanceM = geo.haversineDistance(query, coordinates);
        if (distanceM < best.distanceM || (distanceM === best.distanceM && id < best.id)) best = { id, distanceM };
      }
      return best;
    });
    const destination = (id: string, coordinates: LngLat): SafePoint => ({ id, coordinates, sourceId: "test", kind: "assembly-area" });
    const distance = vi.spyOn(geo, "haversineDistance");
    try {
      const network = { nodes, edges: [] };
      const router = createRouter(network, nodes.map(({ id, coordinates }) => ({ ...destination(id, coordinates), nodeId: id })));
      for (const [index, start] of queries.entries()) {
        const { id, distanceM } = reference[index];
        expect(router.route({ start, mode: "walk" }, { maxSnapDistanceM: 21_000_000 }))
          .toMatchObject({ pathNodeIds: [id], snapDistanceM: distanceM });
      }
      for (const [index, coordinates] of localQueries.entries()) {
        const targetRouter = createRouter(network, [destination("target", coordinates)]);
        const { id } = reference[index];
        expect(targetRouter.route({ start: nodes.find((node) => node.id === id)!.coordinates, mode: "walk" }))
          .toMatchObject({ status: "ok", targetSafePointId: "target" });
      }
      expect(distance.mock.calls.length).toBeLessThan(nodes.length * localQueries.length / 2);
    } finally {
      distance.mockRestore();
    }
  });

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

  it("matches full ring scans across the antimeridian, holes, overlapping polygons, and the pole", () => {
    const hazardZone: AreaGeometry = {
      type: "MultiPolygon",
      coordinates: [
        [
          [[179, -2], [179.5, -2], [180, -2], [-179.5, -2], [-179, -2], [-179, 0],
            [-179, 2], [-179.5, 2], [180, 2], [179.5, 2], [179, 2], [179, 0], [179, -2]],
          [[179.7, -0.5], [-179.7, -0.5], [-179.7, 0.5], [179.7, 0.5], [179.7, -0.5]],
        ],
        [[[179.5, 0.75], [179.6, 0.75], [179.6, 1], [179.5, 1], [179.5, 0.75]]],
        [[[10, 89], [20, 89], [20, 90], [10, 90], [10, 89]]],
      ],
    };
    const index = indexPolygon(hazardZone);
    const samples: LngLat[] = [
      [179.49, 0.8], [179.51, 0.8], [179.7, 0], [180, 0], [-180, 1], [-178.99, 1],
      [179 - 5e-11, 1], [179 - 2e-10, 1], [100, 90], [100, 89.999], [15, 89.9],
    ];
    for (const point of samples) {
      expect(index.contains(point)).toBe(pointInPolygon(point, hazardZone));
      expect(index.distanceToBoundary(point)).toBe(distanceToPolygonBoundary(point, hazardZone));
    }
    // A ring from a different polygon is the nearest boundary for this interior point.
    const overlappingPolygon: AreaGeometry = { type: "Polygon", coordinates: hazardZone.coordinates[1] };
    expect(referenceDepth(samples[0], hazardZone)).toBe(distanceToPolygonBoundary(samples[0], overlappingPolygon));
  });

  it("chooses the same shaped edges as the full-scan depth reference", () => {
    const hazardZone: AreaGeometry = {
      type: "Polygon",
      coordinates: [[[-0.0002, 0.0008], [0.0002, 0.0008], [0.0002, 0.0012], [-0.0002, 0.0012], [-0.0002, 0.0008]]],
    };
    const start: LngLat = [-0.002, 0];
    const end: LngLat = [0.002, 0];
    const nodes = [
      { id: "start", coordinates: start, elevationM: 0 },
      { id: "end", coordinates: end, elevationM: 0 },
    ];
    const edges = [
      // All vertices are outside, but the first midpoint is inside the hazard.
      { id: "midpoint", lengthM: 100, coordinates: [start, [0.002, 0.002], end] as const },
      // Both midpoints are outside, but the interior vertex is inside the hazard.
      { id: "vertex", lengthM: 200, coordinates: [start, [0.0001, 0.001], end] as const },
      { id: "clear", lengthM: 300, coordinates: [start, end] as const },
    ].map((edge) => ({ ...edge, from: "start", to: "end", modes: ["walk"] as const, flags: [] }));
    const target: SafePoint = { id: "end", nodeId: "end", coordinates: end, sourceId: "synthetic", kind: "assembly-area" };
    const router = createRouter({ nodes, edges }, [target], { hazardZone });
    const ranked = edges.map((edge) => ({ ...edge, deeperM: referenceDeeperM(edge.coordinates, hazardZone) }))
      .sort((a, b) => a.deeperM - b.deeperM || a.lengthM - b.lengthM);
    expect(ranked.map((edge) => edge.id)).toEqual(["clear", "vertex", "midpoint"]);
    const closedEdgeIds: string[] = [];
    for (const edge of ranked) {
      expect(router.route({ start, mode: "walk", closedEdgeIds }))
        .toMatchObject({ status: "ok", distanceM: edge.lengthM, coordinates: edge.coordinates });
      closedEdgeIds.push(edge.id);
    }
  });

  it("reroutes from the fix to the selected safe point and keeps the hazard preference", () => {
    const oldStart: LngLat = [-0.003, 0];
    const current: LngLat = [-0.002, 0];
    const end: LngLat = [0.002, 0];
    const other: LngLat = [-0.002, -0.001];
    const nodes = [
      { id: "old", coordinates: oldStart, elevationM: 0 },
      { id: "current", coordinates: current, elevationM: 0 },
      { id: "end", coordinates: end, elevationM: 0 },
      { id: "other", coordinates: other, elevationM: 0 },
    ];
    const edges = [
      { id: "original", from: "old", to: "end", lengthM: 500 },
      { id: "clear", from: "current", to: "end", lengthM: 300 },
      { id: "deep", from: "current", to: "end", lengthM: 100, coordinates: [current, [0, 0.001], end] as const },
      { id: "nearby", from: "current", to: "other", lengthM: 10 },
    ].map((edge) => ({ ...edge, modes: ["walk"] as const, flags: [] }));
    const targets = nodes.slice(-2).map(({ id, coordinates }) => ({
      id, nodeId: id, coordinates, sourceId: "synthetic", kind: "assembly-area" as const,
    }));
    const hazardZone: AreaGeometry = {
      type: "Polygon",
      coordinates: [[[-0.0002, 0.0008], [0.0002, 0.0008], [0.0002, 0.0012], [-0.0002, 0.0012], [-0.0002, 0.0008]]],
    };
    const router = createRouter({ nodes, edges }, targets, { hazardZone });
    const walk = { mode: "walk" as const };
    const previous = router.route({ ...walk, start: oldStart });
    if (previous.status !== "ok") throw new Error("Expected the initial route");
    expect(previous.targetSafePointId).toBe("end");
    expect(router.route({ ...walk, start: current })).toMatchObject({ status: "ok", targetSafePointId: "other" });

    const fix = { lon: current[0], lat: 0.00005, accuracyM: 6 };
    expect(router.reroute(previous, fix, walk)).toMatchObject({
      status: "ok", targetSafePointId: "end", pathNodeIds: ["current", "end"], distanceM: 300,
    });
    expect(router.reroute(previous, fix, { ...walk, closedEdgeIds: ["clear", "deep"] }))
      .toMatchObject({ status: "unreachable", reason: "no-route" });
    expect(router.reroute(previous, fix, walk, { maxSnapDistanceM: 5 }))
      .toMatchObject({ status: "unreachable", reason: "off-graph" });
    expect(router.reroute(previous, { ...fix, lat: 0.1 }, walk))
      .toMatchObject({ status: "unreachable", reason: "off-graph" });
    expect(router.reroute(previous, { ...fix, lon: NaN }, walk))
      .toEqual({ status: "unreachable", reason: "invalid-position" });
    expect(router.reroute({ ...previous, targetSafePointId: "missing" }, fix, walk))
      .toMatchObject({ status: "unreachable", reason: "no-route" });
  });
});
