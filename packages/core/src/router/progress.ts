import { haversineDistance } from "../geo/index.js";
import { radians, wrapLongitude } from "../geo/path.js";
import type {
  LngLat, NavigationFix, RouteProgressOptions, RouteProgressTracker, RouteResult,
} from "../types.js";
import { isLngLat } from "../validation.js";

function measureRoute(route: Extract<RouteResult, { status: "ok" }>) {
  const { coordinates, steps } = route;
  if (coordinates.length === 0 || steps.length === 0) throw new RangeError("Expected a complete route");

  let vertex = 0;
  let atM = 0;
  const maneuvers = steps.map((step, stepIndex) => {
    // Older routes can be read by matching maneuver coordinates in travel order.
    const firstMatch = stepIndex > 0 && steps[stepIndex - 1].distanceM > 0 ? vertex + 1 : vertex;
    const index = step.coordinateIndex ?? coordinates.findIndex(([lng, lat], index) =>
      index >= firstMatch && lng === step.coordinates[0] && lat === step.coordinates[1]);
    if (!Number.isInteger(index) || index < vertex || index >= coordinates.length) {
      throw new RangeError("Maneuver does not match ordered route coordinates");
    }
    vertex = index;
    const maneuver = { vertex, atM };
    atM += step.distanceM;
    return maneuver;
  });

  const segments = maneuvers.slice(0, -1).flatMap((maneuver, index) => {
    const next = maneuvers[index + 1];
    const parts = coordinates.slice(maneuver.vertex, next.vertex).map((from, offset) => {
      const to = coordinates[maneuver.vertex + offset + 1];
      return { from, to, deltaLng: wrapLongitude(to[0] - from[0]), lengthM: haversineDistance(from, to) };
    });
    const shapeLengthM = parts.reduce((sum, part) => sum + part.lengthM, 0);
    const scale = shapeLengthM > 0 ? steps[index].distanceM / shapeLengthM : 0;
    let startM = maneuver.atM;
    return parts.map((part) => {
      const segment = { ...part, startM, distanceM: part.lengthM * scale };
      startM += segment.distanceM;
      return segment;
    });
  });

  return { maneuvers, segments };
}

/** Offline progress for consecutive fixes on one computed route. Create a new tracker after rerouting. */
export function createRouteProgressTracker(
  route: Extract<RouteResult, { status: "ok" }>,
  {
    offRouteEnterM = 30, offRouteExitM = 20, offRouteEnterFixes = 3, offRouteExitFixes = 2, arrivalRadiusM = 25,
  }: RouteProgressOptions = {},
): RouteProgressTracker {
  if (![offRouteEnterM, offRouteExitM, arrivalRadiusM].every((value) => Number.isFinite(value) && value > 0)
    || offRouteExitM >= offRouteEnterM
    || ![offRouteEnterFixes, offRouteExitFixes].every((value) => Number.isSafeInteger(value) && value > 0)) {
    throw new RangeError("Invalid route progress thresholds");
  }
  const { maneuvers, segments } = measureRoute(route);
  const destination = route.coordinates[route.coordinates.length - 1];
  let consecutive = 0;
  let lastAlongM = 0;
  let offRoute = false;
  let arrived = false;
  let nearDestinationFixes = 0;

  return {
    update(fix: NavigationFix) {
      const position: LngLat = [fix.lon, fix.lat];
      if (!isLngLat(position) || !Number.isFinite(fix.accuracyM) || fix.accuracyM < 0) {
        throw new RangeError("Invalid navigation fix");
      }
      const destinationDistanceM = haversineDistance(position, destination);
      const longitudeScale = Math.cos(fix.lat * radians);
      let nearest = { position: destination, alongM: route.distanceM, distanceM: destinationDistanceM };
      for (const { from, to, deltaLng, startM, distanceM } of segments) {
        const x = deltaLng * longitudeScale;
        const y = to[1] - from[1];
        const squaredLength = x * x + y * y;
        if (squaredLength === 0) continue;
        const offsetX = wrapLongitude(fix.lon - from[0]) * longitudeScale;
        const offsetY = fix.lat - from[1];
        const fraction = Math.max(0, Math.min(1, (offsetX * x + offsetY * y) / squaredLength));
        const snapped: LngLat = fraction === 0 ? from : fraction === 1 ? to
          : [wrapLongitude(from[0] + fraction * deltaLng), from[1] + fraction * y];
        const separationM = haversineDistance(position, snapped);
        const alongM = startM + fraction * distanceM;
        const difference = separationM - nearest.distanceM;
        if (difference < -1e-6 || (Math.abs(difference) <= 1e-6
          && Math.abs(alongM - lastAlongM) < Math.abs(nearest.alongM - lastAlongM))) {
          nearest = { position: snapped, alongM, distanceM: separationM };
        }
      }

      const { accuracyM } = fix;
      const pastThreshold = offRoute ? nearest.distanceM + accuracyM <= offRouteExitM
        : nearest.distanceM > offRouteEnterM + accuracyM;
      consecutive = pastThreshold ? consecutive + 1 : 0;
      if (consecutive >= (offRoute ? offRouteExitFixes : offRouteEnterFixes)) {
        offRoute = !offRoute;
        consecutive = 0;
      }

      lastAlongM = Math.max(0, Math.min(route.distanceM, nearest.alongM));
      const onFinalApproach = route.distanceM - lastAlongM <= arrivalRadiusM;
      const nearDestination = onFinalApproach && destinationDistanceM <= arrivalRadiusM / 2
        && accuracyM <= arrivalRadiusM * 2;
      nearDestinationFixes = nearDestination ? nearDestinationFixes + 1 : 0;
      arrived ||= (onFinalApproach && destinationDistanceM + accuracyM <= arrivalRadiusM) || nearDestinationFixes >= 3;
      const alongRouteDistanceM = arrived ? route.distanceM : lastAlongM;
      const distanceRemainingM = route.distanceM - alongRouteDistanceM;
      const next = maneuvers.findIndex(({ atM }) => atM - alongRouteDistanceM > 1e-6);
      const stepIndex = next < 0 ? maneuvers.length - 1 : next;
      return {
        stepIndex,
        distanceToNextManeuverM: Math.max(0, maneuvers[stepIndex].atM - alongRouteDistanceM),
        distanceRemainingM,
        timeRemainingSeconds: route.distanceM > 0 ? route.etaSeconds * distanceRemainingM / route.distanceM : 0,
        snappedPosition: arrived ? destination : nearest.position,
        alongRouteDistanceM,
        offRouteDistanceM: nearest.distanceM,
        offRoute: !arrived && offRoute,
        arrived,
      };
    },
  };
}
