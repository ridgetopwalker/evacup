import { esc } from "../ui/html";

/**
 * Nav notices (Sean 2:44–2:46 PM PT):
 * - The no-route fallback in the turn card can be dismissed with an X; a compact
 *   "No route found" chip brings it back. Lawyer's full wording is unchanged.
 * - When the device fix is outside the loaded pack bounds, a compact dismissible
 *   notice says so, and Practice offers "Use demo location".
 * All checks run on the device. No location is sent anywhere.
 */

export const noticeCopy = {
  /** Short chip label (COPY: Lawyer pending). */
  noRouteChip: "No route found",
  /** X button accessible names (COPY: Lawyer pending). */
  dismissNoRoute: "Dismiss",
  showNoRoute: "Show the full no-route message",
  /** Outside-area notice (COPY: Lawyer pending). */
  outsideArea: "You're outside the {region} map area.",
  dismissOutsideArea: "Dismiss",
  /** Practice only (COPY: Lawyer pending). */
  useDemoLocation: "Use demo location",
} as const;

const NO_ROUTE_COLLAPSED_KEY = "evacup.nav.noRouteCollapsed.v1";
const OUTSIDE_DISMISSED_KEY = "evacup.nav.outsideDismissed.v1";
const DEMO_LOCATION_KEY = "evacup.nav.demoLocation.v1";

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

export const isNoRouteCollapsed = () => flag(NO_ROUTE_COLLAPSED_KEY);
export const setNoRouteCollapsed = (on: boolean) => setFlag(NO_ROUTE_COLLAPSED_KEY, on);
export const isOutsideDismissed = () => flag(OUTSIDE_DISMISSED_KEY);
export const setOutsideDismissed = (on: boolean) => setFlag(OUTSIDE_DISMISSED_KEY, on);
export const isDemoLocation = () => flag(DEMO_LOCATION_KEY);
export const setDemoLocation = (on: boolean) => setFlag(DEMO_LOCATION_KEY, on);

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

const X_ICON = `<svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"/></svg>`;

/** X button inside the no-route turn card (48px target). */
export function noRouteDismissHtml(): string {
  return `<button type="button" class="notice-x no-route-x" data-no-route-dismiss aria-label="${esc(noticeCopy.dismissNoRoute)}">${X_ICON}</button>`;
}

/** Compact chip on the map after the no-route fallback is dismissed. */
export function noRouteChipHtml(collapsed: boolean): string {
  return `<button type="button" class="map-chip no-route-chip" data-no-route-chip aria-label="${esc(
    noticeCopy.showNoRoute,
  )}"${collapsed ? "" : " hidden"}>${esc(noticeCopy.noRouteChip)}</button>`;
}

/** Compact outside-area notice over the map. */
export function outsideAreaNoticeHtml(region: string, practice: boolean): string {
  return `<div class="map-notice outside-area-notice" data-outside-notice role="status" hidden><span class="map-notice-text">${esc(
    outsideAreaText(region),
  )}</span>${
    practice
      ? `<button type="button" class="map-notice-action" data-use-demo-location>${esc(noticeCopy.useDemoLocation)}</button>`
      : ""
  }<button type="button" class="notice-x" data-outside-dismiss aria-label="${esc(noticeCopy.dismissOutsideArea)}">${X_ICON}</button></div>`;
}

/** Show or hide the outside-area notice. Coming back inside the area resets a dismissal. */
export function updateOutsideNotice(root: ParentNode, outside: boolean): void {
  const notice = root.querySelector<HTMLElement>("[data-outside-notice]");
  if (!outside) setOutsideDismissed(false);
  if (notice) notice.hidden = !outside || isOutsideDismissed();
}

/** Add or remove the X button and chip when the route state changes after a reroute. */
export function syncNoRouteControls(root: ParentNode, noRoute: boolean): void {
  const slot = root.querySelector<HTMLElement>("[data-instr-slot]");
  const map = root.querySelector<HTMLElement>(".route-map");
  const view = root.querySelector<HTMLElement>(".route-view");
  const x = root.querySelector<HTMLElement>("[data-no-route-dismiss]");
  const chip = root.querySelector<HTMLElement>("[data-no-route-chip]");
  if (noRoute) {
    if (slot && !x) slot.insertAdjacentHTML("beforeend", noRouteDismissHtml());
    if (map && !chip) {
      const anchor = map.querySelector("[data-outside-notice]");
      if (anchor) anchor.insertAdjacentHTML("beforebegin", noRouteChipHtml(isNoRouteCollapsed()));
      else map.insertAdjacentHTML("afterbegin", noRouteChipHtml(isNoRouteCollapsed()));
    }
    view?.setAttribute("data-no-route-collapsed", isNoRouteCollapsed() ? "1" : "0");
  } else {
    x?.remove();
    chip?.remove();
    view?.setAttribute("data-no-route-collapsed", "0");
  }
}

/** X / chip / outside-notice / demo-location buttons on the phone nav screen. */
export function bindNavNoticeControls(root: HTMLElement, o: { onDemoLocation?: () => void } = {}): void {
  root.addEventListener("click", (event) => {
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
    if (target.closest("[data-use-demo-location]")) {
      setDemoLocation(true);
      const notice = root.querySelector<HTMLElement>("[data-outside-notice]");
      if (notice) notice.hidden = true;
      o.onDemoLocation?.();
    }
  });
}
