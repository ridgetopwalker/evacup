import { METERS_PER_MILE } from "../ui/units";
import { readUnitsPreference, resolveUnits as resolveNavUnits, type DistanceUnits } from "./units";
import { createRouteProgressTracker, type LngLat, type RouteResult } from "@evacup/core";
import type { RouteStep } from "../adapter/types";
import { fillCopy, navCopy } from "./navCopy";

/** Progress along a route returned by core. */
export interface NavProgress {
  /** Index into the step list for the maneuver the user is approaching. */
  currentStepIndex: number;
  /** Metres until that maneuver. */
  distanceToManeuverM: number;
  offRoute: boolean;
  arrived: boolean;
  /** Position snapped to the route by core, when a live fix was applied. */
  snappedPosition?: LngLat;
  alongRouteDistanceM?: number;
  distanceRemainingM?: number;
}

// What a provider needs to work out progress: the route's steps and line, plus the device
// position when location is allowed. Everything stays on the device.
export interface NavProgressInput {
  steps: readonly RouteStep[];
  routeGeometry: readonly LngLat[];
  /** Device position, if the user allowed location. Never sent to a server. */
  position?: LngLat;
  /** Horizontal accuracy in metres, when the fix reports it. */
  accuracyM?: number;
}

// Anything that can turn an input into a NavProgress; the app swaps providers with setNavProgressProvider.
export interface NavProgressProvider {
  getProgress(input: NavProgressInput): NavProgress;
}

// Index of the first step that is a real maneuver (not the "start" step); 0 when there is none.
function firstManeuverIndex(steps: readonly RouteStep[]): number {
  const idx = steps.findIndex((s) => s.maneuver && s.maneuver !== "start");
  if (idx >= 0) return idx;
  return steps.length ? 0 : 0;
}

/**
 * Initial guidance before live progress is available. Uses the first non-start step
 * returned by core and its distance.
 */
export class PlaceholderNavProgress implements NavProgressProvider {
  getProgress(input: NavProgressInput): NavProgress {
    const index = firstManeuverIndex(input.steps);
    const step = input.steps[index];
    return {
      currentStepIndex: index,
      distanceToManeuverM: step?.distanceM ?? 0,
      offRoute: false,
      arrived: step?.maneuver === "arrive",
    };
  }
}

/**
 * Tracks progress using core and the on-device fix. Retains the latest progress
 * for this route if a fix is missing or a tracker update fails.
 */
export class CoreNavProgress implements NavProgressProvider {
  private tracker: ReturnType<typeof createRouteProgressTracker> | null = null;
  private readonly initialProgress = new PlaceholderNavProgress();
  private lastProgress?: NavProgress;
  private warned = false;
  constructor(route: Extract<RouteResult, { status: "ok" }> | null) {
    if (route) {
      try {
        this.tracker = createRouteProgressTracker(route);
      } catch {
        this.tracker = null;
      }
    }
  }
  getProgress(input: NavProgressInput): NavProgress {
    if (this.tracker && input.position) {
      try {
        const snap = this.tracker.update({
          lat: input.position[1],
          lon: input.position[0],
          accuracyM: input.accuracyM ?? 0,
        });
        this.lastProgress = {
          currentStepIndex: snap.stepIndex,
          distanceToManeuverM: snap.distanceToNextManeuverM,
          offRoute: snap.offRoute,
          arrived: snap.arrived,
          snappedPosition: snap.snappedPosition,
          alongRouteDistanceM: snap.alongRouteDistanceM,
          distanceRemainingM: snap.distanceRemainingM,
        };
      } catch {
        if (!this.warned) {
          this.warned = true;
          console.warn("Route progress tracker update failed");
        }
      }
    }
    return this.lastProgress ?? this.initialProgress.getProgress(input);
  }
}

// The provider the UI reads. It starts with pre-route guidance and the app replaces it with a
// CoreNavProgress when a route starts or changes (see app.ts).
export let navProgress: NavProgressProvider = new PlaceholderNavProgress();

