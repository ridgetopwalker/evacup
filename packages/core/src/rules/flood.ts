import { distanceToLineString, haversineDistance, pointInPolygon } from "../geo/index.js";
import type { BBox, FloodPackData, LngLat, RoutingNode, Situation } from "../types.js";
import { isLngLat } from "../validation.js";

const waterwayDistanceM = 100;
const terrainRadiusM = 500;
const nearestNodeLimitM = 75;
const elevationDifferenceM = 5;

type Assessment = { lowLying: boolean; reason: string };

function insideBounds([lng, lat]: LngLat, [west, south, east, north]: BBox): boolean {
  return lng >= west && lng <= east && lat >= south && lat <= north;
}

function hasLocalCoverage(point: LngLat, [west, south, east, north]: BBox): boolean {
  const [lng, lat] = point;
  const sides: readonly LngLat[] = [[west, lat], [east, lat], [lng, south], [lng, north]];
  return sides.every((side) => haversineDistance(point, side) >= terrainRadiusM);
}

function localRelief(point: LngLat, nodes: readonly RoutingNode[]): number | undefined {
  let closest: RoutingNode | undefined;
  let closestDistance = Infinity;
  let highestElevation = -Infinity;
  let firstPoint: LngLat | undefined;
  let hasSecondPoint = false;
  for (const node of nodes) {
    if (!Number.isFinite(node.elevationM)) continue;
    const distance = haversineDistance(point, node.coordinates);
    if (distance > terrainRadiusM) continue;
    firstPoint ??= node.coordinates;
    if (node.coordinates[0] !== firstPoint[0] || node.coordinates[1] !== firstPoint[1]) hasSecondPoint = true;
    highestElevation = Math.max(highestElevation, node.elevationM);
    if (distance < closestDistance || (distance === closestDistance && closest && node.elevationM < closest.elevationM)) {
      closest = node;
      closestDistance = distance;
    }
  }
  if (!closest || closestDistance > nearestNodeLimitM || !hasSecondPoint) return undefined;
  return highestElevation - closest.elevationM;
}

function assessLocation(point: LngLat, pack: FloodPackData): Assessment | undefined {
  const { bounds, zones, waterways, graph } = pack;
  if (bounds && !insideBounds(point, bounds)) return undefined;
  if (zones?.zones.some(({ hazard, outsideHazard, geometry }) =>
    hazard === "flood" && !outsideHazard && pointInPolygon(point, geometry))) {
    return { lowLying: true, reason: "Your location is inside a mapped flood zone." };
  }
  if (waterways?.features.some(({ geometry }) => {
    const paths = geometry.type === "LineString" ? [geometry.coordinates] : geometry.coordinates;
    return paths.some((path) => distanceToLineString(point, path) <= waterwayDistanceM);
  })) {
    return { lowLying: true, reason: "Your location is near a mapped waterway." };
  }
  const relief = graph && localRelief(point, graph.nodes);
  if (relief !== undefined && relief >= elevationDifferenceM) {
    return { lowLying: true, reason: "Pack elevation indicates higher ground nearby." };
  }
  const hasFloodCoverage = zones?.zones.every(({ hazard }) => hazard === "flood");
  if (hasFloodCoverage && waterways && relief !== undefined && bounds && hasLocalCoverage(point, bounds)) {
    return { lowLying: false, reason: "Pack data did not identify a low-lying area at your location." };
  }
  return undefined;
}

export function assessLowLying({ location, floodPack, lowLyingAnswer }: Situation): Assessment {
  if (location !== undefined) {
    const assessment = isLngLat(location) && floodPack ? assessLocation(location, floodPack) : undefined;
    return assessment ?? {
      lowLying: true, reason: "Pack data is insufficient to assess your location. Treat it as low-lying.",
    };
  }
  if (lowLyingAnswer === "yes") return { lowLying: true, reason: "You reported being in a low-lying area or near a creek or river." };
  if (lowLyingAnswer === "no") return { lowLying: false, reason: "You reported being outside low-lying areas and away from creeks and rivers." };
  return { lowLying: true, reason: "No low-lying-area answer was supplied. Treat your location as low-lying." };
}
