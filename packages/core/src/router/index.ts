/**
 * On-device router for evacuation directions.
 *
 * Given the pack's road/path graph and its list of evacuation points (official
 * assembly areas, i.e. pre-planned gathering places on high ground, plus a few
 * computed fallbacks), this module finds the best route from the user's
 * position to any one of those points, then turns the path into turn hints.
 *
 * Terms used below:
 * - Hazard zone / inundation zone: the polygon a tsunami is modeled to flood.
 *   When the pack supplies one, routes prefer not to go deeper into it.
 * - "deeperM": the total increase, in meters, of distance-inside-the-zone along
 *   a path. Walking toward the zone edge costs nothing; walking further in costs
 *   the meters gained. See docs/ARCHITECTURE.md "Routing".
 * - Snap: matching a GPS coordinate to the nearest graph node.
 *
 * Everything runs locally; no position leaves the device.
 */
import { haversineDistance } from "../geo/index.js";
import { indexPolygon } from "../geo/polygon-index.js";
import type {
  LngLat, NavigationRouter, RouteManeuver, RouteRequest, RouteResult, RouteStep, RouterOptions, RoutingEdge, RoutingGraph,
  RoutingNode, SafePoint, WalkSpeedFactor,
} from "../types.js";
import { isLngLat } from "../validation.js";

// Flat-ground walking pace (m/s). Kept at 1.12 per docs/WALK-TIME-CALIBRATION.md;
// DOGAMI's 4 ft/s (about 1.22 m/s) is the reviewed alternative, not yet adopted.
const defaultWalkSpeedMps = 1.12;
// 30 km/h as m/s. A fixed synthetic driving speed for comparison only (no road
// speed limits or traffic); docs/ARCHITECTURE.md calls it a comparison profile.
const driveSpeedMps = 30 / 3.6;
const radians = Math.PI / 180;
// Slope multiplier on walking speed: Tobler's hiking function rescaled so flat
// ground gives 1.0. It peaks slightly downhill (grade -0.05) and slows on steeper
// up- or downhill. Clamped to 0.2-1.2 so extreme DEM noise on short edges cannot
// make an edge free or nearly impassable. Grade is rise / run (signed).
const defaultWalkSpeedFactor: WalkSpeedFactor = (grade) =>
  Math.max(0.2, Math.min(1.2, Math.exp(-3.5 * (Math.abs(grade + 0.05) - 0.05))));

/**
 * A graph edge prepared for the search: endpoints resolved, full shape
 * (endpoints plus interior vertices), and its precomputed hazard-depth increase.
 */
interface Edge {
  readonly edge: RoutingEdge;
  readonly from: RoutingNode;
  readonly to: RoutingNode;
  readonly shape: readonly LngLat[];
  readonly deeperM: number;
}

/**
 * One search state: the best known cost from `nodeId` to the evacuation point
 * `targetId`. The search runs backward from the points, so `next` is the edge
 * leading from this node one step closer to the target (undefined at the target).
 */
interface Label {
  readonly nodeId: string;
  readonly seconds: number;
  readonly deeperM: number;
  readonly targetId: string;
  readonly next?: Edge;
}

/**
 * Total ordering of labels, lowest is best: first the least hazard-depth
 * increase, then the shortest travel time, then the target and node IDs.
 * The ID tie-breaks make results identical across runs and devices when two
 * routes cost exactly the same (the docs promise the smallest target ID wins).
 */
function compare(a: Label, b: Label): number {
  return a.deeperM - b.deeperM || a.seconds - b.seconds
    || compareIds(a.targetId, b.targetId) || compareIds(a.nodeId, b.nodeId);
}

