import { esc } from "../ui/html";

/**
 * Nav notices (Sean 2:44–2:46 PM PT):
 * - The no-route fallback in the turn card can be dismissed with an X; a compact
 *   "No route found" chip brings it back. Lawyer's full wording is unchanged.
 * - When the device fix is outside the loaded pack bounds, a compact dismissible
 *   notice says so, and Practice offers "Use demo location".
 * All checks run on the device. No location is sent anywhere.
 */

/**
 * Strings cleared by Lawyer 2026-12-04 2:55 PM PT (see lawyer-tabs-copy-2026-12-04.md).
 */
export const noticeCopy = {
  /** Collapsed chip, only when no official alert is active. */
  noRouteChip: "No route found",
  /** Collapsed chip during an official alert. */
  noRouteChipAlert: "No route found. Go to high ground or inland now.",
  /** X button accessible names. */
  dismissNoRoute: "Dismiss",
  showNoRoute: "Show the full no-route message",
  /** Outside-area notice and its sub-line. */
  outsideArea: "You're outside the {region} map area.",
  outsideAreaSub: "Directions and points only work inside this area. Follow official instructions.",
  dismissOutsideArea: "Dismiss",
  /** Practice only, never during an official alert. {place} comes from the loaded pack's region. */
  useDemoLocation: "Use demo location ({place})",
  /** Persistent line while the demo location is on. */
  demoActive: "Demo location. This is not where you are.",
} as const;

const NO_ROUTE_COLLAPSED_STORE_ID = "evacup.nav.noRouteCollapsed.v1";
const OUTSIDE_DISMISSED_STORE_ID = "evacup.nav.outsideDismissed.v1";
const DEMO_LOCATION_STORE_ID = "evacup.nav.demoLocation.v1";

function ss(): Storage | null {
  try {
    return globalThis.sessionStorage ?? null;
  } catch {
    return null;
  }
}
function flag(key: string): boolean {
  try {
    return ss()?.getItem(key) === "1";
  } catch {
    return false;
  }
}
function setFlag(key: string, on: boolean): void {
  try {
    if (on) ss()?.setItem(key, "1");
    else ss()?.removeItem(key);
  } catch {
    /* ignore */
  }
}

export const isNoRouteCollapsed = () => flag(NO_ROUTE_COLLAPSED_STORE_ID);
export const setNoRouteCollapsed = (on: boolean) => setFlag(NO_ROUTE_COLLAPSED_STORE_ID, on);
export const isOutsideDismissed = () => flag(OUTSIDE_DISMISSED_STORE_ID);
export const setOutsideDismissed = (on: boolean) => setFlag(OUTSIDE_DISMISSED_STORE_ID, on);
export const isDemoLocation = () => flag(DEMO_LOCATION_STORE_ID);
export const setDemoLocation = (on: boolean) => setFlag(DEMO_LOCATION_STORE_ID, on);

export type Bounds = readonly [west: number, south: number, east: number, north: number];

/** True when the fix is outside the pack bounds. Pure on-device check. */
export function isOutsidePackBounds(lat: number, lon: number, bounds: Bounds | undefined): boolean {
  if (!bounds || bounds.length !== 4 || !Number.isFinite(lat) || !Number.isFinite(lon)) return false;
  const [w, s, e, n] = bounds;
  return lon < w || lon > e || lat < s || lat > n;
}

export function outsideAreaText(region: string): string {
  return noticeCopy.outsideArea.replace("{region}", region);
}

/** Returns the place part of the loaded pack's region name (e.g. "Town, State" -> "Town"). */
export function demoPlaceName(region: string): string {
  return region.split(",")[0].trim() || region;
}

export function useDemoLocationLabel(region: string): string {
  return noticeCopy.useDemoLocation.replace("{place}", demoPlaceName(region));
}

const X_ICON = `<svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"/></svg>`;

/** X button inside the no-route turn card (48px target). */
export function noRouteDismissHtml(): string {
  return `<button type="button" class="notice-x no-route-x" data-no-route-dismiss aria-label="${esc(noticeCopy.dismissNoRoute)}">${X_ICON}</button>`;
}

/** Compact chip on the map after the no-route fallback is dismissed. */
export function noRouteChipText(alertActive: boolean): string {
  return alertActive ? noticeCopy.noRouteChipAlert : noticeCopy.noRouteChip;
}

export function noRouteChipHtml(collapsed: boolean, alertActive = false): string {
  return `<button type="button" class="map-chip no-route-chip" data-no-route-chip data-alert-active="${
    alertActive ? "1" : "0"
  }" aria-label="${esc(noticeCopy.showNoRoute)}"${collapsed ? "" : " hidden"}>${esc(noRouteChipText(alertActive))}</button>`;
}

/** Persistent line while the demo location is on (Practice only). */
export function demoLineHtml(active: boolean): string {
  return `<p class="demo-line" data-demo-line role="status"${active ? "" : " hidden"}>${esc(noticeCopy.demoActive)}</p>`;
}

/** Compact outside-area notice over the map. */
export function outsideAreaNoticeHtml(region: string, demoAllowed: boolean): string {
  return `<div class="map-notice outside-area-notice" data-outside-notice role="status" hidden><span class="map-notice-text">${esc(
    outsideAreaText(region),
  )}<span class="map-notice-sub" data-outside-sub>${esc(noticeCopy.outsideAreaSub)}</span></span>${
    demoAllowed
      ? `<button type="button" class="map-notice-action" data-use-demo-location>${esc(useDemoLocationLabel(region))}</button>`
      : ""
  }<button type="button" class="notice-x" data-outside-dismiss aria-label="${esc(noticeCopy.dismissOutsideArea)}">${X_ICON}</button></div>`;
}

