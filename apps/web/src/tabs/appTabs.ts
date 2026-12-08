import type { EvacCoreAdapter, RouteView, ScenarioId } from "../adapter/types";
import { backHeader, type FrameOpts } from "../screens/shell";
import { buildAlertState, isOfficialAlert, type AlertState } from "./alertState";
import { clearArrival, saveArrival } from "./arrival";
import { clearChosen } from "./destination";
import { closeStartCard, endNavSession, isNavActive, isStartCardOpen, movedPastStartCard } from "./navSession";
import { scenarioQuery, type TabId } from "./shellChrome";
import { loadShowTestNotice, saveShowTestNotice } from "./testNotice";
import { stopConfirmHtml } from "./detailsScreen";
import { getLastWalkRoute } from "../adapter/coreAdapter";
import { createRouteProgressTracker } from "@evacup/core";

// Which page chrome a screen uses: none, a tab screen (with its tab and scenario), or a
// "takeover" screen that hides the tab bar (the GO NOW start screen, or the nav start card).
export type ChromeSpec =
  | { kind: "none" }
  | { kind: "tab"; tab: TabId; scenario: ScenarioId }
  | { kind: "takeover"; startScreen?: boolean; navStartCard?: boolean };

// sessionStorage keys: the last tab visited, and (with the tab name added) its scroll position.
const TAB_MEMORY_KEY = "evacup.tabs.last.v1";
const SCROLL_PREFIX = "evacup.tabs.scroll.";

/** Load the decision and alert detail for a scenario and build the alert state. A failed detail load is treated as no detail. */
export async function loadAlertState(core: EvacCoreAdapter, scenario: ScenarioId, practice: boolean): Promise<AlertState> {
  const decision = await core.getDecision(scenario, { practice });
  let detail;
  try {
    detail = await core.getAlertDetail(scenario, { practice });
  } catch {
    detail = undefined;
  }
  return buildAlertState(scenario, decision, detail, practice);
}

// sessionStorage, or null when blocked. Reads and writes here are best effort.
function session(): Storage | null {
  try {
    return globalThis.sessionStorage ?? null;
  } catch {
    return null;
  }
}

/** Last tab visited, used by Back on the GO NOW start screen and pushed screens. */
export function rememberTab(tab: TabId): void {
  try {
    session()?.setItem(TAB_MEMORY_KEY, tab);
  } catch {
    /* ignore */
  }
}

/** Link back to the last tab visited (Home if none was recorded), keeping scenario and practice. */
export function previousTabHref(scenario: ScenarioId, practice: boolean): string {
  let tab: string | null = null;
  try {
    tab = session()?.getItem(TAB_MEMORY_KEY) ?? null;
  } catch {
    tab = null;
  }
  const t: TabId = tab === "map" || tab === "points" || tab === "more" ? tab : "home";
  return `#/${t}${scenarioQuery(scenario, practice)}`;
}

/** A Back header for pushed screens, drawn without any screenshot-mode chrome. */
export function backHeaderHtml(backHref: string): string {
  const frame: FrameOpts = { frame: false, mockPill: false };
  return backHeader(backHref, frame);
}

/** Remember a tab's scroll position for this browser tab. */
export function saveTabScroll(tab: TabId, root: HTMLElement): void {
  const body = root.querySelector<HTMLElement>(".phone > .body");
  try {
    session()?.setItem(SCROLL_PREFIX + tab, String(body?.scrollTop ?? 0));
  } catch {
    /* ignore */
  }
}

/** Scroll a tab back to its saved position, if one was saved. */
export function restoreTabScroll(tab: TabId, root: HTMLElement): void {
  const body = root.querySelector<HTMLElement>(".phone > .body");
  if (!body) return;
  try {
    const v = Number(session()?.getItem(SCROLL_PREFIX + tab) ?? "0");
    if (Number.isFinite(v) && v > 0) body.scrollTop = v;
  } catch {
    /* ignore */
  }
}

// Module state: the progress tracker and the route it was built from. A different route
// object (a new or changed route) builds a new tracker. Note the route comes from
// getLastWalkRoute(), so this follows the walking route.
/**
 * Along-route distance from core's progress tracker, for the 50 m start-card close.
 * The tracker is created lazily from the last core walk route. Position stays on device.
 */
