import { createRouter, haversineDistance, nameArea, type RoutingGraph, type RoutingNode, type SafePoint } from "@evacup/core";
import type { LngLat } from "../adapter/types";
import type { AreaPack } from "../area/areaState";
import { isOutsidePackBounds } from "../nav/navNotices";

/** Prefer a local round trip across the naming boundary. All legs use directed drive edges. */
export function practiceRoadLoop(graph: RoutingGraph, start: LngLat, pack: AreaPack): LngLat[] {
  // Preview the drive using open directed roads from the local pack graph.
  const edges = graph.edges.filter((edge) => edge.modes.includes("drive") && !edge.flags.includes("closed"));
  const linked = new Set(edges.flatMap(({ from, to }) => [from, to]));
  const nodes = graph.nodes.filter(({ id }) => linked.has(id));
  if (nodes.length < 2) return [];
  const origin = nearest(nodes, start);
  const originArea = nameArea(origin.coordinates, pack.names, pack.region);
  const otherCenters = (pack.names?.places ?? [])
    .filter((place) => place.geoid !== originArea.id && !isOutsidePackBounds(place.lat, place.lon, pack.bounds))
    .map((place): LngLat => [place.lon, place.lat])
    .sort((a, b) => haversineDistance(a, start) - haversineDistance(b, start));
  const byDistance = [...nodes].sort((a, b) =>
    haversineDistance(b.coordinates, origin.coordinates) - haversineDistance(a.coordinates, origin.coordinates));
  const localGraph = { nodes, edges };
  const back = createRouter(localGraph, [destination(origin)]);
  // Try nearby named-place candidates first, then up to twelve of the farthest
  // nodes. Deduplicate nodes when several place centers snap to the same node.
  const candidates = new Set([...otherCenters.map((center) => nearest(nodes, center)), ...byDistance.slice(0, 12)]);
  let oneWay: LngLat[] = [];
  for (const target of candidates) {
    if (target.id === origin.id) continue;
    const outbound = createRouter(localGraph, [destination(target)]).route({ start: origin.coordinates, mode: "drive" });
    if (outbound.status !== "ok" || outbound.coordinates.length < 2) continue;
    // Remember the first outbound leg in case no candidate has a return path.
    if (!oneWay.length) oneWay = [...outbound.coordinates];
    const inbound = back.route({ start: target.coordinates, mode: "drive" });
    // The outbound leg already includes the vertex where the return begins.
    if (inbound.status === "ok") return [...outbound.coordinates, ...inbound.coordinates.slice(1)];
  }
  // An oriented road can support a single outbound drive even without a return path.
  if (oneWay.length) return oneWay;
  const positions = new Map(nodes.map((node) => [node.id, node.coordinates]));
  const edge = edges.find(({ from }) => from === origin.id) ?? edges[0]!;
  return [...(edge.coordinates ?? [positions.get(edge.from)!, positions.get(edge.to)!])];
}

/** Pick the nearest node by great-circle distance in metres, keeping input order on ties. */
function nearest(nodes: RoutingNode[], point: LngLat): RoutingNode {
  let nearest = nodes[0]!;
  let distance = Infinity;
  for (const node of nodes) {
    const next = haversineDistance(node.coordinates, point);
    if (next < distance) {
      nearest = node;
      distance = next;
    }
  }
  return nearest;
}

/**
 * Adapt a graph node to the router's destination interface for this exercise only.
 * An assembly area is a designated gathering place. This temporary target stays in the simulation.
 */
function destination(node: RoutingNode): SafePoint {
  return { id: node.id, kind: "assembly-area", sourceId: "practice", coordinates: node.coordinates, nodeId: node.id };
}