/** Show or hide the outside-area notice. Coming back inside the area resets a dismissal. */
export function updateOutsideNotice(root: ParentNode, outside: boolean): void {
  const notice = root.querySelector<HTMLElement>("[data-outside-notice]");
  const view = root.querySelector<HTMLElement>(".route-view, [data-nav-route]");
  if (!outside) setOutsideDismissed(false);
  if (notice) notice.hidden = !outside || isOutsideDismissed();
  // While the fix is outside the pack the turn card is hidden; it returns after
  // "Use demo location" or once the fix is back inside.
  view?.setAttribute("data-outside-area", outside ? "1" : "0");
}

/** Turn the demo location off and hide its line (Practice ended, or an official alert is active). */
export function clearDemoLocation(root?: ParentNode): void {
  setDemoLocation(false);
  const line = root?.querySelector<HTMLElement>("[data-demo-line]");
  if (line) line.hidden = true;
}

/**
 * Demo location is Practice only and never during an official alert. Call on every
 * render: it clears a stale flag when Practice has ended or an alert is active.
 * Returns whether the demo location is on.
 */
export function reconcileDemoLocation(practice: boolean, alertActive: boolean): boolean {
  if (!practice || alertActive) {
    setDemoLocation(false);
    return false;
  }
  return isDemoLocation();
}

/** Each new route attempt re-expands the full fallback (never auto-collapse). */
export function reexpandNoRoute(root?: ParentNode): void {
  setNoRouteCollapsed(false);
  const view = root?.querySelector<HTMLElement>(".route-view");
  if (view && view.getAttribute("data-route-state") === "no-route") view.setAttribute("data-no-route-collapsed", "0");
  const chip = root?.querySelector<HTMLElement>("[data-no-route-chip]");
  if (chip) chip.hidden = true;
}

/** Add or remove the X button and chip when the route state changes after a reroute. */
export function syncNoRouteControls(root: ParentNode, noRoute: boolean, alertActive = false): void {
  const slot = root.querySelector<HTMLElement>("[data-instr-slot]");
  const map = root.querySelector<HTMLElement>(".route-map");
  const view = root.querySelector<HTMLElement>(".route-view");
  const x = root.querySelector<HTMLElement>("[data-no-route-dismiss]");
  const chip = root.querySelector<HTMLElement>("[data-no-route-chip]");
  if (noRoute) {
    if (slot && !x) slot.insertAdjacentHTML("beforeend", noRouteDismissHtml());
    if (map && !chip) {
      const anchor = map.querySelector("[data-outside-notice]");
      if (anchor) anchor.insertAdjacentHTML("beforebegin", noRouteChipHtml(isNoRouteCollapsed(), alertActive));
      else map.insertAdjacentHTML("afterbegin", noRouteChipHtml(isNoRouteCollapsed(), alertActive));
    } else if (chip) {
      chip.textContent = noRouteChipText(alertActive);
      chip.setAttribute("data-alert-active", alertActive ? "1" : "0");
    }
    view?.setAttribute("data-no-route-collapsed", isNoRouteCollapsed() ? "1" : "0");
  } else {
    x?.remove();
    chip?.remove();
    view?.setAttribute("data-no-route-collapsed", "0");
  }
}

/** X / chip / outside-notice / demo-location buttons on the phone nav screen. Returns a cleanup function. */
export function bindNavNoticeControls(root: HTMLElement, o: { onDemoLocation?: () => void } = {}): () => void {
  const onClick = (event: Event) => {
    const target = event.target as HTMLElement | null;
    if (!target) return;
    const view = root.querySelector<HTMLElement>(".route-view");
    if (target.closest("[data-no-route-dismiss]")) {
      event.preventDefault();
      setNoRouteCollapsed(true);
      view?.setAttribute("data-no-route-collapsed", "1");
      const chip = root.querySelector<HTMLElement>("[data-no-route-chip]");
      if (chip) chip.hidden = false;
      chip?.focus();
      return;
    }
    if (target.closest("[data-no-route-chip]")) {
      setNoRouteCollapsed(false);
      view?.setAttribute("data-no-route-collapsed", "0");
      const chip = root.querySelector<HTMLElement>("[data-no-route-chip]");
      if (chip) chip.hidden = true;
      root.querySelector<HTMLElement>("[data-no-route-dismiss]")?.focus();
      return;
    }
    if (target.closest("[data-outside-dismiss]")) {
      setOutsideDismissed(true);
      const notice = root.querySelector<HTMLElement>("[data-outside-notice]");
      if (notice) notice.hidden = true;
      return;
    }
    if ((import.meta.env.VITE_TEST_TOOLS === "1" || import.meta.env.MODE === "test")
      && target.closest("[data-use-demo-location]")) {
      setDemoLocation(true);
      const notice = root.querySelector<HTMLElement>("[data-outside-notice]");
      if (notice) notice.hidden = true;
      view?.setAttribute("data-outside-area", "0");
      const line = root.querySelector<HTMLElement>("[data-demo-line]");
      if (line) line.hidden = false;
      o.onDemoLocation?.();
    }
  };
  root.addEventListener("click", onClick);
  return () => root.removeEventListener("click", onClick);
}