let alongTracker: ReturnType<typeof createRouteProgressTracker> | null = null;
let alongRouteRef: unknown = null;
export function alongRouteDistanceM(lat: number, lon: number, accuracyM: number): number | null {
  const route = getLastWalkRoute();
  if (!route) return null;
  if (alongRouteRef !== route) {
    alongRouteRef = route;
    try {
      alongTracker = createRouteProgressTracker(route);
    } catch {
      alongTracker = null;
    }
  }
  if (!alongTracker) return null;
  try {
    return alongTracker.update({ lat, lon, accuracyM }).alongRouteDistanceM;
  } catch {
    return null;
  }
}

// Everything the tab handlers need: a render function, the current route name, the
// scenario and practice flag, the alert state, the route view (or a getter for the
// latest one), and callbacks for ending navigation and releasing the wake lock.
export interface TabsBindOpts {
  render: () => Promise<void>;
  routeName: string;
  scenario: ScenarioId;
  practice: boolean;
  alert: AlertState;
  routeView?: RouteView;
  /** Returns the latest active route view (including after in-place mid-trip destination changes). */
  getRouteView?: () => RouteView | undefined;
  onEndNav?: () => void;
  releaseWakeLock?: () => void;
}

// Navigate to a hash route, skipping the assignment if it is already the current one.
function go(hash: string): void {
  if (location.hash === hash) return;
  location.hash = hash;
}

