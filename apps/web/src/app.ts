import { t } from "./i18n/en";
import type { EvacCoreAdapter, MapLayerData, RouteView, ScenarioId, WeatherView } from "./adapter/types";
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
import type { FrameOpts } from "./screens/shell";
import { mountAreaMap, mountMap, mountPointMiniMap } from "./ui/map";
import { bindDangerZoneToggles, registerDangerZoneMap, syncDangerZoneToggles, unregisterDangerZoneMap } from "./ui/dangerZoneToggle";
import { bindLiveNav, type LiveNavSession } from "./nav/liveNav";
import { getLastWalkRoute, noRouteView, rerouteWalk, routeViewFromCore } from "./adapter/coreAdapter";
import { CoreNavProgress, setNavProgressProvider } from "./nav/navProgress";
import { aboutScreen } from "./screens/credits";
import { settingsScreen } from "./screens/settings";
import { instructionCardFor, stepRowsHtml } from "./screens/nav";
import { writeUnitsPreference, type UnitsPreference } from "./nav/units";
import { homeTabScreen, withTabChrome } from "./tabs/homeTabs";
import { mapTabScreen } from "./tabs/mapTab";
import { moreTabScreen } from "./tabs/moreTab";
import { goNowStartScreen } from "./tabs/startScreen";
import { detailsScreen } from "./tabs/detailsScreen";
import type { AlertState } from "./tabs/alertState";
import { allowHideTestNotice, bannerVisible, loadShowTestNotice } from "./tabs/testNotice";
import { arrivalApplies, clearArrival, loadArrival } from "./tabs/arrival";
import { ensureNavSession, isStartCardOpen, startNavSession } from "./tabs/navSession";
import { goNowBarHtml, officialAlertBannerHtml, scenarioQuery, tabBarHtml, testBannerFlowHtml } from "./tabs/shellChrome";
import { backHeaderHtml, bindTabsInteractions, loadAlertState, maybeCloseStartCardByDistance, previousTabHref, type ChromeSpec } from "./tabs/appTabs";
import { bindNavNoticeControls, isOutsidePackBounds, isDemoLocation, reconcileDemoLocation, reexpandNoRoute, setDemoLocation, setNoRouteCollapsed, syncNoRouteControls, updateOutsideNotice } from "./nav/navNotices";
import { isOfficialAlert } from "./tabs/alertState";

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
      await core.addCustomPoint({ name });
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

async function mountExpandedPointMap(acc: HTMLElement, core: EvacCoreAdapter, miniMapDisposers: Array<() => void>): Promise<void> {
  const area = acc.querySelector<HTMLElement>("[data-area-map]");
  if (area && area.dataset.mapReady !== "1" && area.dataset.mapLoading !== "1") {
    area.dataset.mapLoading = "1";
    try {
      const layers = await core.getMapLayers();
      const areaHandle = await mountAreaMap(area, layers);
      registerDangerZoneMap(areaHandle);
      if (!area.isConnected) {
        unregisterDangerZoneMap(areaHandle);
        areaHandle.destroy();
      } else {
        miniMapDisposers.push(() => {
          unregisterDangerZoneMap(areaHandle);
          areaHandle.destroy();
        });
      }
    } finally {
      delete area.dataset.mapLoading;
    }
  }
  const el = acc.querySelector<HTMLElement>("[data-point-map]");
  if (!el || el.dataset.mapReady === "1" || el.dataset.mapLoading === "1") return;
  const lng = Number(el.dataset.lng);
  const lat = Number(el.dataset.lat);
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) return;
  el.dataset.mapLoading = "1";
  try {
    const layers = await core.getMapLayers();
    const pointHandle = await mountPointMiniMap(el, [lng, lat], layers);
    registerDangerZoneMap(pointHandle);
    if (!el.isConnected) {
      unregisterDangerZoneMap(pointHandle);
      pointHandle.destroy();
    } else {
      miniMapDisposers.push(() => {
        unregisterDangerZoneMap(pointHandle);
        pointHandle.destroy();
      });
    }
  } finally {
    delete el.dataset.mapLoading;
  }
}

