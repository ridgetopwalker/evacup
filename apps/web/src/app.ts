import { t } from "./i18n/en";
import type { EvacCoreAdapter, EvacPoint, MapLayerData, RouteView, ScenarioId, WeatherView } from "./adapter/types";
import { GPS_FLOOD_FIXTURE_LOCATION, GPS_FLOOD_ZONE_PACK, GPS_NOT_LOW_LYING_PACK } from "./adapter/floodFixtures";
import { toLowLyingAnswer } from "./adapter/floodDistant";
import { loadLayerVisibility, toggleLayer } from "./map/layerPrefs";
import type { LayerVisibility, MapLayerId } from "./map/layers";
import { syncLayerToggles } from "./ui/mapOverlays";
import { browserStore, type KeyValueStore } from "./adapter/storage";
import { aboutBackHref, parseRoute } from "./router";
import { decisionScreen } from "./screens/decision";
import { navDesktopScreen, navPhoneScreen } from "./screens/nav";
import { licencesScreen } from "./screens/licences";
import { alertDetailScreen, mapsScreen, pointsScreen, practiceScreen } from "./screens/other";
import { phoneShell, type FrameOpts } from "./screens/shell";
import { esc } from "./ui/html";
import { mountMap, type MapHandle } from "./ui/map";
import { pointCardHtml } from "./map/pointCard";
import { bindNavToast, bindNavViewSwitch, showNavToast, updateNavCard, updateNavDestination } from "./nav/navDom";
import {
  chooseDestinationEnabled,
  choosablePoints,
  clearChosen,
  getChosenId,
  getPendingChange,
  setChosenId,
  setPendingChange,
  takeDestToast,
} from "./tabs/destination";
import { chooserScreen, confirmPick, type ChooserRow } from "./tabs/destinationUi";
import { fillTemplate, tabsCopy } from "./tabs/tabsCopy";
import { getNavView } from "./tabs/navSession";
import type { NavToast } from "./screens/nav";
import { distanceDirectionText, readFixIfGranted, sortNearestFirst, type DeviceFix } from "./tabs/pointsFix";
import { bindDangerZoneToggles, registerDangerZoneMap, syncDangerZoneToggles, unregisterDangerZoneMap } from "./ui/dangerZoneToggle";
import { bindLiveNav, bindVoiceToggle, type LiveNavSession } from "./nav/liveNav";
import { getLastWalkRoute, noRouteView, rerouteWalk, routeViewFromCore } from "./adapter/coreAdapter";
import { CoreNavProgress, navProgress, setNavProgressProvider } from "./nav/navProgress";
import { aboutScreen } from "./screens/credits";
import { settingsScreen } from "./screens/settings";
import { layerRowsHtml } from "./screens/nav";
import { writeUnitsPreference, type UnitsPreference } from "./nav/units";
import { homeTabScreen, withTabChrome } from "./tabs/homeTabs";
import { mapTabScreen } from "./tabs/mapTab";
import { moreTabScreen } from "./tabs/moreTab";
import { goNowStartScreen } from "./tabs/startScreen";
import { detailsScreen } from "./tabs/detailsScreen";
import type { AlertState } from "./tabs/alertState";
import { allowHideTestNotice, bannerVisible, loadShowTestNotice } from "./tabs/testNotice";
import { arrivalApplies, clearArrival, loadArrival } from "./tabs/arrival";
import { ensureNavSession, isNavActive, isStartCardOpen, startNavSession } from "./tabs/navSession";
import { chromeBarsHtml, fitTabLabels, officialAlertBannerHtml, scenarioQuery, testBannerFlowHtml } from "./tabs/shellChrome";
import { backHeaderHtml, bindTabsInteractions, loadAlertState, maybeCloseStartCardByDistance, previousTabHref, type ChromeSpec } from "./tabs/appTabs";
import { bindNavNoticeControls, isOutsidePackBounds, isDemoLocation, reconcileDemoLocation, reexpandNoRoute, setDemoLocation, setNoRouteCollapsed, syncNoRouteControls, updateOutsideNotice } from "./nav/navNotices";
import { isOfficialAlert, isTsunamiAlert } from "./tabs/alertState";

const DESKTOP_MIN_WIDTH = 900;

export interface AppHandle {
  render: () => Promise<void>;
  destroy: () => void;
}

export interface BindOpts {
  core: EvacCoreAdapter;
  render: () => Promise<void>;
  /** Called after a layer toggle changes; applies visibility to the mounted map. */
  onLayersChanged?: (visibility: LayerVisibility) => void;
  store?: KeyValueStore;
  onAccordionOpen?: (acc: HTMLElement) => void | Promise<void>;
  onDownloadMaps?: () => void | Promise<void>;
}

function setOpen(el: Element, open: boolean) {
  el.classList.toggle("open", open);
  const btn = el.querySelector<HTMLElement>("[aria-expanded]");
  if (btn) btn.setAttribute("aria-expanded", String(open));
}