/** Replace the active provider (used when a new route starts and by tests). */
export function setNavProgressProvider(provider: NavProgressProvider): void {
  navProgress = provider;
}

export type { DistanceUnits };

const FEET_PER_METER = 3.280839895;

// Round to one decimal and drop a trailing ".0".
function trimNumber(n: number): string {
  return String(Math.round(n * 10) / 10);
}

/**
 * Short maneuver distance. Imperial: feet rounded to 10 ft under 1000 ft, then miles
 * to one decimal ("400 ft", "0.3 mi"). Metric: metres / km as before.
 */
export function formatDistance(meters: number, units: DistanceUnits = resolveNavUnits(readUnitsPreference())): string {
  if (!Number.isFinite(meters) || meters <= 0) return "";
  if (units === "metric") {
    if (meters >= 1000) {
      const km = meters / 1000;
      const n = km >= 10 ? Math.round(km) : Math.round(km * 10) / 10;
      return `${n} km`;
    }
    const n = meters >= 100 ? Math.round(meters / 10) * 10 : Math.round(meters);
    return `${n} m`;
  }
  const feet = meters * FEET_PER_METER;
  if (feet < 1000) {
    const n = Math.max(10, Math.round(feet / 10) * 10);
    return `${n} ft`;
  }
  const mi = meters / METERS_PER_MILE;
  return `${mi >= 10 ? Math.round(mi) : trimNumber(mi)} mi`;
}

/** The street name for a step: name, else edge name, else road reference; empty string when none. */
export function streetOf(step: RouteStep | undefined): string {
  return (step?.name ?? step?.edgeName ?? step?.ref ?? "").trim();
}

/**
 * The maneuver as words, using the Lawyer-cleared templates in navCopy. Left and right turns
 * use the "onto <street>" templates when a street name is known and the plain turn templates
 * when it is not. "continue" uses the street template, or without a street the step's own
 * instruction text with the trailing period removed. "u-turn" and any other maneuver always
 * use the instruction text (trailing period removed, trimmed), even when a street is known.
 * "arrive" gives an empty phrase because the banner handles arrival separately.
 */
export function maneuverPhrase(step: RouteStep | undefined): string {
  const street = streetOf(step);
  switch (step?.maneuver) {
    case "turn-left":
      return street ? fillCopy(navCopy.turnLeftOnto, { street }) : navCopy.turnLeft;
    case "turn-right":
      return street ? fillCopy(navCopy.turnRightOnto, { street }) : navCopy.turnRight;
    case "continue":
      return street ? fillCopy(navCopy.continueOnStreet, { street }) : (step?.instruction ?? "").replace(/\.$/, "");
    case "arrive":
      return "";
    case "u-turn":
      return (step?.instruction ?? "").replace(/\.$/, "").trim();
    default: {
      const text = (step?.instruction ?? "").replace(/\.$/, "").trim();
      return text;
    }
  }
}

/** Banner line using Lawyer-cleared patterns. */
export function maneuverBannerText(
  step: RouteStep | undefined,
  distanceToManeuverM: number,
  opts: { destinationName?: string; inHazardZone?: boolean; offRoute?: boolean; routeFound?: boolean; noRoute?: boolean } = {},
): string {
  if (opts.noRoute) return navCopy.noRoute;
  if (opts.offRoute) return navCopy.offRouteFinding;
  if (opts.routeFound) return navCopy.newRouteFound;
  if (step?.maneuver === "arrive") {
    const point = (opts.destinationName ?? "").trim() || "the evacuation point";
    const base = fillCopy(navCopy.arrived, { "point name": point });
    return opts.inHazardZone ? `${base} ${navCopy.arrivedInHazard}` : base;
  }
  const phrase = maneuverPhrase(step);
  const distance = formatDistance(distanceToManeuverM);
  if (step?.maneuver === "continue" || !distance) return phrase;
  if (!phrase) return "";
  const lowered = phrase.charAt(0).toLowerCase() + phrase.slice(1);
  return fillCopy(navCopy.bannerInDistance, { distance, maneuver: lowered });
}