/** Create the PWA app. `render` is token-cancelled so a stale route or map does not overwrite a newer one. */
export function createApp(root: HTMLElement, core: EvacCoreAdapter, opts?: { desktopMinWidth?: number }): AppHandle {
  const desktopMin = opts?.desktopMinWidth ?? DESKTOP_MIN_WIDTH;
  let unmountMap: (() => void) | null = null;
  let liveNav: LiveNavSession | null = null;
  const miniMapDisposers: Array<() => void> = [];
  let setMapVisibility: ((v: LayerVisibility) => void) | null = null;
  let renderSeq = 0;
  let lastDesktop = typeof window !== "undefined" && window.innerWidth >= desktopMin;
  let destroyed = false;
  let tabsCleanup: (() => void) | null = null;
  let packBounds: readonly [number, number, number, number] | undefined;

  function clearMap() {
    if (unmountMap) {
      unmountMap();
      unmountMap = null;
    }
    liveNav?.destroy();
    liveNav = null;
    while (miniMapDisposers.length) {
      miniMapDisposers.pop()?.();
    }
    setMapVisibility = null;
  }

  async function render(): Promise<void> {
    if (destroyed) return;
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
        html = mapTabScreen(frame, { scenario: route.scenario, practice, alert });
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
        html = goNowStartScreen(frame, {
          alert,
          scenario: route.scenario,
          practice,
          backHref: previousTabHref(route.scenario, practice),
        });
        chrome = { kind: "takeover", startScreen: true };
        break;
      }
      case "details": {
        alert = await loadAlertState(core, route.scenario, practice);
        routeView = await core.getRoute(route.scenario);
        weather = await core.getWeather();
        html = detailsScreen(routeView, frame, {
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
        routeView = await core.getRoute(route.scenario);
        setNavProgressProvider(new CoreNavProgress(getLastWalkRoute()));
        layerData = await core.getMapLayers();
        weather = await core.getWeather();
        const desktop = route.desktop || window.innerWidth >= desktopMin;
        const pack = await core.getMapPack();
        alert = await loadAlertState(core, route.scenario, practice);
        // Review/screenshot helper: simulate the no-route fallback inside the pack.
        if (/[?&]sim=noroute/.test(location.hash)) routeView = noRouteView(routeView);
        if (location.hash.includes("start=1")) {
          startNavSession();
          // A new navigation start is a new route attempt: show the full fallback again.
          setNoRouteCollapsed(false);
          setDemoLocation(false);
          // Consume the flag so a re-render (Got it, layer toggle) does not reopen the start card.
          const cleaned = location.hash.replace(/([?&])start=1(&|$)/, (_m, a: string, b: string) => (b ? a : "")).replace(/[?&]$/, "");
          history.replaceState(history.state, "", cleaned || "#/nav");
        } else ensureNavSession();
        const navOpts = {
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
          goNowBarHtml(alert, route.scenario, practice) + tabBarHtml(null, route.scenario, practice),
        );
        break;
      case "practice": {
        alert = await loadAlertState(core, route.scenario, false);
        const back = previousTabHref(route.scenario, false);
        html = withTabChrome(
          practiceScreen(frame).replace('<div class="tape" aria-hidden="true"></div>', backHeaderHtml(back)),
          goNowBarHtml(alert, route.scenario, false) + tabBarHtml("home", route.scenario, false),
        );
        break;
      }
      case "points":
        alert = await loadAlertState(core, route.scenario, practice);
        html = withTabChrome(
          pointsScreen(await core.listPoints(), frame, { practice, scenario: route.scenario, desktop: route.desktop }, { tab: true }),
          goNowBarHtml(alert, route.scenario, practice) + tabBarHtml("points", route.scenario, practice),
        );
        break;
      case "maps":
        alert = await loadAlertState(core, route.scenario, practice);
        html = withTabChrome(
          mapsScreen(await core.getMapPack(), frame, { practice, scenario: route.scenario, desktop: route.desktop }, `#/more${scenarioQuery(route.scenario, practice)}`),
          goNowBarHtml(alert, route.scenario, practice) + tabBarHtml("more", route.scenario, practice),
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
          goNowBarHtml(alert, route.scenario, practice) + tabBarHtml(route.from === "more" ? "more" : null, route.scenario, practice),
        );
        break;
      case "licences":
        alert = await loadAlertState(core, route.scenario, practice);
        html = withTabChrome(
          licencesScreen(frame, `#/about${scenarioQuery(route.scenario, practice, route.from === "more" ? { from: "more" } : {})}`, await core.getLicenceTexts()),
          goNowBarHtml(alert, route.scenario, practice) + tabBarHtml("more", route.scenario, practice),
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
    if (seq !== renderSeq) return;
    clearMap();
    const alertState: AlertState = alert ?? { kind: "none-fresh", fresh: true, alertId: null, eventName: "", issuerLine: "" };
    const showBanner = bannerVisible({
      alertKind: alertState.kind,
      startScreen: chrome.kind === "takeover" && chrome.startScreen,
      navStartCard: chrome.kind === "takeover" && chrome.navStartCard,
    });
    const officialBanner = officialAlertBannerHtml(alertState, route.scenario, practice, { compact: route.name === "nav" || route.name === "details" });
    root.innerHTML = testBannerFlowHtml(showBanner) + officialBanner + html;
    document.body.classList.toggle("has-test-banner", showBanner);
    tabsCleanup?.();
    tabsCleanup = bindTabsInteractions(root, { render, routeName: route.name, scenario: route.scenario, practice, alert: alertState, routeView, releaseWakeLock: () => liveNav?.releaseWakeLock() });
    bindInteractions(root, {
      core,
      render,
      onLayersChanged: (v) => setMapVisibility?.(v),
      onAccordionOpen: (acc) => mountExpandedPointMap(acc, core, miniMapDisposers),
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

    const tabMap = root.querySelector<HTMLElement>(".tab-map [data-area-map]");
    if (tabMap) {
      try {
        const tabHandle = await mountAreaMap(tabMap, layerData ?? (await core.getMapLayers()));
        registerDangerZoneMap(tabHandle);
        miniMapDisposers.push(() => {
          unregisterDangerZoneMap(tabHandle);
          tabHandle.destroy();
        });
      } catch {
        /* map unavailable: the tab still shows GO NOW and the tab bar */
      }
    }
    const mapEl = root.querySelector<HTMLElement>("[data-map]");
    if (mapEl && routeView) {
      const handle = await mountMap(mapEl, routeView, { layers: layerData, visibility: loadLayerVisibility() });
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
              handle.setRouteGeometry?.(routeView.geometry);
              setNavProgressProvider(new CoreNavProgress(result));
            }
            const card = instructionCardFor(routeView);
            const main = root.querySelector<HTMLElement>("[data-instr-text]");
            if (main) {
              main.replaceChildren();
              if (card.street) {
                const lead = document.createElement("span");
                lead.className = "instr-lead";
                lead.textContent = card.lead ?? "";
                const street = document.createElement("span");
                street.className = "instr-street";
                street.dataset.instrStreet = "";
                street.textContent = card.street;
                main.append(lead, street);
              } else {
                main.textContent = card.text;
              }
            }
            const dist = root.querySelector<HTMLElement>("[data-instr-distance]");
            if (dist) dist.textContent = card.distance;
            view?.setAttribute("data-route-state", card.state);
            syncNoRouteControls(root, card.state === "no-route", isOfficialAlert(alert.kind));
            const steps = root.querySelector<HTMLElement>("ol.steps");
            if (steps) steps.innerHTML = routeView.noRoute ? "" : stepRowsHtml(routeView);
          } finally {
            rerouteBusy = false;
          }
        };
        view?.addEventListener("evacup:reroute", onReroute);
        view?.addEventListener("evacup:nav-fix", (event: Event) => {
          const d = (event as CustomEvent<{ lat: number; lon: number; accuracyM: number }>).detail;
          if (!d || !view) return;
          maybeCloseStartCardByDistance(root, d.lat, d.lon, d.accuracyM, () => void render());
          updateOutsideNotice(root, isOutsidePackBounds(d.lat, d.lon, packBounds) && !isDemoLocation());
        });
        bindNavNoticeControls(root, {
          onDemoLocation: () => {
            if (routeView?.start) handle.easeToCenter?.(routeView.start);
          },
        });
      }
      if (seq !== renderSeq) {
        clearMap();
        return;
      }
    }
    document.title = titleFor(route.name);
    } catch {
      if (seq !== renderSeq) return;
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
      window.removeEventListener("hashchange", onHash);
      window.removeEventListener("resize", syncTextScale);
      window.removeEventListener("resize", onResize);
      clearMap();
    },
  };
}
