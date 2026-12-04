import type { LngLat } from "@evacup/core";
import type { RouteStep } from "../adapter/types";
import { fillCopy, navCopy } from "./navCopy";

/**
 * Progress along a route the core router already returned.
 *
 * TODO(Sol): replace PlaceholderNavProgress with the core nav-progress API
 * (current step from GPS, distance-to-turn, off-route, arrival, re-route).
 * The UI must not grow its own routing or geometry engine.
 */
export interface NavProgress {
  /** Index into the step list for the maneuver the user is approaching. */
  currentStepIndex: number;
  /** Metres until that maneuver. */
  distanceToManeuverM: number;
  offRoute: boolean;
  arrived: boolean;
}

export interface NavProgressInput {
  steps: readonly RouteStep[];
  routeGeometry: readonly LngLat[];
  /** Device position, if the user allowed location. Never sent to a server. */
  position?: LngLat;
}

export interface NavProgressProvider {
  getProgress(input: NavProgressInput): NavProgress;
}

function firstManeuverIndex(steps: readonly RouteStep[]): number {
  const idx = steps.findIndex((s) => s.maneuver && s.maneuver !== "start");
  if (idx >= 0) return idx;
  return steps.length ? 0 : 0;
}

/**
 * Placeholder until Sol's progress API lands.
 * Uses the first non-start step already returned by core, and that step's distanceM.
 * Ignores live position.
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

export const navProgress: NavProgressProvider = new PlaceholderNavProgress();

export function formatDistance(meters: number): string {
  if (!Number.isFinite(meters) || meters < 0) return "";
  if (meters >= 1000) {
    const km = meters / 1000;
    const n = km >= 10 ? Math.round(km) : Math.round(km * 10) / 10;
    return `${n} km`;
  }
  const n = meters >= 100 ? Math.round(meters / 10) * 10 : Math.round(meters);
  return `${n} m`;
}

function streetOf(step: RouteStep | undefined): string {
  return (step?.edgeName ?? "").trim();
}

function maneuverPhrase(step: RouteStep | undefined): string {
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
