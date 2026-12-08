import type { EvacPoint } from "../adapter/types";
import { tabsCopy } from "./tabsCopy";
import { fillTemplate } from "./tabsCopy";

// sessionStorage slots for this trip: the chosen point's ID, a change being computed, a
// one-time toast, and IDs of points whose risk checks already passed.
/**
 * Chosen destination (Lawyer 3:17 PM PT).
 * - The default is the nearest official assembly area.
 * - A choice lasts for the current trip only. It lives in sessionStorage (this tab, this device),
 *   is cleared when navigation ends and whenever GO NOW is opened again, and is never persisted.
 * - Only official assembly areas and the user's own points (with a location) can be chosen. Never POIs.
 */
const CHOSEN_SLOT = "evacup.dest.chosen.v1";
const PENDING_SLOT = "evacup.dest.pending.v1";
const TOAST_SLOT = "evacup.dest.toast.v1";
const PASSED_SLOT = "evacup.dest.passed.v1";

// Same best-effort sessionStorage helpers as in navSession.ts: errors are swallowed.
function ss(): Storage | null {
  try {
    return globalThis.sessionStorage ?? null;
  } catch {
    return null;
  }
}
function get(k: string): string | null {
  try {
    return ss()?.getItem(k) ?? null;
  } catch {
    return null;
  }
}
function set(k: string, v: string | null): void {
  try {
    if (v === null) ss()?.removeItem(k);
    else ss()?.setItem(k, v);
  } catch {
    /* best effort */
  }
}

/**
 * Feature flag. On by default after Lawyer's 3:17 PM clearance. `VITE_CHOOSE_DESTINATION=0` turns
 * it off: no Change, no Go here, no chooser, nearest-only routing. Tests can override with
 * `setChooseDestinationFlag`.
 */
let flagOverride: boolean | null = null;
export function setChooseDestinationFlag(v: boolean | null): void {
  flagOverride = v;
}
export function chooseDestinationEnabled(): boolean {
  if (flagOverride !== null) return flagOverride;
  try {
    return (import.meta as unknown as { env?: Record<string, string | undefined> }).env?.VITE_CHOOSE_DESTINATION !== "0";
  } catch {
    return true;
  }
}

/** The ID the user chose for this trip, or null (also null while the feature flag is off). */
export function getChosenId(): string | null {
  return chooseDestinationEnabled() ? get(CHOSEN_SLOT) : null;
}
/** Remember the chosen point for this trip. Stored even when the flag is off; reads then ignore it. */
export function setChosenId(id: string): void {
  set(CHOSEN_SLOT, id);
}
/** Every new GO NOW and the end of a trip reset to the nearest point. */
export function clearChosen(): void {
  set(CHOSEN_SLOT, null);
  set(PENDING_SLOT, null);
  set(TOAST_SLOT, null);
  set(PASSED_SLOT, null);
}

/** Points whose risk checks already passed this trip are not asked again. */
export function isPassed(id: string): boolean {
  try {
    return (JSON.parse(get(PASSED_SLOT) ?? "[]") as string[]).includes(id);
  } catch {
    return false;
  }
}
/** Record that a point's risk checks passed, so it is not asked about again this trip. */
export function markPassed(id: string): void {
  let list: string[] = [];
  try {
    list = JSON.parse(get(PASSED_SLOT) ?? "[]") as string[];
  } catch {
    list = [];
  }
  if (!list.includes(id)) list.push(id);
  set(PASSED_SLOT, JSON.stringify(list));
}

/** A mid-trip change that is being computed (shows "Finding a way to …"). */
export function setPendingChange(id: string | null): void {
  set(PENDING_SLOT, id);
}
export function getPendingChange(): string | null {
  return get(PENDING_SLOT);
}

// A one-time message about a destination change: "finding" (computing a new way), "changed"
// or "failed". `hazard` is an optional extra line for a destination inside the hazard zone.
export type DestToast = { kind: "changed" | "failed" | "finding"; text: string; hazard?: string };
/** Store the toast for the next render, or clear it with null. */
export function setDestToast(t: DestToast | null): void {
  set(TOAST_SLOT, t ? JSON.stringify(t) : null);
}
/** Read once: a toast is shown for one render. */
export function takeDestToast(): DestToast | null {
  const raw = get(TOAST_SLOT);
  set(TOAST_SLOT, null);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as DestToast;
  } catch {
    return null;
  }
}

/** Points that can be a destination: official assembly areas and own points with a location. */
export function choosablePoints(points: readonly EvacPoint[]): EvacPoint[] {
  return points.filter((p) => Boolean(p.location) && (p.kind === "official" || p.kind === "custom"));
}

/** True for the user's own saved point (as opposed to an official assembly area). */
export function isCustom(p: Pick<EvacPoint, "kind">): boolean {
  return p.kind === "custom";
}

// With no distance text, the " · {distance} {direction}, straight line" part is cut from the
// template. Otherwise the text is split at its last space into distance and direction words.
/** Start-screen sub line (Lawyer verbatim). The distance part is dropped without a fix. */
export function destinationSub(p: EvacPoint, chosen: boolean, distanceText: string): string {
  const template = isCustom(p) ? tabsCopy.subChosenCustom : chosen ? tabsCopy.subChosenOfficial : tabsCopy.subNearest;
  if (!distanceText) {
    // "Nearest assembly area" / "You chose this assembly area" / "My point · Not official".
    return template.replace(/ · \{distance\} \{direction\}, straight line$/, "").replace(/ · \{distance\} \{direction\}, straight line/, "");
  }
  const at = distanceText.lastIndexOf(" ");
  return fillTemplate(template, { distance: distanceText.slice(0, at), direction: distanceText.slice(at + 1) });
}

/** The hazard line shown on the destination row and in Details for the whole trip (inZone true only). */
export function hazardLine(p: { inZone?: boolean } | undefined): string {
  return p?.inZone === true ? tabsCopy.toastHazard : "";
}