// Binds every click and key handler for the tabs shell and returns one function that removes
// them all. Handlers, in order: tab memory and scroll, the test-notice switch, the start
// card, "I've arrived", the Stop directions confirmation (Keep is the default and takes
// focus, Escape and Back cancel it, Tab stays inside the dialog), clearing the chosen
// destination on every new GO NOW, clearing the arrival state when directions start
// again, and the history entry that makes the system Back button open Details on the nav
// screen instead of leaving navigation.
/** Click and key handling for the tabs shell, start card, arrival, Details and Stop confirm. */
export function bindTabsInteractions(root: HTMLElement, o: TabsBindOpts): () => void {
  const cleanups: Array<() => void> = [];
  const on = <K extends keyof HTMLElementEventMap>(el: EventTarget | null, type: K | string, fn: (e: Event) => void) => {
    if (!el) return;
    el.addEventListener(type, fn);
    cleanups.push(() => el.removeEventListener(type, fn));
  };

  // Remember the current tab for Back targets.
  const tabLink = root.querySelector<HTMLElement>('.tab[aria-current="page"]');
  const currentTab = tabLink?.dataset.tab as TabId | undefined;
  if (currentTab) {
    rememberTab(currentTab);
    restoreTabScroll(currentTab, root);
    const body = root.querySelector<HTMLElement>(".phone > .body");
    on(body, "scroll", () => saveTabScroll(currentTab, root));
  }

  // Test-build notice switch (More).
  const notice = root.querySelector<HTMLButtonElement>("[data-notice-toggle]");
  on(notice, "click", () => {
    const next = !loadShowTestNotice();
    saveShowTestNotice(next);
    void o.render();
  });

  // Start card: Got it closes it (never a timer).
  const gotIt = root.querySelector<HTMLButtonElement>("[data-start-card-gotit]");
  on(gotIt, "click", () => {
    closeStartCard();
    void o.render();
  });

  // The arrival record uses the route's destination ID, or the destination name when the
  // route view has no ID. It is tied to the active official alert (if any).
  // "I've arrived": ends navigation, lands on Home, stores the arrival on the device.
  root.querySelectorAll<HTMLElement>("[data-arrived]").forEach((btn) => {
    on(btn, "click", () => {
      const rv = o.getRouteView?.() ?? o.routeView;
      const pointName = rv?.destinationName ?? "";
      saveArrival({
        pointId: rv?.destinationId ?? pointName,
        warningId: isOfficialAlert(o.alert.kind) ? o.alert.alertId : null,
        pointName,
        inHazardZone: Boolean(rv?.destinationInHazardZone),
        alertKind: o.alert.kind,
      });
      endNavSession();
      o.onEndNav?.();
      o.releaseWakeLock?.();
      go(`#/home${scenarioQuery(o.scenario, o.practice)}`);
    });
  });

  // Stop directions (Details): opens the confirm. Keep directions is default.
  const stopOpen = root.querySelector<HTMLButtonElement>("[data-stop-open]");
  // Opening the dialog also adds a history entry, so the system Back button cancels it.
  const showConfirm = () => {
    if (root.querySelector("[data-stop-scrim]")) return;
    const phone = root.querySelector<HTMLElement>(".phone") ?? root;
    phone.insertAdjacentHTML("beforeend", stopConfirmHtml(o.alert));
    root.querySelector<HTMLButtonElement>("[data-stop-keep]")?.focus();
    history.pushState({ evacupStopConfirm: true }, "");
  };
  const hideConfirm = (fromHistory: boolean) => {
    const scrim = root.querySelector<HTMLElement>("[data-stop-scrim]");
    if (!scrim) return;
    scrim.remove();
    stopOpen?.focus();
    if (!fromHistory && (history.state as { evacupStopConfirm?: boolean } | null)?.evacupStopConfirm) history.back();
  };
  on(stopOpen, "click", showConfirm);
  on(root, "click", (e) => {
    const target = e.target as HTMLElement | null;
    if (!target) return;
    if (target.closest("[data-stop-keep]") || target.matches("[data-stop-scrim]")) {
      hideConfirm(false);
      return;
    }
    // Confirmed Stop: ends the session, releases the wake lock and opens the Map tab.
    if (target.closest("[data-stop-confirm]")) {
      endNavSession();
      o.onEndNav?.();
      o.releaseWakeLock?.();
      go(`#/map${scenarioQuery(o.scenario, o.practice)}`);
    }
  });
  const onKey = (e: Event) => {
    const k = (e as KeyboardEvent).key;
    if (!root.querySelector("[data-stop-scrim]")) return;
    if (k === "Escape") {
      e.preventDefault();
      hideConfirm(false);
    } else if (k === "Tab") {
      // Keep focus inside the dialog.
      const focusables = Array.from(root.querySelectorAll<HTMLElement>(".stop-dialog button"));
      if (!focusables.length) return;
      const i = focusables.indexOf(document.activeElement as HTMLElement);
      const next = (e as KeyboardEvent).shiftKey ? i - 1 : i + 1;
      e.preventDefault();
      focusables[(next + focusables.length) % focusables.length]?.focus();
    }
  };
  on(document, "keydown", onKey);
  const onPop = () => {
    if (root.querySelector("[data-stop-scrim]")) {
      // Back = Keep directions.
      root.querySelector("[data-stop-scrim]")?.remove();
      stopOpen?.focus();
      return;
    }
    if (o.routeName === "nav" && isNavActive()) {
      // System Back on the nav screen opens Details; it never ends navigation.
      history.pushState({ evacupNavGuard: true }, "", location.href);
      go(`#/details${scenarioQuery(o.scenario, o.practice)}`);
    }
  };
  on(window, "popstate", onPop);

  if (root.querySelector("[data-stop-scrim]")) root.querySelector<HTMLButtonElement>("[data-stop-keep]")?.focus();

  // Every new GO NOW (the tab, the Warning bar, the Warning takeover button) resets to the nearest point.
  root.querySelectorAll<HTMLElement>("[data-reset-dest]").forEach((el) => {
    on(el, "click", () => clearChosen());
  });

  // Starting directions again from the Warning GO NOW bar clears the arrival state.
  root.querySelectorAll<HTMLElement>("[data-start-nav]").forEach((el) => {
    on(el, "click", () => clearArrival());
  });

  // Nav: history guard so system Back opens Details.
  if (o.routeName === "nav" && !(history.state as { evacupNavGuard?: boolean } | null)?.evacupNavGuard) {
    history.pushState({ evacupNavGuard: true }, "", location.href);
  }

  return () => {
    for (const fn of cleanups) fn();
  };
}

/** Called for each live GPS fix on the nav screen: close the start card after 50 m along the route. */
export function maybeCloseStartCardByDistance(root: HTMLElement, lat: number, lon: number, accuracyM: number, rerender: () => void, progressM?: number): void {
  if (!isStartCardOpen()) return;
  if (!root.querySelector("[data-start-card]")) return;
  const along = progressM ?? alongRouteDistanceM(lat, lon, accuracyM);
  if (along === null) return;
  if (movedPastStartCard(along)) {
    closeStartCard();
    rerender();
  }
}