/** Row expand, sheet, settings toggle, and add-point form. Exported for tests. */
export function bindInteractions(root: HTMLElement, opts: BindOpts): void {
  root.querySelectorAll<HTMLInputElement>("[data-units-option]").forEach((input) => {
    input.addEventListener("change", () => {
      if (!input.checked) return;
      const value = input.value;
      if (value === "automatic" || value === "imperial" || value === "metric") {
        writeUnitsPreference(value as UnitsPreference);
      }
    });
  });

  const { core, render } = opts;
  bindDangerZoneToggles(root);
  syncDangerZoneToggles(root);
  root.querySelectorAll<HTMLButtonElement>("[data-layer-toggle]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.layerToggle as MapLayerId;
      const next = toggleLayer(id, opts.store ?? browserStore());
      syncLayerToggles(root, next);
      opts.onLayersChanged?.(next);
    });
  });
  root.querySelectorAll<HTMLButtonElement>(".acc-row").forEach((btn) => {
    btn.addEventListener("click", () => {
      const acc = btn.closest(".acc");
      if (!acc) return;
      const open = !acc.classList.contains("open");
      setOpen(acc, open);
      if (open) void opts.onAccordionOpen?.(acc as HTMLElement);
    });
  });

  root.querySelectorAll<HTMLButtonElement>("[data-download-maps]").forEach((btn) => {
    btn.addEventListener("click", () => {
      void opts.onDownloadMaps?.();
    });
  });
  root.querySelectorAll<HTMLElement>("[data-sheet-toggle]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const sheet = btn.closest(".sheet-slim");
      if (sheet) setOpen(sheet, !sheet.classList.contains("open"));
    });
  });
  const toggle = root.querySelector<HTMLElement>("[data-toggle-autodownload]");
  if (toggle) {
    const flip = async (e: Event) => {
      e.stopPropagation();
      const on = toggle.getAttribute("aria-checked") !== "true";
      toggle.setAttribute("aria-checked", String(on));
      toggle.setAttribute("aria-label", `${t("autoDownloadState")}, ${on ? t("on") : t("off")}`);
      toggle.classList.toggle("off", !on);
      await core.setAutoDownload(on);
    };
    toggle.addEventListener("click", (e) => void flip(e));
  }
  const addBtn = root.querySelector<HTMLElement>("[data-add-point]");
  const form = root.querySelector<HTMLFormElement>("#add-point-form");
  if (addBtn && form) {
    addBtn.addEventListener("click", () => {
      form.hidden = false;
      form.querySelector<HTMLInputElement>("input")?.focus();
    });
    form.querySelector<HTMLElement>("[data-cancel-add]")?.addEventListener("click", () => {
      form.hidden = true;
      addBtn.focus();
    });
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const input = form.querySelector<HTMLInputElement>("input");
      const name = input?.value.trim() ?? "";
      if (!name) return;
      // A saved point keeps the device location (on this device only) so it can be a destination.
      const here = await readFixIfGranted(1500);
      await core.addCustomPoint({ name, ...(here ? { location: [here.lon, here.lat] as [number, number] } : {}) });
      await render();
    });
  }
}

function titleFor(name: string): string {
  const t: Record<string, string> = {
    home: "EvacUp",
    go: "GO · EvacUp",
    "go-now": "GO NOW · EvacUp",
    nav: "Route to high ground · EvacUp",
    stay: "STAY · EvacUp",
    alert: "Alert detail · EvacUp",
    practice: "Practice · EvacUp",
    points: "My evacuation points · EvacUp",
    maps: "Offline maps · EvacUp",
    "no-data": "Not enough data · EvacUp",
    about: "About · EvacUp",
    licences: "Open-source licences · EvacUp",
    layers: "Layers · EvacUp",
    credits: "About · EvacUp",
    flood: "Flash-flood warning · EvacUp",
    distant: "Distant tsunami warning · EvacUp",
  };
  return t[name] ?? "EvacUp";
}


const OFFLINE_MAPS_CACHE = "evacup-offline-maps";

async function saveOfflineMaps(core: EvacCoreAdapter): Promise<void> {
  const urls = await core.listOfflineMapUrls();
  if (typeof caches !== "undefined" && urls.length) {
    const cache = await caches.open(OFFLINE_MAPS_CACHE);
    await Promise.all(
      urls.map(async (url) => {
        const hit = await cache.match(url);
        if (hit) return;
        const res = await fetch(url);
        if (!res.ok) throw new Error("offline map file failed");
        await cache.put(url, res);
      }),
    );
  }
  await core.markOfflineMapsSaved();
}

/** Old collapse / "Map only" state. Dropped by the map-first layout (Sean 12:42 PT); clear any saved copy. */
const LEGACY_NAV_CHROME_KEY = "evacup.nav.chrome.v1";

function clearLegacyNavChrome(): void {
  try {
    globalThis.localStorage?.removeItem(LEGACY_NAV_CHROME_KEY);
  } catch {
    // Restricted storage: nothing to clear.
  }
}

