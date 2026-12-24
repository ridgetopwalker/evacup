import type { LngLat } from "../adapter/types";
import type { DangerZoneCheck } from "./customPointZone";

/**
 * The steps of adding a custom evacuation point from a map long-press.
 *
 * Why a separate state machine: Sean's rule is that a spot outside the danger zone may be saved
 * directly, but a spot inside a tsunami hazard zone must be double-checked two times before it is
 * saved. Keeping that rule in one small, pure function (no DOM, no map) means it can be tested
 * exactly, and the screen code cannot accidentally skip a warning.
 *
 * Steps:
 *  - menu:    the long-press menu (name, zone status, "Set as evacuation point", "Adjust location", Cancel)
 *  - adjust:  crosshair fine-tuning; the candidate follows the map centre
 *  - confirm: outside the danger zone, one save step that says the spot is outside the mapped zone
 *  - warn1:   inside the danger zone, first warning ("Are you sure you want to continue?")
 *  - warn2:   inside the danger zone, second and final warning ("Save anyway?"). Sean (Dec 21,
 *             2026 6:22 AM PT): the final button stays disabled until the user picks a reason
 *             from the dropdown (Evacuation Structure / Evacuation Berms / Map Is Incorrect).
 *  - saved:   the point was saved
 *
 * Cancel at any step goes back to idle and never saves. "unknown" zone data (the pack has no
 * tsunami polygons) is treated like inside, because the app cannot promise the spot is safe.
 */
export type FlowStep = "idle" | "menu" | "adjust" | "confirm" | "warn1" | "warn2" | "saved";

/**
 * Why the user is saving a custom point inside the danger zone, chosen on the second warning.
 * Stored with the point as an optional field; points saved before this existed have none.
 */
export type DangerZoneReason = "evacuation-structure" | "evacuation-berms" | "map-incorrect";

export const DANGER_ZONE_REASONS: readonly { value: DangerZoneReason; label: string }[] = [
  { value: "evacuation-structure", label: "Evacuation Structure" },
  { value: "evacuation-berms", label: "Evacuation Berms" },
  { value: "map-incorrect", label: "Map Is Incorrect" },
];

export function isDangerZoneReason(value: unknown): value is DangerZoneReason {
  return DANGER_ZONE_REASONS.some((r) => r.value === value);
}

export interface FlowState {
  step: FlowStep;
  location: LngLat | null;
  name: string;
  check: DangerZoneCheck | null;
  /** True when the candidate was moved with the crosshair after the long press. */
  adjusted: boolean;
  /** Where the user came from before a warning, so Cancel on a warning returns there. */
  beforeWarnings: "menu" | "adjust";
  /** Reason picked on the second warning; null until the user picks one. */
  reason: DangerZoneReason | null;
}

export type FlowEvent =
  | { type: "open"; location: LngLat; check: DangerZoneCheck; name?: string }
  | { type: "name"; name: string }
  | { type: "adjust" }
  | { type: "moved"; location: LngLat; check: DangerZoneCheck }
  | { type: "setHere" }
  | { type: "proceed" }
  | { type: "continueAnyway" }
  | { type: "saveAnyway" }
  | { type: "reason"; reason: DangerZoneReason | null }
  | { type: "cancel" };

export const DEFAULT_CUSTOM_NAME = "Custom point";

export const idleFlow: FlowState = {
  step: "idle",
  location: null,
  name: DEFAULT_CUSTOM_NAME,
  check: null,
  adjusted: false,
  beforeWarnings: "menu",
  reason: null,
};

/** Only a spot confirmed outside the mapped tsunami zones may be saved without the two warnings. */
export function needsDoubleCheck(check: DangerZoneCheck | null): boolean {
  return !check || check.status !== "outside";
}

export interface FlowResult {
  state: FlowState;
  /** Set only when the flow reached the point where the app must write the point to storage. */
  save?: { name: string; location: LngLat; inDangerZone: boolean; reason?: DangerZoneReason };
}

function cleanName(name: string): string {
  return name.trim().slice(0, 80) || DEFAULT_CUSTOM_NAME;
}

function decide(state: FlowState, from: "menu" | "adjust"): FlowState {
  return { ...state, step: needsDoubleCheck(state.check) ? "warn1" : "confirm", beforeWarnings: from };
}

function saved(state: FlowState): FlowResult {
  if (!state.location) return { state: idleFlow };
  const next: FlowState = { ...state, step: "saved" };
  const inDangerZone = needsDoubleCheck(state.check);
  return {
    state: next,
    save: {
      name: cleanName(state.name),
      location: state.location,
      inDangerZone,
      // Only a danger-zone save carries the reason the user picked on the second warning.
      ...(inDangerZone && state.reason ? { reason: state.reason } : {}),
    },
  };
}

export function reduceFlow(state: FlowState, event: FlowEvent): FlowResult {
  switch (event.type) {
    case "open":
      return {
        state: {
          ...idleFlow,
          step: "menu",
          location: event.location,
          check: event.check,
          name: event.name ?? DEFAULT_CUSTOM_NAME,
        },
      };
    case "name":
      return { state: { ...state, name: event.name } };
    case "adjust":
      if (state.step !== "menu") return { state };
      return { state: { ...state, step: "adjust" } };
    case "moved":
      // The live status readout follows the crosshair; it never changes the step by itself.
      if (state.step !== "adjust") return { state };
      return { state: { ...state, location: event.location, check: event.check, adjusted: true } };
    case "setHere":
      if (state.step !== "adjust") return { state };
      return { state: decide(state, "adjust") };
    case "proceed":
      // "Set as evacuation point" in the long-press menu.
      if (state.step !== "menu") return { state };
      return { state: decide(state, "menu") };
    case "continueAnyway":
      // First of the two danger-zone confirmations.
      if (state.step === "confirm") return saved(state);
      if (state.step !== "warn1") return { state };
      return { state: { ...state, step: "warn2" } };
    case "saveAnyway":
      // Second of the two danger-zone confirmations: only now may an in-zone point be saved,
      // and only after the user picked a reason for saving inside the danger zone.
      if (state.step !== "warn2" || !state.reason) return { state };
      return saved(state);
    case "reason":
      if (state.step !== "warn2") return { state };
      return { state: { ...state, reason: event.reason } };
    case "cancel":
      if (state.step === "warn1" || state.step === "warn2" || state.step === "confirm") {
        // Backing out of a confirmation returns to where the spot was chosen, and saves nothing.
        // Clearing the reason means a later second warning always starts with nothing selected.
        return { state: { ...state, step: state.beforeWarnings, reason: null } };
      }
      return { state: idleFlow };
    default:
      return { state };
  }
}

/**
 * "Reason: ..." line for a saved custom point, shown on the Points list and on the map point card
 * (Sean, Dec 21, 2026). Empty when the point has no stored reason.
 */
export function dangerZoneReasonText(reason: string | undefined): string {
  const found = DANGER_ZONE_REASONS.find((r) => r.value === reason);
  return found ? `Reason: ${found.label}` : "";
}