/** Plain code-unit string order (not locale order), so sorting is deterministic everywhere. */
function compareIds(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Minimal binary min-heap of labels ordered by {@link compare}. The search
 * pushes improved labels instead of updating them in place; stale entries are
 * skipped when popped (see `routeFrom`).
 */
class Queue {
  private readonly items: Label[] = [];

  push(label: Label): void {
    let index = this.items.length;
    this.items.push(label);
    // Sift up: move parents down until the new label's slot is found.
    while (index > 0) {
      const parent = Math.floor((index - 1) / 2);
      if (compare(this.items[parent], label) <= 0) break;
      this.items[index] = this.items[parent];
      index = parent;
    }
    this.items[index] = label;
  }

  pop(): Label | undefined {
    const first = this.items[0];
    const last = this.items.pop();
    if (!last || this.items.length === 0) return first;
    let index = 0;
    // Sift down: the former last item takes the root and sinks below smaller children.
    while (index * 2 + 1 < this.items.length) {
      let child = index * 2 + 1;
      if (child + 1 < this.items.length && compare(this.items[child + 1], this.items[child]) < 0) child++;
      if (compare(last, this.items[child]) <= 0) break;
      this.items[index] = this.items[child];
      index = child;
    }
    this.items[index] = last;
    return first;
  }
}

/**
 * Finds the graph node nearest to `point` by great-circle distance, scanning
 * every node. Ties go to the smaller node ID. Returns undefined only when the
 * graph has no nodes. No distance limit is applied here; callers decide.
 */
function snap(point: LngLat, nodes: readonly RoutingNode[]) {
  let best: { node: RoutingNode; distanceM: number } | undefined;
  for (const node of nodes) {
    const distanceM = haversineDistance(point, node.coordinates);
    if (!best || distanceM < best.distanceM
      || (distanceM === best.distanceM && compareIds(node.id, best.node.id) < 0)) {
      best = { node, distanceM };
    }
  }
  return best;
}

/**
 * Approximate midpoint of a short segment. The longitude difference is wrapped
 * into -180..180 first so a segment crossing the antimeridian is not averaged
 * the long way round. Fine for the short edges in a local pack.
 */
function midpoint(a: LngLat, b: LngLat): LngLat {
  const delta = ((b[0] - a[0] + 540) % 360) - 180;
  return [((a[0] + delta / 2 + 540) % 360) - 180, (a[1] + b[1]) / 2];
}

function samePoint(a: LngLat, b: LngLat): boolean {
  return a[0] === b[0] && a[1] === b[1];
}

/** Initial great-circle bearing from `from` to `to`, in degrees (-180..180, 0 = north, clockwise). */
function bearing(from: LngLat, to: LngLat): number {
  const lng = (to[0] - from[0]) * radians;
  const lat1 = from[1] * radians;
  const lat2 = to[1] * radians;
  const east = Math.sin(lng) * Math.cos(lat2);
  const north = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(lng);
  return Math.atan2(east, north) / radians;
}

/**
 * Direction of travel when arriving at the end of `entry`: the bearing from the
 * last vertex that differs from the end point. Returns undefined for a
 * degenerate edge whose vertices all coincide.
 */
function incomingBearing(entry: Edge): number | undefined {
  const junction = entry.to.coordinates;
  for (let index = entry.shape.length - 2; index >= 0; index--) {
    const point = entry.shape[index];
    if (!samePoint(point, junction)) return bearing(point, junction);
  }
}

/**
 * Classifies the change in heading at a junction. The signed turn angle is
 * wrapped into -180..180; 35 degrees or more counts as a turn and 150 or more as
 * a U-turn. Missing bearings (degenerate edges) fall back to "continue".
 */
function directions(before: number | undefined, after: number | undefined): RouteManeuver {
  if (before === undefined || after === undefined) return "continue";
  const turn = ((after - before + 540) % 360) - 180;
  if (Math.abs(turn) >= 150) return "u-turn";
  if (turn >= 35) return "turn-right";
  if (turn <= -35) return "turn-left";
  return "continue";
}

/** English instruction text for one maneuver, naming the street when the graph has a name. */
function instruction(maneuver: RouteManeuver, name?: string): string {
  const onto = name ? " onto " + name : "";
  switch (maneuver) {
    case "start": return name ? "Start on " + name + "." : "Follow the route.";
    case "turn-right": return "Turn right" + onto + ".";
    case "turn-left": return "Turn left" + onto + ".";
    case "u-turn": return "Make a U-turn" + onto + ".";
    case "continue": return name ? "Continue on " + name + "." : "Continue along the route.";
    case "arrive": return "Arrive at the evacuation point.";
  }
}

/**
 * Converts a found path into what the UI shows: node IDs, a de-duplicated
 * polyline, total distance, and turn-by-turn steps.
 *
 * A step is emitted at the start, at every real turn, and wherever the street
 * name or route number changes, so "continue on X" appears when you move onto a
 * new road even without turning. Each step's distance is the length of the leg
 * up to the next step, which is why hints record their position first and
 * distances are filled in after the loop.
 */
function routeDetails(start: RoutingNode, path: readonly Edge[]) {
  const pathNodeIds = [start.id];
  const coordinates = [start.coordinates];
  const hints: { step: Omit<RouteStep, "distanceM">; atM: number }[] = [];
  let distanceM = 0;
  let bearingBeforeDeg: number | undefined;
  // Walk the path start-to-target. `bearingBeforeDeg` carries the heading we
  // arrived with from the previous edge, compared against the heading we leave on.
  for (const [index, entry] of path.entries()) {
    const previous = path[index - 1];
    const junction = entry.from.coordinates;
    const after = entry.shape.find((point) => !samePoint(point, junction));
    const bearingAfterDeg = after && bearing(junction, after);
    const maneuver = previous ? directions(bearingBeforeDeg, bearingAfterDeg) : "start";
    const { name, ref } = entry.edge;
    if (maneuver !== "continue" || name !== previous?.edge.name || ref !== previous?.edge.ref) {
      hints.push({
        atM: distanceM,
        step: {
          maneuver, coordinates: junction, coordinateIndex: coordinates.length - 1,
          instruction: instruction(maneuver, name),
          ...(name ? { name, edgeName: name } : {}), ...(ref ? { ref } : {}),
          ...(bearingBeforeDeg === undefined ? {} : { bearingBeforeDeg: (bearingBeforeDeg + 360) % 360 }),
          ...(bearingAfterDeg === undefined ? {} : { bearingAfterDeg: (bearingAfterDeg + 360) % 360 }),
        },
      });
    }
    pathNodeIds.push(entry.to.id);
    // Skip the shared first vertex and any repeated points so the polyline has no zero-length segments.
    for (const point of entry.shape.slice(1)) {
      if (!samePoint(point, coordinates[coordinates.length - 1])) coordinates.push(point);
    }
    distanceM += entry.edge.lengthM;
    bearingBeforeDeg = incomingBearing(entry);
  }
  hints.push({
    atM: distanceM,
    step: {
      maneuver: "arrive", coordinates: coordinates[coordinates.length - 1], coordinateIndex: coordinates.length - 1,
      instruction: instruction("arrive"),
      ...(bearingBeforeDeg === undefined ? {} : { bearingBeforeDeg: (bearingBeforeDeg + 360) % 360 }),
    },
  });
  // A step's distance runs to the next hint; the final "arrive" step gets 0.
  const steps = hints.map(({ step, atM }, index) => ({
    ...step, distanceM: (hints[index + 1]?.atM ?? atM) - atM,
  }));
  return { pathNodeIds, coordinates, distanceM, steps };
}

/**
 * Builds a router for one pack. Preprocessing (edge filtering, hazard-depth
 * costs, target snapping) happens once here so each route request only runs
 * the search.
 *
 * @param graph Directed road/path graph from the pack. Two-way streets are two edges.
 * @param safePoints The pack's evacuation points (official and computed). The
 *   router picks whichever reachable point is best, not a fixed one.
 * @param options `hazardZone` turns on the "do not go deeper into the
 *   inundation zone" preference; `walkSpeedFactor` replaces the slope model.
 */
export function createRouter(
  graph: RoutingGraph, safePoints: readonly SafePoint[], options: RouterOptions = {},
): NavigationRouter {
  const nodes = new Map(graph.nodes.filter((node) => isLngLat(node.coordinates)).map((node) => [node.id, node]));
  const allNodes = [...nodes.values()];
  const hazard = options.hazardZone ? indexPolygon(options.hazardZone) : undefined;
  const speedFactor = options.walkSpeedFactor ?? defaultWalkSpeedFactor;
  // How far inside the hazard zone a point is (meters to its nearest edge); 0 when outside or with no zone.
  const depth = (point: LngLat) => hazard?.contains(point) ? hazard.distanceToBoundary(point) ?? 0 : 0;
  const nodeDepths = new Map<string, number>();
  const nodeDepth = (node: RoutingNode): number => {
    const cached = nodeDepths.get(node.id);
    if (cached !== undefined) return cached;
    const value = depth(node.coordinates);
    nodeDepths.set(node.id, value);
    return value;
  };

  // Reverse adjacency: for each node, the edges that END there. The search starts
  // at the evacuation points and walks edges backward toward the user. Edges are
  // sorted by ID first so equal-cost choices are made in the same order every run.
  const incoming = new Map<string, Edge[]>();
  for (const edge of [...graph.edges].sort((a, b) => compareIds(a.id, b.id))) {
    const from = nodes.get(edge.from);
    const to = nodes.get(edge.to);
    // Drop edges with unknown endpoints, invalid length, or a permanent "closed" flag.
    if (!from || !to || !Number.isFinite(edge.lengthM) || edge.lengthM <= 0 || edge.flags.includes("closed")) continue;
    const shape = [from.coordinates, ...(edge.coordinates?.slice(1, -1) ?? []), to.coordinates];
    let deeperM = 0;
    // Sum the depth increases along the edge, sampling every vertex and each
    // segment midpoint (so a segment that dips into the zone and back out is not
    // missed entirely). Only increases count; the 1 cm allowance ignores
    // floating-point jitter between nearly equal samples. Long straight segments
    // can still hide a dip between samples (documented limitation).
    if (hazard) {
      let last = nodeDepth(from);
      for (let index = 1; index < shape.length; index++) {
        const middle = depth(midpoint(shape[index - 1], shape[index]));
        const next = index === shape.length - 1 ? nodeDepth(to) : depth(shape[index]);
        deeperM += Math.max(0, middle - last - 0.01);
        deeperM += Math.max(0, next - middle - 0.01);
        last = next;
      }
    }
    const entries = incoming.get(to.id) ?? [];
    entries.push({ edge, from, to, shape, deeperM });
    incoming.set(to.id, entries);
  }

  // Search seeds. `targets` keeps one label per graph node (the best point that
  // snaps there); `targetsById` keeps every usable point so `reroute` can search
  // back to the exact point the user was already heading for.
  const targets = new Map<string, Label>();
  const targetsById = new Map<string, Label>();
  for (const point of safePoints) {
    if (!isLngLat(point.coordinates)) continue;
    const node = point.nodeId === undefined ? snap(point.coordinates, allNodes)?.node : nodes.get(point.nodeId);
    // Computed boundary points are only fallbacks generated at the zone edge. If
    // either the point or its snapped node lies inside the hazard zone, it would
    // not get the user out of the zone, so it is not offered as a target.
    if (!node || (hazard && point.kind === "computed-boundary-node"
      && (hazard.contains(node.coordinates) || hazard.contains(point.coordinates)))) continue;
    const label = { nodeId: node.id, targetId: point.id, seconds: 0, deeperM: 0 };
    targetsById.set(point.id, label);
    const existing = targets.get(node.id);
    if (!existing || compare(label, existing) < 0) targets.set(node.id, label);
  }

  /**
   * Backward multi-source Dijkstra search. All seed points start at cost zero,
   * and labels grow outward along reversed edges until the user's snapped start
   * node is settled. The first time the start is popped it holds the best route
   * to whichever point is cheapest under {@link compare}.
   */
  function routeFrom(
    start: NonNullable<ReturnType<typeof snap>>, request: Omit<RouteRequest, "start">, seeds: ReadonlyMap<string, Label>,
  ): RouteResult {
    const unreachable = { status: "unreachable", snapDistanceM: start.distanceM } as const;
    if (seeds.size === 0) return unreachable;
    const walkSpeed = request.walkSpeedMps ?? defaultWalkSpeedMps;
    if (request.mode === "walk" && (!Number.isFinite(walkSpeed) || walkSpeed <= 0)) return unreachable;
    const closed = new Set(request.closedEdgeIds);
    const labels = new Map(seeds);
    const queue = new Queue();
    for (const label of labels.values()) queue.push(label);

    let current: Label | undefined;
    // Lazy-deletion Dijkstra: a popped label that is no longer the stored best
    // for its node is a stale duplicate and is skipped. Stopping as soon as the
    // start node is popped is correct because costs never decrease along a path.
    while ((current = queue.pop())) {
      if (labels.get(current.nodeId) !== current) continue;
      if (current.nodeId === start.node.id) break;
      // Relax each edge that leads INTO the current node; the candidate label is for
      // the edge's start node. Edges not allowed for this mode, closed for this
      // request, or flagged as water (when avoiding water) are skipped.
      for (const entry of incoming.get(current.nodeId) ?? []) {
        const { edge, from, to } = entry;
        if (!edge.modes.includes(request.mode) || closed.has(edge.id)
          || (request.avoidWater && edge.flags.includes("water"))) continue;
        // Grade in the direction the user actually travels (from -> to), even though the search runs backward.
        const grade = (to.elevationM - from.elevationM) / edge.lengthM;
        const speed = request.mode === "drive" ? driveSpeedMps : walkSpeed * speedFactor(grade);
        if (!Number.isFinite(speed) || speed <= 0) continue;
        const seconds = current.seconds + edge.lengthM / speed;
        if (!Number.isFinite(seconds)) continue;
        const candidate: Label = {
          nodeId: from.id, seconds, targetId: current.targetId,
          deeperM: current.deeperM + entry.deeperM, next: entry,
        };
        const previous = labels.get(from.id);
        if (previous && compare(candidate, previous) >= 0) continue;
        labels.set(from.id, candidate);
        queue.push(candidate);
      }
    }
    if (!current) return unreachable;
    const path: Edge[] = [];
    // Follow `next` links from the start node forward to the chosen evacuation point.
    for (let next = current.next; next; next = labels.get(next.to.id)?.next) path.push(next);
    return {
      status: "ok", ...routeDetails(start.node, path), etaSeconds: current.seconds,
      targetSafePointId: current.targetId, snapDistanceM: start.distanceM,
    };
  }

  return {
    /** Routes from a raw start coordinate to the best evacuation point. */
    route(request) {
      const start = isLngLat(request.start) && snap(request.start, allNodes);
      return start ? routeFrom(start, request, targets) : { status: "unreachable" };
    },
    /**
     * Recomputes a route from a fresh GPS fix to the SAME evacuation point as
     * `previousRoute`, so the destination does not jump around while the user is
     * already moving. Fails with "off-graph" when the fix is more than
     * `maxSnapDistanceM` (default 100 m) from any graph node.
     */
    reroute(previousRoute, fix, request, { maxSnapDistanceM = 100 } = {}) {
      const position: LngLat = [fix.lon, fix.lat];
      if (!isLngLat(position)) return { status: "unreachable", reason: "invalid-position" };
      if (!Number.isFinite(maxSnapDistanceM) || maxSnapDistanceM < 0) throw new RangeError("Invalid graph snap distance");
      const start = snap(position, allNodes);
      if (!start || start.distanceM > maxSnapDistanceM) {
        return { status: "unreachable", reason: "off-graph", snapDistanceM: start?.distanceM };
      }
      const target = targetsById.get(previousRoute.targetSafePointId);
      if (!target) return { status: "unreachable", reason: "no-route", snapDistanceM: start.distanceM };
      const result = routeFrom(start, request, new Map([[target.nodeId, target]]));
      return result.status === "ok" ? result : { ...result, reason: "no-route" };
    },
  };
}
