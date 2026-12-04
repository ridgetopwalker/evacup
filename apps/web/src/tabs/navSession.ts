/**
 * Navigation session flags, kept in sessionStorage (this tab only, on the device).
 * - active: directions are running (set when navigation starts, cleared by
 *   "I've arrived" or Stop). A reload of the nav screen keeps the same session.
 * - startCard: the start card shows at every navigation start and closes on
 *   "Got it" or after 50 m along the route. Never on a timer.
 */
const ACTIVE_KEY = "evacup.nav.active.v1";
const START_CARD_KEY = "evacup.nav.startCard.v1";
const ALONG_BASE_KEY = "evacup.nav.alongBase.v1";

export const START_CARD_CLOSE_M = 50;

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

export function isNavActive(): boolean {
  return get(ACTIVE_KEY) === "1";
}

/** Call when the user starts directions (GO NOW bar during a Warning, or the start screen button). */
export function startNavSession(): void {
  set(ACTIVE_KEY, "1");
  set(START_CARD_KEY, "open");
  set(ALONG_BASE_KEY, null);
}

export function endNavSession(): void {
  set(ACTIVE_KEY, null);
  set(START_CARD_KEY, null);
  set(ALONG_BASE_KEY, null);
}

/** A nav screen opened without a recorded start (deep link, reload after the tab closed) still shows the start card once. */
export function ensureNavSession(): void {
  if (!isNavActive()) startNavSession();
}

export function isStartCardOpen(): boolean {
  return get(START_CARD_KEY) !== "closed";
}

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