/** Create the PWA app. `render` is token-cancelled so a stale route or map does not overwrite a newer one. */
export function createApp(root: HTMLElement, core: EvacCoreAdapter, opts?: { desktopMinWidth?: number }): AppHandle {
  const desktopMin = opts?.desktopMinWidth ?? DESKTOP_MIN_WIDTH;
  let unmountMap: (() => void) | null = null;
  let liveNav: LiveNavSession | null = null;
  let setMapVisibility: ((v: LayerVisibility) => void) | null = null;
  let renderSeq = 0;
  let lastDesktop = typeof window !== "undefined" && window.innerWidth >= desktopMin;
  let destroyed = false;
  let tabsCleanup: (() => void) | null = null;
  let disposeDestinationDialog: (() => void) | undefined;
  let packBounds: readonly [number, number, number, number] | undefined;
  /** Active route view held for the current navigation trip (including GPS-start reroutes). */
  let activeRoute: RouteView | null = null;

  const navigateHash = (hash: string, replace?: boolean) => {
    if (replace) location.replace(hash);
    else location.hash = hash;
  };

  function clearMap() {
    if (unmountMap) {
      unmountMap();
      unmountMap = null;
    }
    liveNav?.destroy();
    liveNav = null;
    setMapVisibility = null;
  }

  function clearDestinationDialog() {
    disposeDestinationDialog?.();
    disposeDestinationDialog = undefined;
  }

  function pickDestination(
    point: EvacPoint,
    context: Parameters<typeof confirmPick>[2],
    commit: Parameters<typeof confirmPick>[3],
  ) {
    if (root.querySelector("[data-risk-scrim], [data-hazard-scrim]")) return;
    disposeDestinationDialog = confirmPick(root, point, context, commit);
  }

  /** The one Map screen: area view, evacuation points, optional focus and the point card. */
  async function mountMapScreen(
    el: HTMLElement,
    points: EvacPoint[],
    fix: DeviceFix | null,
    focus: EvacPoint | undefined,
    layers: MapLayerData,
    ctx: { warning: boolean; alertActive: boolean; nearestId?: string; scenario: ScenarioId; practice: boolean },
    seq: number,
  ): Promise<void> {
    const host = el.closest<HTMLElement>(".tab-map") ?? el.parentElement!;
    const custom = points.filter((p) => p.kind === "custom" && p.location);
    let handle: MapHandle | undefined;
    const closeCard = () => {
      host.querySelectorAll("[data-map-point-card],[data-poi-card]").forEach((c) => c.remove());
      host.dataset.cardOpen = "0";
    };
    const showCard = (p: EvacPoint, moveFocus: boolean) => {
      closeCard();
      host.insertAdjacentHTML("beforeend", pointCardHtml(p, distanceDirectionText(fix, p.location), { canGo: chooseDestinationEnabled(), warning: ctx.warning }));
      host.dataset.cardOpen = "1";
      const card = host.querySelector<HTMLElement>("[data-map-point-card]");
      card?.querySelector("[data-point-card-close]")?.addEventListener("click", closeCard);
      if (moveFocus) card?.querySelector<HTMLElement>("[data-point-name]")?.focus({ preventScroll: true });
    };
    // Go here = the GO NOW tab with this destination. No Warning: the start screen (never one-tap nav).
    // Warning: straight to the nav start card. A hazard-zone point in a Warning needs a confirm first.
    host.addEventListener("click", (e) => {
      const btn = (e.target as HTMLElement | null)?.closest<HTMLElement>("[data-point-go]");
      if (!btn || !chooseDestinationEnabled()) return;
      const p = points.find((x) => x.id === btn.dataset.pointGoId);
      if (!p) return;
      pickDestination(p, { alertActive: ctx.alertActive, nearestId: ctx.nearestId, currentId: getChosenId() ?? ctx.nearestId }, (usedHistory) => {
        setChosenId(p.id);
        navigateHash(
          ctx.warning
            ? `#/nav${scenarioQuery(ctx.scenario, ctx.practice, { start: "1" })}`
            : `#/start${scenarioQuery(ctx.scenario, ctx.practice)}`,
          usedHistory,
        );
      });
    });
    handle = await mountMap(el, undefined, {
      layers,
      ...(focus?.location ? { focus: { location: focus.location, name: focus.name } } : {}),
      visibility: loadLayerVisibility(),
      customPoints: {
        type: "FeatureCollection",
        features: custom.map((p) => ({
          type: "Feature" as const,
          properties: { id: p.id, name: p.name },
          geometry: { type: "Point" as const, coordinates: [p.location![0], p.location![1]] },
        })),
      },
      onPointTap: (id) => {
        const p = points.find((x) => x.id === id);
        if (!p) return;
        showCard(p, true);
        if (p.location) handle?.focusPoint?.(p.location, p.name);
      },
    });
    if (seq !== renderSeq || destroyed) {
      handle.destroy();
      return;
    }
    registerDangerZoneMap(handle);
    unmountMap = () => {
      unregisterDangerZoneMap(handle!);
      handle!.destroy();
    };
    host.querySelector<HTMLElement>("[data-map-compass]")?.addEventListener("click", () => handle?.setBearing?.(0));
    if (focus?.location) {
      // The camera focus is applied by mountMap on load (opts.focus).
      host.querySelector("[data-point-card-close]")?.addEventListener("click", closeCard);
      host.querySelector<HTMLElement>("[data-point-name]")?.focus({ preventScroll: true });
    }
  }

  /**
   * The route for this trip: the chosen destination when there is one (this trip only), else the
   * nearest official assembly area. Never clears a chosen destination while a live route exists.
   */
  async function resolveRoute(scenario: ScenarioId): Promise<RouteView> {
    const chosen = getChosenId();
    if (chosen) {
      const alt = await core.getRouteTo(chosen);
      if (!alt.noRoute) return alt;
      if (!activeRoute) clearChosen();
    }
    return core.getRoute(scenario);
  }

  async function render(): Promise<void> {
    if (destroyed) return;
    clearDestinationDialog();
    const seq = ++renderSeq;
    const route = parseRoute(location.hash, location.search);
    const frame: FrameOpts = { frame: route.frame, mockPill: route.frame };
    document.body.classList.toggle("framed", route.frame);
    try {

    let html = "";
    let alert: AlertState = { kind: "none-fresh", fresh: true, alertId: null, eventName: "", issuerLine: "" };
    let chrome: ChromeSpec = { kind: "none" };
    let routeView: RouteView | undefined;
    let layerData: MapLayerData | undefined;
    let weather: WeatherView | undefined;
    let mapPoints: EvacPoint[] = [];
    let mapFix: DeviceFix | null = null;
    let mapFocus: EvacPoint | undefined;
    let finding: EvacPoint | undefined;
    let chooser: { points: EvacPoint[]; from: "start" | "nav" | "details"; alertActive: boolean; nearestId: string | undefined; activeId: string | undefined; scenario: ScenarioId; practice: boolean } | undefined;
    const practice = route.practice;
    // Demo location is Practice only: leaving Practice turns it off.
    reconcileDemoLocation(practice, false);
    switch (route.name) {
      case "home":
      case "go":
      case "go-now":
      case "stay":
      case "no-data": {
        // Tabs layout: these hashes all show the Home tab for their preview alert scenario.
        const scenario: ScenarioId = route.name === "home" ? route.scenario : (route.name as ScenarioId);
        alert = await loadAlertState(core, scenario, practice);
        const homeDecision = await core.getDecision("safe", { practice });
        const warningDecision = alert.kind === "warning" ? await core.getDecision("go-now", { practice }) : undefined;
        const stored = loadArrival();
        const arrival = arrivalApplies(stored, alert) ? stored : null;
        // Warning ended (cancelled or downgraded to no alert): clear the stored arrival.
        if (stored && !arrival && alert.kind === "none-fresh") clearArrival();
        html = homeTabScreen(frame, { alert, arrival, scenario, practice, homeRows: homeDecision.rows, warningDecision });
        chrome = { kind: "tab", tab: "home", scenario };
        break;
      }
      case "map": {
        alert = await loadAlertState(core, route.scenario, practice);
        layerData = await core.getMapLayers();
        mapPoints = await core.listPoints();
        mapFix = await readFixIfGranted(1500);
        const focused = route.focus ? mapPoints.find((p) => p.id === route.focus) : undefined;
        mapFocus = focused;
        html = mapTabScreen(frame, {
          scenario: route.scenario,
          practice,
          alert,
          returnTo: route.from === "points" || route.from === "home" ? route.from : undefined,
          cardHtml: focused ? pointCardHtml(focused, distanceDirectionText(mapFix, focused.location), { canGo: chooseDestinationEnabled(), warning: alert.kind === "warning" }) : "",
        });
        chrome = { kind: "tab", tab: "map", scenario: route.scenario };
        break;
      }
      case "more": {
        alert = await loadAlertState(core, route.scenario, practice);
        html = moreTabScreen(frame, {
          alert,
          scenario: route.scenario,
          practice,
          showSwitch: allowHideTestNotice(),
          switchOn: loadShowTestNotice(),
        });
        chrome = { kind: "tab", tab: "more", scenario: route.scenario };
        break;
      }
      case "start": {
        alert = await loadAlertState(core, route.scenario, practice);
        if (alert.kind === "warning") {
          // During a Warning the GO NOW bar starts directions directly; no start screen.
          location.replace(`#/home${scenarioQuery(route.scenario, practice)}`);
          return;
        }
        const canChange = chooseDestinationEnabled();
        let destination: Parameters<typeof goNowStartScreen>[1]["destination"];
        if (!isOfficialAlert(alert.kind)) {
          const startFix = await readFixIfGranted(1500);
          const allPoints = await core.listPoints();
          const chosenPoint = canChange ? allPoints.find((p) => p.id === getChosenId() && p.location) : undefined;
          if (canChange && getChosenId() && !chosenPoint) clearChosen();
          const nearest = chosenPoint ?? (await core.getNearestPoint());
          if (nearest) {
            destination = {
              point: nearest,
              chosen: Boolean(chosenPoint),
              distanceText: distanceDirectionText(startFix, nearest.location),
              canChange,
            };
          }
        }
        html = goNowStartScreen(frame, {
          alert,
          scenario: route.scenario,
          practice,
          backHref: previousTabHref(route.scenario, practice),
          destination,
        });
        chrome = { kind: "takeover", startScreen: true };
        break;
      }
      case "details": {
        alert = await loadAlertState(core, route.scenario, practice);
        if (!isNavActive()) activeRoute = null;
        routeView = activeRoute ?? (await resolveRoute(route.scenario));
        weather = await core.getWeather();
        const detailsChosen = getChosenId() === routeView.destinationId;
        html = detailsScreen(routeView, frame, {
          canChange: chooseDestinationEnabled(),
          destinationTag: routeView.destinationCustom ? tabsCopy.tagCustom : undefined,
          destinationHazardLine: detailsChosen && routeView.destinationInHazardZone ? tabsCopy.toastHazard : undefined,
          scenario: route.scenario,
          practice,
          layers: loadLayerVisibility(),
          weather,
          alert,
          confirmStop: route.confirmStop,
        });
        chrome = { kind: "takeover" };
        break;
      }
      case "flood": {
        const demo = route.floodDemo;
        const hasGps = Boolean(route.gps) || demo !== undefined;
        html = decisionScreen(
          await core.getDecision("flash-flood", {
            practice,
            lowLyingAnswer: toLowLyingAnswer(route.lowLying),
            dismissFloodAsk: route.dismissFloodAsk,
            ...(hasGps
              ? {
                  location: demo ? GPS_FLOOD_FIXTURE_LOCATION : await core.getDefaultLocation(),
                  floodPack: demo === "not-low-lying" ? GPS_NOT_LOW_LYING_PACK : demo === "low-lying" ? GPS_FLOOD_ZONE_PACK : undefined,
                }
              : {}),
          }),
          frame,
        );
        break;
      }
      case "distant":
        html = decisionScreen(await core.getDecision("distant", { practice }), frame);
        break;
      case "nav": {
        const startingNew = location.hash.includes("start=1");
        if (startingNew) {
          activeRoute = null;
          startNavSession();
          // A new navigation start is a new route attempt: show the full fallback again.
          setNoRouteCollapsed(false);
          setDemoLocation(false);
          // Consume the flag so a re-render (Got it, layer toggle) does not reopen the start card.
          const cleaned = location.hash.replace(/([?&])start=1(&|$)/, (_m, a: string, b: string) => (b ? a : "")).replace(/[?&]$/, "");
          history.replaceState(history.state, "", cleaned || "#/nav");
        } else {
          if (!isNavActive()) activeRoute = null;
          ensureNavSession();
        }
        if (activeRoute) {
          routeView = activeRoute;
        } else {
          routeView = await resolveRoute(route.scenario);
          activeRoute = routeView;
          setNavProgressProvider(new CoreNavProgress(getLastWalkRoute()));
        }
        layerData = await core.getMapLayers();
        weather = await core.getWeather();
        const desktop = route.desktop || window.innerWidth >= desktopMin;
        const pack = await core.getMapPack();
        alert = await loadAlertState(core, route.scenario, practice);
        // Review/screenshot helper: simulate the no-route fallback inside the pack.
        if (/[?&]sim=noroute/.test(location.hash)) routeView = noRouteView(routeView);
        // Mid-trip change (from the chooser): show "Finding a way to …" while the new route is computed.
        const pendingId = chooseDestinationEnabled() ? getPendingChange() : null;
        const pendingPoint = pendingId ? (await core.listPoints()).find((p) => p.id === pendingId) : undefined;
        if (pendingId && !pendingPoint) setPendingChange(null);
        finding = pendingPoint;
        const stored = takeDestToast();
        const navToast: NavToast | undefined = pendingPoint
          ? { kind: "finding", text: fillTemplate(tabsCopy.finding, { "point name": pendingPoint.name }) }
          : stored
            ? { kind: stored.kind, text: stored.text, hazard: stored.hazard }
            : undefined;
        const chosenNow = getChosenId() === routeView.destinationId;
        const navOpts = {
          view: getNavView(),
          toast: navToast,
          canChange: chooseDestinationEnabled(),
          destinationTag: routeView.destinationCustom ? tabsCopy.tagCustom : undefined,
          destinationHazardLine: chosenNow && routeView.destinationInHazardZone ? tabsCopy.toastHazard : undefined,
          practice,
          scenario: route.scenario,
          desktop: route.desktop,
          layers: loadLayerVisibility(),
          weather,
          mapAttribution: pack.mapAttribution,
          startCard: isStartCardOpen(),
          detailsHref: `#/details${scenarioQuery(route.scenario, practice)}`,
          alertActive: isOfficialAlert(alert.kind),
          demoLocation: reconcileDemoLocation(practice, isOfficialAlert(alert.kind)),
        };
        html = desktop ? navDesktopScreen(routeView, frame, navOpts) : navPhoneScreen(routeView, frame, navOpts);
        chrome = { kind: "takeover", navStartCard: !desktop && isStartCardOpen() };
        break;
      }
      case "alert":
        alert = await loadAlertState(core, route.scenario, practice);
        html = withTabChrome(
          alertDetailScreen(await core.getAlertDetail(route.scenario, { practice }), frame, previousTabHref(route.scenario, practice)),
          chromeBarsHtml(null, alert, route.scenario, practice),
        );
        break;
      case "practice": {
        alert = await loadAlertState(core, route.scenario, false);
        const back = previousTabHref(route.scenario, false);
        html = withTabChrome(
          practiceScreen(frame).replace('<div class="tape" aria-hidden="true"></div>', backHeaderHtml(back)),
          chromeBarsHtml("home", alert, route.scenario, false),
        );
        break;
      }
      case "points":
        alert = await loadAlertState(core, route.scenario, practice);
        const listed = await core.listPoints();
        const listFix = await readFixIfGranted(1500);
        const ordered = sortNearestFirst(listed, listFix);
        const distances: Record<string, string> = {};
        for (const p of ordered) {
          const text = distanceDirectionText(listFix, p.location);
          if (text) distances[p.id] = text;
        }
        html = withTabChrome(
          pointsScreen(ordered, frame, { practice, scenario: route.scenario, desktop: route.desktop }, { tab: true, distances }),
          chromeBarsHtml("points", alert, route.scenario, practice),
        );
        break;
      case "maps":
        alert = await loadAlertState(core, route.scenario, practice);
        html = withTabChrome(
          mapsScreen(await core.getMapPack(), frame, { practice, scenario: route.scenario, desktop: route.desktop }, `#/more${scenarioQuery(route.scenario, practice)}`),
          chromeBarsHtml("more", alert, route.scenario, practice),
        );
        break;
      case "about":
      case "credits":
        alert = await loadAlertState(core, route.scenario, practice);
        html = withTabChrome(
          aboutScreen(
            frame,
            aboutBackHref(route),
            await core.getMapPack(),
            `#/licences${scenarioQuery(route.scenario, practice, route.from === "more" ? { from: "more" } : {})}`,
          ),
          chromeBarsHtml(route.from === "more" ? "more" : null, alert, route.scenario, practice),
        );
        break;
      case "licences":
        alert = await loadAlertState(core, route.scenario, practice);
        html = withTabChrome(
          licencesScreen(
            frame,
            route.from === "more" ? `#/more${scenarioQuery(route.scenario, practice)}` : `#/about${scenarioQuery(route.scenario, practice)}`,
            await core.getLicenceTexts(),
          ),
          chromeBarsHtml("more", alert, route.scenario, practice),
        );
        break;
      case "choose": {
        if (!chooseDestinationEnabled()) {
          location.replace(`#/home${scenarioQuery(route.scenario, practice)}`);
          return;
        }
        alert = await loadAlertState(core, route.scenario, practice);
        const from = route.from === "nav" || route.from === "details" ? route.from : "start";
        const all = choosablePoints(await core.listPoints());
        const chooserFix = await readFixIfGranted(1500);
        const nearestPoint = await core.getNearestPoint();
        if (!isNavActive()) activeRoute = null;
        const activeId =
          from === "start"
            ? (getChosenId() ?? nearestPoint?.id)
            : activeRoute
              ? activeRoute.destinationId
              : (await resolveRoute(route.scenario)).destinationId;
        const ordered = sortNearestFirst(all, chooserFix);
        const rows: ChooserRow[] = ordered.map((p) => ({
          point: p,
          distanceText: distanceDirectionText(chooserFix, p.location),
          current: p.id === activeId,
          nearest: p.id === nearestPoint?.id,
        }));
        const back = from === "start" ? "#/start" : from === "details" ? "#/details" : "#/nav";
        html = chooserScreen(frame, { rows, backHref: `${back}${scenarioQuery(route.scenario, practice)}`, scenario: route.scenario, practice });
        chrome = { kind: "takeover", startScreen: from === "start" };
        chooser = { points: all, from, alertActive: isTsunamiAlert(alert), nearestId: nearestPoint?.id, activeId, scenario: route.scenario, practice };
        break;
      }
      case "layers":
        alert = await loadAlertState(core, route.scenario, practice);
        html = withTabChrome(
          phoneShell({
            frame,
            top: backHeaderHtml(`#/more${scenarioQuery(route.scenario, practice)}`),
            body: `<div class="body"><h1 class="h-status page-title-tight">${esc(t("layers"))}</h1><ul class="layer-list layers-page" data-layers-page>${layerRowsHtml(
              loadLayerVisibility(),
            )}</ul><p class="fine">${esc(t("layerSafetyNote"))}</p><div class="spacer"></div></div>`,
          }),
          chromeBarsHtml("more", alert, route.scenario, practice),
        );
        break;
      case "settings":
        html = settingsScreen(frame, route.from === "nav" ? "#/nav" : "#/home");
        break;
      default:
        if (seq !== renderSeq) return;
        location.replace("#/home");
        return;
    }
    if (seq !== renderSeq || destroyed) return;
    clearDestinationDialog();
    clearMap();
    const alertState: AlertState = alert ?? { kind: "none-fresh", fresh: true, alertId: null, eventName: "", issuerLine: "" };
    const showBanner = bannerVisible({
      alertKind: alertState.kind,
      startScreen: chrome.kind === "takeover" && chrome.startScreen,
      navStartCard: chrome.kind === "takeover" && chrome.navStartCard,
    });
    const officialBanner = route.name === "start"
      ? ""
      : officialAlertBannerHtml(alertState, route.scenario, practice, { compact: route.name === "nav" || route.name === "details" });
    root.innerHTML = testBannerFlowHtml(showBanner) + officialBanner + html;
    document.body.classList.toggle("has-test-banner", showBanner);
    fitTabLabels(root);
    tabsCleanup?.();
    const unbindTabs = bindTabsInteractions(root, {
      render,
      routeName: route.name,
      scenario: route.scenario,
      practice,
      alert: alertState,
      routeView,
      getRouteView: () => activeRoute ?? routeView,
      onEndNav: () => {
        activeRoute = null;
      },
      releaseWakeLock: () => liveNav?.releaseWakeLock(),
    });
    const unbindVoice = route.name === "details" ? bindVoiceToggle(root) : null;
    tabsCleanup = () => {
      unbindVoice?.();
      unbindTabs();
    };
    bindInteractions(root, {
      core,
      render,
      onLayersChanged: (v) => setMapVisibility?.(v),
      onDownloadMaps: async () => {
        try {
          await saveOfflineMaps(core);
          await render();
        } catch {
          const clicked = root.querySelector<HTMLElement>("[data-download-maps]");
          const nudge = clicked?.closest<HTMLElement>(".area-map-nudge");
          const row = root.querySelector<HTMLElement>(".acc-maps");
          const host = nudge ?? row?.parentElement ?? root;
          if (!root.querySelector("[data-maps-save-error]")) {
            const p = document.createElement("p");
            p.className = "fineprint maps-save-error";
            p.setAttribute("data-maps-save-error", "1");
            p.setAttribute("role", "status");
            p.textContent = t("mapsSaveFailed");
            if (nudge) nudge.appendChild(p);
            else if (row) row.insertAdjacentElement("afterend", p);
            else host.appendChild(p);
          }
        }
      },
    });

    if (chooser) {
      const c = chooser;
      root.querySelectorAll<HTMLElement>("[data-choose-id]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const p = c.points.find((x) => x.id === btn.dataset.chooseId);
          if (!p) return;
          pickDestination(p, { alertActive: c.alertActive, nearestId: c.nearestId, currentId: c.activeId }, (usedHistory) => {
            if (c.from === "start") {
              setChosenId(p.id);
              navigateHash(`#/start${scenarioQuery(c.scenario, c.practice)}`, usedHistory);
            } else {
              // During the trip: pick reroutes at once, no stop and no restart. Same point = just go back.
              if (p.id !== c.activeId) setPendingChange(p.id);
              navigateHash(`#/nav${scenarioQuery(c.scenario, c.practice)}`, usedHistory);
            }
          });
        });
      });
      root.querySelector<HTMLElement>(`[data-choose-id="${c.activeId ?? ""}"]`)?.focus?.();
    }
    const screenMapEl = root.querySelector<HTMLElement>("[data-map-screen]");
    if (screenMapEl) {
      try {
        const layers = layerData ?? (await core.getMapLayers());
        if (seq !== renderSeq || destroyed) return;
        const nearest = await core.getNearestPoint();
        if (seq !== renderSeq || destroyed) return;
        await mountMapScreen(
          screenMapEl,
          mapPoints,
          mapFix,
          mapFocus,
          layers,
          {
            warning: alert.kind === "warning",
            alertActive: isTsunamiAlert(alert),
            nearestId: nearest?.id,
            scenario: route.scenario,
            practice,
          },
          seq,
        );
      } catch {
        /* map unavailable: the screen still shows the tab bar */
      }
    }
    const mapEl = root.querySelector<HTMLElement>("[data-map]");
    if (mapEl && routeView) {
      const handle = await mountMap(mapEl, routeView, { layers: layerData, visibility: loadLayerVisibility() });
      if (seq !== renderSeq || destroyed) {
        handle.destroy();
        return;
      }
      registerDangerZoneMap(handle);
      unmountMap = () => {
        unregisterDangerZoneMap(handle);
        handle.destroy();
      };
      setMapVisibility = handle.setVisibility;
      clearLegacyNavChrome();
      packBounds = layerData?.bounds;
      if (root.querySelector(".route-view")) {
        liveNav = bindLiveNav(root, handle, routeView.start);
        const view = root.querySelector<HTMLElement>(".route-view");
        const unbindSwitch = bindNavViewSwitch(root, () => handle.resize?.());
        let unbindToast = bindNavToast(root);
        const unbindNotices = bindNavNoticeControls(root, {
          onDemoLocation: () => {
            if (routeView?.start) handle.easeToCenter?.(routeView.start);
          },
        });
        const prevUnmount = unmountMap;
        unmountMap = () => {
          unbindSwitch();
          unbindToast();
          unbindNotices();
          prevUnmount?.();
        };
        if (finding) {
          const target = finding;
          view?.setAttribute("data-finding", "1");
          const main = root.querySelector<HTMLElement>("[data-instr-text]");
          if (main) main.textContent = fillTemplate(tabsCopy.finding, { "point name": target.name });
          const currentName = routeView.destinationName;
          const mySeq = seq;
          setTimeout(async () => {
            if (mySeq !== renderSeq || destroyed) return;
            const fix = await readFixIfGranted(1500);
            if (mySeq !== renderSeq || destroyed) return;
            const next = await core.getRouteTo(target.id, fix ? [fix.lon, fix.lat] : undefined);
            if (mySeq !== renderSeq || destroyed) return;
            setPendingChange(null);
            view?.removeAttribute("data-finding");
            unbindToast();
            if (next.noRoute) {
              // Keep the current route, router, and destination untouched; show failure toast in place.
              updateNavCard(root, routeView!);
              unbindToast = showNavToast(root, {
                kind: "failed",
                text: fillTemplate(tabsCopy.toastFailed, { "point name": target.name, "current point name": currentName }),
              });
            } else {
              routeView = next;
              activeRoute = next;
              setChosenId(target.id);
              handle.setRoute?.(next);
              setNavProgressProvider(new CoreNavProgress(getLastWalkRoute()));
              const isHazard =
                next.destinationInHazardZone === true || (next.destinationInHazardZone === undefined && target.inZone === true);
              updateNavCard(root, next, undefined, { scrollTop: true });
              updateNavDestination(root, next, {
                destinationTag: next.destinationCustom ? tabsCopy.tagCustom : undefined,
                destinationHazardLine: isHazard ? tabsCopy.toastHazard : undefined,
              });
              syncNoRouteControls(root, false, isOfficialAlert(alert.kind));
              unbindToast = showNavToast(root, {
                kind: "changed",
                text: fillTemplate(tabsCopy.toastChanged, { "point name": target.name }),
                ...(isHazard ? { hazard: tabsCopy.toastHazard } : {}),
              });
            }
          }, 0);
        }
        let rerouteBusy = false;
        const onReroute = (event: Event) => {
          if (rerouteBusy || !routeView) return;
          const detail = (event as CustomEvent<{ lat: number; lon: number; accuracyM: number }>).detail;
          if (!detail) return;
          // Outside the loaded pack: do not route and do not show "No route found" (Sean 2:46 PM PT).
          if (isDemoLocation() || isOutsidePackBounds(detail.lat, detail.lon, packBounds)) return;
          rerouteBusy = true;
          try {
            const result = rerouteWalk({ lat: detail.lat, lon: detail.lon, accuracyM: detail.accuracyM });
            if (result === "no-route") {
              // A new route attempt that fails: re-expand the full fallback, once per failure
              // streak so a tap that collapses it is not undone by every GPS fix.
              if (view?.getAttribute("data-route-state") !== "no-route") reexpandNoRoute(root);
              routeView = noRouteView(routeView);
            } else {
              routeView = routeViewFromCore(routeView, result);
              handle.setRoute?.(routeView);
              setNavProgressProvider(new CoreNavProgress(result));
            }
            activeRoute = routeView;
            const wasOff = view?.getAttribute("data-route-state") === "off-route";
            updateNavCard(root, routeView, undefined, { announceNewRoute: wasOff && !routeView.noRoute, scrollTop: true });
            syncNoRouteControls(root, routeView.noRoute === true, isOfficialAlert(alert.kind));
          } finally {
            rerouteBusy = false;
          }
        };
        view?.addEventListener("evacup:reroute", onReroute);
        view?.addEventListener("evacup:nav-fix", (event: Event) => {
          const d = (event as CustomEvent<{ lat: number; lon: number; accuracyM: number }>).detail;
          if (!d || !view) return;
          maybeCloseStartCardByDistance(root, d.lat, d.lon, d.accuracyM, () => void render());
          if (routeView && !routeView.noRoute) {
            const live = navProgress.getProgress({
              steps: routeView.steps?.length ? routeView.steps : [routeView.nextStep],
              routeGeometry: routeView.geometry,
              position: [d.lon, d.lat],
              accuracyM: d.accuracyM,
            });
            if (!live.offRoute) updateNavCard(root, routeView, live);
          }
          updateOutsideNotice(root, isOutsidePackBounds(d.lat, d.lon, packBounds) && !isDemoLocation());
        });
      }
    }
    document.title = titleFor(route.name);
    } catch {
      if (seq !== renderSeq) return;
      clearDestinationDialog();
      clearMap();
      document.body.classList.add("has-test-banner");
      root.innerHTML =
        testBannerFlowHtml(true) +
        `<div class="phone route-view" data-route-state="maps-check-failed"><section class="instr-card msg"><div class="instr-txt"><div class="instr-main">${t("mapsCheckFailed")}</div></div></section><div class="map-wrap route-map"></div><div class="route-bar"><div class="bar-row"><a class="btn safe route-safe-action" href="#/home">${t("imSafe")}</a></div></div></div>`;
      document.title = "Maps unavailable · EvacUp";
    }
  }

  const onHash = () => void render();
  const onResize = () => {
    const d = window.innerWidth >= desktopMin;
    if (d !== lastDesktop) {
      lastDesktop = d;
      void render();
    }
  };
  const syncTextScale = () => {
    const px = parseFloat(getComputedStyle(document.documentElement).fontSize || "16");
    document.documentElement.dataset.textScale = px >= 24 ? "large" : "normal";
    fitTabLabels(root);
  };
  syncTextScale();
  window.addEventListener("resize", syncTextScale);
  window.addEventListener("hashchange", onHash);
  window.addEventListener("resize", onResize);

  return {
    render,
    destroy() {
      destroyed = true;
      renderSeq += 1;
      activeRoute = null;
      window.removeEventListener("hashchange", onHash);
      window.removeEventListener("resize", syncTextScale);
      window.removeEventListener("resize", onResize);
      tabsCleanup?.();
      tabsCleanup = null;
      clearDestinationDialog();
      clearMap();
    },
  };
}
