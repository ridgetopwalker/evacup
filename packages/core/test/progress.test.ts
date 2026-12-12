import { describe, expect, it } from "vitest";
import { createRouteProgressTracker, createRouter } from "../src/index.js";
import type { NavigationFix, RouteResult, RoutingGraph } from "../src/index.js";

const graph: RoutingGraph = {
  nodes: [
    { id: "start", coordinates: [0, 0], elevationM: 0 },
    { id: "turn", coordinates: [0, 0.001], elevationM: 0 },
    { id: "finish", coordinates: [-0.001, 0.001], elevationM: 0 },
  ],
  edges: [
    { id: "one", from: "start", to: "turn", lengthM: 100, modes: ["walk"], flags: [], name: "First Street", ref: "R 1" },
    { id: "two", from: "turn", to: "finish", lengthM: 100, modes: ["walk"], flags: [], ref: "R 2" },
  ],
};
const router = createRouter(graph, [{
  id: "destination", nodeId: "finish", coordinates: graph.nodes[2].coordinates, sourceId: "test", kind: "assembly-area",
}]);

const fix = (lon: number, lat: number, accuracyM = 4): NavigationFix => ({ lon, lat, accuracyM });

function requireRoute(result: RouteResult): Extract<RouteResult, { status: "ok" }> {
  if (result.status !== "ok") throw new Error("Expected a route");
  return result;
}

function initialRoute() {
  return requireRoute(router.route({ start: [0, 0], mode: "walk", walkSpeedMps: 1 }));
}

