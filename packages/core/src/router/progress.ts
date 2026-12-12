/**
 * Live route progress: given each new GPS fix, works out where the user is
 * along the route, the next maneuver, the distance and time left, whether they
 * have left the route, and whether they have arrived at the evacuation point.
 * Thresholds and their meaning are documented in docs/ARCHITECTURE.md
 * "Routing". Runs on-device; fixes are never stored or sent anywhere.
 */
import { haversineDistance } from "../geo/index.js";
import { radians, wrapLongitude } from "../geo/path.js";
import type {
  LngLat, NavigationFix, RouteProgressOptions, RouteProgressTracker, RouteResult,
} from "../types.js";
import { isLngLat } from "../validation.js";

/**
 * Precomputes, for a finished route, where each maneuver sits (polyline vertex
 * and distance from the start) and a list of straight segments, each with its
 * starting distance along the route.
 *
 * Segment lengths are rescaled so each leg's total equals the step distance the
 * router reported (graph edge lengths), keeping "distance to next turn"
 * consistent with the step list even when the drawn shape is slightly longer
 * or shorter than the graph length.
 */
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

  // Build segments leg by leg (maneuver to next maneuver). The last maneuver is
  // the arrival point, so it starts no leg.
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

/**
 * Offline progress for consecutive fixes on one computed route. Create a new tracker after rerouting.
 *
 * @param route A successful route from the router.
 * @param options Off-route and arrival thresholds in meters and fix counts.
 *   Defaults: off-route after 3 fixes more than 30 m (plus GPS accuracy) away;
 *   back on route after 2 fixes within 20 m including accuracy, or within 10 m
 *   with accuracy up to 40 m; arrival radius 25 m.
 *   Requiring several fixes in a row stops one noisy GPS reading from flipping
 *   the state. Exit must be tighter than enter so the state does not flicker.
 */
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
    /** Processes one fresh fix. Call once per fix, in time order; the tracker keeps state between calls. */
    update(fix: NavigationFix) {
      const position: LngLat = [fix.lon, fix.lat];
      if (!isLngLat(position) || !Number.isFinite(fix.accuracyM) || fix.accuracyM < 0) {
        throw new RangeError("Invalid navigation fix");
      }
      const destinationDistanceM = haversineDistance(position, destination);
      const longitudeScale = Math.cos(fix.lat * radians);
      // Find the closest point on the route. The destination itself is the default
      // candidate. Each segment is projected in a local flat frame (longitude scaled
      // by cos(latitude)) and the projection clamped to the segment.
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
        // On an exact tie (for example where the route crosses itself), prefer the
        // candidate nearest the previous along-route position, so progress does not
        // jump to the other pass through the crossing.
        if (difference < -1e-6 || (Math.abs(difference) <= 1e-6
          && Math.abs(alongM - lastAlongM) < Math.abs(nearest.alongM - lastAlongM))) {
          nearest = { position: snapped, alongM, distanceM: separationM };
        }
      }

      const { accuracyM } = fix;
      // Entry requires distance beyond the threshold plus the accuracy radius.
      // Exit accepts a fix whose accuracy circle fits within the exit threshold,
      // or a fix within half that distance with accuracy up to twice the threshold.
      const pastThreshold = offRoute ? (nearest.distanceM + accuracyM <= offRouteExitM
        || (nearest.distanceM <= offRouteExitM / 2 && accuracyM <= offRouteExitM * 2))
        : nearest.distanceM > offRouteEnterM + accuracyM;
      consecutive = pastThreshold ? consecutive + 1 : 0;
      if (consecutive >= (offRoute ? offRouteExitFixes : offRouteEnterFixes)) {
        offRoute = !offRoute;
        consecutive = 0;
      }

      lastAlongM = Math.max(0, Math.min(route.distanceM, nearest.alongM));
      // Arrival latches (never un-arrives). Two ways in: on the last stretch and the
      // whole accuracy circle is within the radius; or three fixes in a row on the
      // last stretch within half the radius of the endpoint with accuracy no worse
      // than twice the radius (for when the accuracy figure stays a bit large).
      const onFinalApproach = route.distanceM - lastAlongM <= arrivalRadiusM;
      const nearDestination = onFinalApproach && destinationDistanceM <= arrivalRadiusM / 2
        && accuracyM <= arrivalRadiusM * 2;
      nearDestinationFixes = nearDestination ? nearDestinationFixes + 1 : 0;
      arrived ||= (onFinalApproach && destinationDistanceM + accuracyM <= arrivalRadiusM) || nearDestinationFixes >= 3;
      const alongRouteDistanceM = arrived ? route.distanceM : lastAlongM;
      const distanceRemainingM = route.distanceM - alongRouteDistanceM;
      // The next maneuver is the first one strictly ahead (1 micrometer slack for rounding); after the last, stay on arrival.
      const next = maneuvers.findIndex(({ atM }) => atM - alongRouteDistanceM > 1e-6);
      const stepIndex = next < 0 ? maneuvers.length - 1 : next;
      return {
        stepIndex,
        distanceToNextManeuverM: Math.max(0, maneuvers[stepIndex].atM - alongRouteDistanceM),
        distanceRemainingM,
        // Time left assumes the route's average speed over the remaining distance.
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
