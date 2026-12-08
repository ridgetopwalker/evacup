/**
 * Low-lying assessment for flash-flood warnings: is the user's location low
 * enough that they should move to higher ground, or can they shelter in place?
 *
 * All thresholds below are proposed EvacUp values documented in docs/RULES.md
 * ("Flash-flood warning") and not yet calibrated against real flood data.
 * Uncertainty always resolves toward "low-lying" (move), never toward "stay".
 */
import { distanceToLineString, haversineDistance, pointInPolygon } from "../geo/index.js";
import type { BBox, FloodPackData, LngLat, RoutingNode, Situation } from "../types.js";
import { isLngLat } from "../validation.js";

// Within this many meters of a mapped waterway line counts as low-lying.
const waterwayDistanceM = 100;
// Radius for looking for nearby higher ground, and the minimum distance the pack
// must extend past the user on every side before a "not low-lying" answer is trusted.
const terrainRadiusM = 500;
// The nearest routing node stands in for the user's own elevation, so it must be close.
const nearestNodeLimitM = 75;
// Relief (highest nearby node minus the user's nearest node) at or above this counts as low-lying.
const elevationDifferenceM = 5;

type Assessment = { lowLying: boolean; reason: string };

/** Simple box test; bounds are inclusive. */
function insideBounds([lng, lat]: LngLat, [west, south, east, north]: BBox): boolean {
  return lng >= west && lng <= east && lat >= south && lat <= north;
}

/** True when the pack box reaches at least `terrainRadiusM` past the point in all four directions. */
function hasLocalCoverage(point: LngLat, [west, south, east, north]: BBox): boolean {
  const [lng, lat] = point;
  const sides: readonly LngLat[] = [[west, lat], [east, lat], [lng, south], [lng, north]];
  return sides.every((side) => haversineDistance(point, side) >= terrainRadiusM);
}

/**
 * Elevation proxy using routing-graph nodes (which carry DEM elevations; a DEM,
 * digital elevation model, is a grid of ground heights). Returns how much higher
 * the highest node within the radius is than the node nearest the user, or
 * undefined when there is no node within 75 m or only one distinct position was
 * sampled (no comparison possible). On an exact distance tie the lower node is
 * taken as the user's, which errs toward "low-lying".
 */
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

/**
 * GPS-based assessment. Any single indicator (inside a flood polygon, near a
 * waterway, higher ground nearby) means low-lying. "Not low-lying" requires
 * positive evidence from every layer: flood-zone coverage, a waterway layer, a
 * usable elevation comparison, and enough pack extent around the point.
 * Returns undefined when neither answer is supported.
 */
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

/**
 * Entry point. With a location, uses pack data (falling back to "low-lying"
 * when data is missing). Without one, uses the user's yes/no answer to "Are you
 * in a low-lying area or near a creek or river?"; no answer also means low-lying.
 */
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
