import { haversineDistance } from "../geo/index.js";
import { indexPolygon } from "../geo/polygon-index.js";
import type {
  LngLat, NavigationRouter, RouteManeuver, RouteRequest, RouteResult, RouteStep, RouterOptions, RoutingEdge, RoutingGraph,
  RoutingNode, SafePoint, WalkSpeedFactor,
} from "../types.js";
import { isLngLat } from "../validation.js";

const defaultWalkSpeedMps = 1.12;
const driveSpeedMps = 30 / 3.6;
const radians = Math.PI / 180;
const defaultWalkSpeedFactor: WalkSpeedFactor = (grade) =>
  Math.max(0.2, Math.min(1.2, Math.exp(-3.5 * (Math.abs(grade + 0.05) - 0.05))));

interface Edge {
  readonly edge: RoutingEdge;
  readonly from: RoutingNode;
  readonly to: RoutingNode;
  readonly shape: readonly LngLat[];
  readonly deeperM: number;
}

interface Label {
  readonly nodeId: string;
  readonly seconds: number;
  readonly deeperM: number;
  readonly targetId: string;
  readonly next?: Edge;
}

function compare(a: Label, b: Label): number {
  return a.deeperM - b.deeperM || a.seconds - b.seconds
    || compareIds(a.targetId, b.targetId) || compareIds(a.nodeId, b.nodeId);
}

function compareIds(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

class Queue {
  private readonly items: Label[] = [];

  push(label: Label): void {
    let index = this.items.length;
    this.items.push(label);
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

function midpoint(a: LngLat, b: LngLat): LngLat {
  const delta = ((b[0] - a[0] + 540) % 360) - 180;
  return [((a[0] + delta / 2 + 540) % 360) - 180, (a[1] + b[1]) / 2];
}

function samePoint(a: LngLat, b: LngLat): boolean {
  return a[0] === b[0] && a[1] === b[1];
}

function bearing(from: LngLat, to: LngLat): number {
  const lng = (to[0] - from[0]) * radians;
  const lat1 = from[1] * radians;
  const lat2 = to[1] * radians;
  const east = Math.sin(lng) * Math.cos(lat2);
  const north = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(lng);
  return Math.atan2(east, north) / radians;
}

function incomingBearing(entry: Edge): number | undefined {
  const junction = entry.to.coordinates;
  for (let index = entry.shape.length - 2; index >= 0; index--) {
    const point = entry.shape[index];
    if (!samePoint(point, junction)) return bearing(point, junction);
  }
}

function directions(before: number | undefined, after: number | undefined): RouteManeuver {
  if (before === undefined || after === undefined) return "continue";
  const turn = ((after - before + 540) % 360) - 180;
  if (Math.abs(turn) >= 150) return "u-turn";
  if (turn >= 35) return "turn-right";
  if (turn <= -35) return "turn-left";
  return "continue";
}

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

function routeDetails(start: RoutingNode, path: readonly Edge[]) {
  const pathNodeIds = [start.id];
  const coordinates = [start.coordinates];
  const hints: { step: Omit<RouteStep, "distanceM">; atM: number }[] = [];
  let distanceM = 0;
  let bearingBeforeDeg: number | undefined;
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
  const steps = hints.map(({ step, atM }, index) => ({
    ...step, distanceM: (hints[index + 1]?.atM ?? atM) - atM,
  }));
  return { pathNodeIds, coordinates, distanceM, steps };
}

export function createRouter(
  graph: RoutingGraph, safePoints: readonly SafePoint[], options: RouterOptions = {},
): NavigationRouter {
  const nodes = new Map(graph.nodes.filter((node) => isLngLat(node.coordinates)).map((node) => [node.id, node]));
  const allNodes = [...nodes.values()];
  const hazard = options.hazardZone ? indexPolygon(options.hazardZone) : undefined;
  const speedFactor = options.walkSpeedFactor ?? defaultWalkSpeedFactor;
  const depth = (point: LngLat) => hazard?.contains(point) ? hazard.distanceToBoundary(point) ?? 0 : 0;
  const nodeDepths = new Map<string, number>();
  const nodeDepth = (node: RoutingNode): number => {
    const cached = nodeDepths.get(node.id);
    if (cached !== undefined) return cached;
    const value = depth(node.coordinates);
    nodeDepths.set(node.id, value);
    return value;
  };

  const incoming = new Map<string, Edge[]>();
  for (const edge of [...graph.edges].sort((a, b) => compareIds(a.id, b.id))) {
    const from = nodes.get(edge.from);
    const to = nodes.get(edge.to);
    if (!from || !to || !Number.isFinite(edge.lengthM) || edge.lengthM <= 0 || edge.flags.includes("closed")) continue;
    const shape = [from.coordinates, ...(edge.coordinates?.slice(1, -1) ?? []), to.coordinates];
    let deeperM = 0;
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

  const targets = new Map<string, Label>();
  const targetsById = new Map<string, Label>();
  for (const point of safePoints) {
    if (!isLngLat(point.coordinates)) continue;
    const node = point.nodeId === undefined ? snap(point.coordinates, allNodes)?.node : nodes.get(point.nodeId);
    if (!node || (hazard && point.kind === "computed-boundary-node"
      && (hazard.contains(node.coordinates) || hazard.contains(point.coordinates)))) continue;
    const label = { nodeId: node.id, targetId: point.id, seconds: 0, deeperM: 0 };
    targetsById.set(point.id, label);
    const existing = targets.get(node.id);
    if (!existing || compare(label, existing) < 0) targets.set(node.id, label);
  }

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
    while ((current = queue.pop())) {
      if (labels.get(current.nodeId) !== current) continue;
      if (current.nodeId === start.node.id) break;
      for (const entry of incoming.get(current.nodeId) ?? []) {
        const { edge, from, to } = entry;
        if (!edge.modes.includes(request.mode) || closed.has(edge.id)
          || (request.avoidWater && edge.flags.includes("water"))) continue;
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
    for (let next = current.next; next; next = labels.get(next.to.id)?.next) path.push(next);
    return {
      status: "ok", ...routeDetails(start.node, path), etaSeconds: current.seconds,
      targetSafePointId: current.targetId, snapDistanceM: start.distanceM,
    };
  }

  return {
    route(request) {
      const start = isLngLat(request.start) && snap(request.start, allNodes);
      return start ? routeFrom(start, request, targets) : { status: "unreachable" };
    },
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
