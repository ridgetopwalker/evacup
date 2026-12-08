/**
 * Navigation session flags, kept in sessionStorage (this tab only, on the device).
 * - active: directions are running (set when navigation starts, cleared by
 *   "I've arrived" or Stop). A reload of the nav screen keeps the same session.
 * - startCard: the start card shows at every navigation start and closes on
 *   "Got it" or after 50 m along the route. Never on a timer.
 */
import { clearChosen } from "./destination";

// sessionStorage keys: whether directions are running, whether the start card is open, the
// along-route distance when the trip began, and the Map / Directions choice.
const ACTIVE_KEY = "evacup.nav.active.v1";
const START_CARD_KEY = "evacup.nav.startCard.v1";
const ALONG_BASE_KEY = "evacup.nav.alongBase.v1";
const NAV_VIEW_KEY = "evacup.nav.view.v1";

export const START_CARD_CLOSE_M = 50;

// sessionStorage, or null when it is missing or blocked. Every helper below is best effort:
// a storage error is swallowed and the flag then reads as unset.
function ss(): Storage | null {
  try {
    return globalThis.sessionStorage ?? null;
  } catch {
    return null;
  }
}

function get(key: string): string | null {
  try {
    return ss()?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

function set(key: string, value: string | null): void {
  try {
    if (value === null) ss()?.removeItem(key);
    else ss()?.setItem(key, value);
  } catch {
    /* storage blocked: session flags are best effort */
  }
}

/** True while a navigation session is recorded for this browser tab. */
export function isNavActive(): boolean {
  return get(ACTIVE_KEY) === "1";
}

/** Call when the user starts directions (GO NOW bar during a Warning, or the start screen button). */
export function startNavSession(): void {
  set(NAV_VIEW_KEY, null);
  set(ACTIVE_KEY, "1");
  set(START_CARD_KEY, "open");
  set(ALONG_BASE_KEY, null);
}

/** End the session: clears every flag and also forgets the chosen destination (see destination.ts). */
export function endNavSession(): void {
  set(ACTIVE_KEY, null);
  set(START_CARD_KEY, null);
  set(ALONG_BASE_KEY, null);
  // The view and a chosen destination last for this trip only.
  set(NAV_VIEW_KEY, null);
  clearChosen();
}

export type NavView = "map" | "directions";

/** Map | Directions choice for this trip. A new trip starts in Map view. */
export function getNavView(): NavView {
  return get(NAV_VIEW_KEY) === "directions" ? "directions" : "map";
}
export function setNavView(v: NavView): void {
  set(NAV_VIEW_KEY, v === "directions" ? "directions" : null);
}

/** A nav screen opened without a recorded start (deep link, reload after the tab closed) still shows the start card once. */
export function ensureNavSession(): void {
  if (!isNavActive()) startNavSession();
}

/** The start card counts as open unless it was explicitly closed, so it is also "open" when no session exists. */
export function isStartCardOpen(): boolean {
  return get(START_CARD_KEY) !== "closed";
}

/** Record that the start card was closed (by "Got it" or by moving far enough along the route). */
export function closeStartCard(): void {
  set(START_CARD_KEY, "closed");
}

/**
 * Distance along the route since navigation started. Returns true once the user
 * has moved START_CARD_CLOSE_M along the route (core `alongRouteDistanceM`).
 */
export function movedPastStartCard(alongRouteM: number): boolean {
  const baseRaw = get(ALONG_BASE_KEY);
  const base = baseRaw === null ? NaN : Number(baseRaw);
  if (!Number.isFinite(base)) {
    set(ALONG_BASE_KEY, String(alongRouteM));
    return false;
  }
  return alongRouteM - base >= START_CARD_CLOSE_M;
}