describe("route progress", () => {
  it("reports the maneuver ahead and route distances at the start, mid-leg and junction", () => {
    const route = initialRoute();
    const tracker = createRouteProgressTracker(route);
    expect(tracker.update(fix(0, 0))).toMatchObject({
      stepIndex: 1, distanceToNextManeuverM: 100, distanceRemainingM: 200, timeRemainingSeconds: 200,
      alongRouteDistanceM: 0, snappedPosition: [0, 0], offRouteDistanceM: 0,
    });
    const middle = tracker.update(fix(0.00005, 0.0005));
    expect(middle.stepIndex).toBe(1);
    expect(middle.alongRouteDistanceM).toBeCloseTo(50, 6);
    expect(middle.distanceToNextManeuverM).toBeCloseTo(50, 6);
    expect(middle.distanceRemainingM).toBeCloseTo(150, 6);
    expect(middle.timeRemainingSeconds).toBeCloseTo(150, 6);
    expect(middle.snappedPosition).toEqual([0, 0.0005]);
    expect(middle.offRouteDistanceM).toBeCloseTo(5.56, 1);
    expect(tracker.update(fix(0, 0.001))).toMatchObject({
      stepIndex: 2, distanceToNextManeuverM: 100, alongRouteDistanceM: 100,
    });
  });

  it("provides both bearings and source tags without adding a street name to ref-only instructions", () => {
    expect(initialRoute().steps).toMatchObject([
      { maneuver: "start", name: "First Street", edgeName: "First Street", ref: "R 1", bearingAfterDeg: 0, distanceM: 100 },
      { maneuver: "turn-left", ref: "R 2", instruction: "Turn left.", bearingBeforeDeg: 0, distanceM: 100 },
      { maneuver: "arrive", distanceM: 0 },
    ]);
    const [, turn, arrive] = initialRoute().steps;
    expect(turn.name).toBeUndefined();
    expect(turn.edgeName).toBeUndefined();
    expect(turn.bearingAfterDeg).toBeCloseTo(270, 5);
    expect(arrive.bearingBeforeDeg).toBeCloseTo(270, 5);
    expect(arrive.bearingAfterDeg).toBeUndefined();
  });

  it("reports a continue maneuver when only the route ref changes on a straight road", () => {
    const straight: RoutingGraph = {
      ...graph, nodes: [...graph.nodes.slice(0, 2), { ...graph.nodes[2], coordinates: [0, 0.002] }],
      edges: [graph.edges[0], { ...graph.edges[1], name: "First Street" }],
    };
    const route = createRouter(straight, [{
      id: "destination", nodeId: "finish", coordinates: straight.nodes[2].coordinates, sourceId: "test", kind: "assembly-area",
    }]).route({ start: [0, 0], mode: "walk" });
    expect(requireRoute(route).steps[1]).toMatchObject({ maneuver: "continue", ref: "R 2", distanceM: 100 });
  });

  it("measures legacy step geometry across the antimeridian", () => {
    const legacy = {
      ...initialRoute(),
      coordinates: [[179.999, 0], [-179.999, 0]] as const,
      steps: [
        { maneuver: "start", coordinates: [179.999, 0], distanceM: 200, instruction: "Start." },
        { maneuver: "arrive", coordinates: [-179.999, 0], distanceM: 0, instruction: "Arrive." },
      ] as const,
    };
    const progress = createRouteProgressTracker(legacy).update(fix(180, 0));
    expect(progress.alongRouteDistanceM).toBeCloseTo(100, 6);
    expect(progress.offRouteDistanceM).toBeCloseTo(0, 6);
  });

  it("measures a legacy loop whose arrival shares the start coordinate", () => {
    const route = {
      ...initialRoute(),
      coordinates: [[0, 0], [0, 0.001], [0.001, 0.001], [0, 0]] as const,
      steps: [
        { maneuver: "start", coordinates: [0, 0], distanceM: 200, instruction: "Start." },
        { maneuver: "arrive", coordinates: [0, 0], distanceM: 0, instruction: "Arrive." },
      ] as const,
    };
    const tracker = createRouteProgressTracker(route);
    expect(tracker.update(fix(0, 0))).toMatchObject({ arrived: false, alongRouteDistanceM: 0 });
    const turn = tracker.update(fix(0, 0.001));
    expect(turn.alongRouteDistanceM).toBeCloseTo(58.58, 2);
    expect(turn.offRouteDistanceM).toBe(0);
    tracker.update(fix(0.0001, 0.0001));
    expect(tracker.update(fix(0, 0)).arrived).toBe(true);
  });

  it("uses recent progress to select the nearest segment at a self-crossing", () => {
    const route = {
      ...initialRoute(),
      coordinates: [[-0.001, -0.001], [0.001, 0.001], [-0.001, 0.001], [0.001, -0.001]] as const,
      steps: [
        { maneuver: "start", coordinates: [-0.001, -0.001], coordinateIndex: 0, distanceM: 200, instruction: "Start." },
        { maneuver: "arrive", coordinates: [0.001, -0.001], coordinateIndex: 3, distanceM: 0, instruction: "Arrive." },
      ] as const,
    };
    const tracker = createRouteProgressTracker(route);
    expect(tracker.update(fix(0, 0)).alongRouteDistanceM).toBeLessThan(100);
    tracker.update(fix(-0.001, 0.001));
    expect(tracker.update(fix(0, 0)).alongRouteDistanceM).toBeGreaterThan(100);
  });

  it("requires consecutive confident fixes to enter and clear off-route", () => {
    const tracker = createRouteProgressTracker(initialRoute());
    const far = fix(0.0005, 0.0005);
    const near = fix(0, 0.0005);
    for (let count = 0; count < 4; count++) {
      expect(tracker.update({ ...far, accuracyM: 100 }).offRoute).toBe(false);
    }
    expect(tracker.update(far).offRoute).toBe(false);
    expect(tracker.update(near).offRoute).toBe(false);
    expect([far, far, far].map((position) => tracker.update(position).offRoute)).toEqual([false, false, true]);
    expect(tracker.update(fix(0.00025, 0.0005)).offRoute).toBe(true);
    expect(tracker.update(near).offRoute).toBe(true);
    expect(tracker.update({ ...near, accuracyM: 100 }).offRoute).toBe(true);
    expect([near, near].map((position) => tracker.update(position).offRoute)).toEqual([true, false]);
  });

  it("accepts configurable hysteresis and validates invalid fixes and thresholds", () => {
    const tracker = createRouteProgressTracker(initialRoute(), { offRouteEnterFixes: 1, offRouteExitFixes: 1 });
    expect(tracker.update(fix(0.0005, 0.0005)).offRoute).toBe(true);
    expect(tracker.update(fix(0, 0.0005)).offRoute).toBe(false);
    expect(() => tracker.update(fix(0, 0, NaN))).toThrow(RangeError);
    expect(() => createRouteProgressTracker(initialRoute(), { offRouteExitM: 31 })).toThrow(RangeError);
  });

  it("clears off-route after two centered fixes with 40 m accuracy", () => {
    const tracker = createRouteProgressTracker(initialRoute());
    const far = fix(0.0005, 0.0005);
    expect([far, far, far].map((position) => tracker.update(position).offRoute)).toEqual([false, false, true]);

    const thirtyMetersOff = fix(0.00027, 0.0005, 40);
    const centered = fix(0, 0.0005, 40);
    expect(tracker.update(centered).offRoute).toBe(true);
    expect(tracker.update(thirtyMetersOff).offRoute).toBe(true);
    expect(tracker.update(thirtyMetersOff).offRoute).toBe(true);
    expect([centered, centered].map((position) => tracker.update(position).offRoute)).toEqual([true, false]);
  });

  it("confirms arrival with a later accurate fix and latches it for the route", () => {
    const tracker = createRouteProgressTracker(initialRoute());
    expect(tracker.update(fix(-0.001, 0.001, 100)).arrived).toBe(false);
    expect(tracker.update(fix(-0.0009, 0.001, 15)).arrived).toBe(false);
    expect(tracker.update(fix(-0.0009, 0.001, 10))).toMatchObject({
      stepIndex: 2, arrived: true, distanceToNextManeuverM: 0, distanceRemainingM: 0,
      timeRemainingSeconds: 0, snappedPosition: [-0.001, 0.001],
    });
    expect(tracker.update(fix(0, 0, 100))).toMatchObject({ arrived: true, offRoute: false });
  });

  it("requires three consecutive near-endpoint fixes when accuracy alone cannot confirm arrival", () => {
    const tracker = createRouteProgressTracker(initialRoute());
    const near = fix(-0.001, 0.001, 35);
    for (let count = 0; count < 3; count++) {
      expect(tracker.update({ ...near, accuracyM: 80 }).arrived).toBe(false);
    }
    expect(tracker.update(near).arrived).toBe(false);
    expect(tracker.update(near).arrived).toBe(false);
    expect(tracker.update(fix(-0.00085, 0.001, 35)).arrived).toBe(false);
    expect([near, near, near].map((position) => tracker.update(position).arrived)).toEqual([false, false, true]);
    expect(tracker.update(fix(0, 0, 100))).toMatchObject({ arrived: true, offRoute: false });
  });

  it("handles a zero-distance route without treating a far fix as arrival", () => {
    const route = requireRoute(router.route({ start: [-0.001, 0.001], mode: "walk" }));
    const tracker = createRouteProgressTracker(route);
    expect(tracker.update(fix(0, 0))).toMatchObject({ stepIndex: 0, arrived: false, timeRemainingSeconds: 0 });
    expect(tracker.update(fix(-0.001, 0.001))).toMatchObject({ stepIndex: 0, arrived: true, distanceRemainingM: 0 });
  });
});
