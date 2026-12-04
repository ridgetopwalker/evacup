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
import { alertDetailScreen, mapsScreen, pointsScreen, practiceScreen } from "./screens/other";
import type { FrameOpts } from "./screens/shell";
import { mountAreaMap, mountMap, mountPointMiniMap } from "./ui/map";
import { bindDangerZoneToggles, registerDangerZoneMap, syncDangerZoneToggles, unregisterDangerZoneMap } from "./ui/dangerZoneToggle";
import { bindLiveNav, type LiveNavSession } from "./nav/liveNav";
import { getLastWalkRoute, noRouteView, rerouteWalk, routeViewFromCore } from "./adapter/coreAdapter";
import { CoreNavProgress, setNavProgressProvider } from "./nav/navProgress";
import { bindMoreSheet } from "./nav/moreSheet";
import { aboutScreen } from "./screens/credits";
import { settingsScreen } from "./screens/settings";
import { instructionCardFor, stepRowsHtml } from "./screens/nav";
import { writeUnitsPreference, type UnitsPreference } from "./nav/units";
import { testBuildBannerHtml } from "./ui/testBanner";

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
  if (root.querySelector(".route-view #nav-sheet.more-sheet")) bindMoreSheet(root);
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
    let routeView: RouteView | undefined;
    let layerData: MapLayerData | undefined;
    let weather: WeatherView | undefined;
    const practice = route.practice;
    switch (route.name) {
      case "home":
        html = decisionScreen(await core.getDecision("safe"), frame);
        break;
      case "go":
      case "go-now":
      case "stay":
      case "no-data":
        html = decisionScreen(await core.getDecision(route.name as ScenarioId, { practice }), frame);
        break;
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
        const navOpts = { practice, scenario: route.scenario, desktop: route.desktop, layers: loadLayerVisibility(), weather, mapAttribution: pack.mapAttribution };
        html = desktop ? navDesktopScreen(routeView, frame, navOpts) : navPhoneScreen(routeView, frame, navOpts);
        break;
      }
      case "alert":
        html = alertDetailScreen(await core.getAlertDetail(route.scenario, { practice }), frame);
        break;
      case "practice":
        html = practiceScreen(frame);
        break;
      case "points":
        html = pointsScreen(await core.listPoints(), frame, { practice, scenario: route.scenario, desktop: route.desktop });
        break;
      case "maps":
        html = mapsScreen(await core.getMapPack(), frame, { practice, scenario: route.scenario, desktop: route.desktop });
        break;
      case "about":
      case "credits":
        html = aboutScreen(frame, aboutBackHref(route), await core.getMapPack());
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
    root.innerHTML = testBuildBannerHtml() + html;
    document.body.classList.add("has-test-banner");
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
      if (root.querySelector(".route-view")) {
        liveNav = bindLiveNav(root, handle, routeView.start);
        const view = root.querySelector<HTMLElement>(".route-view");
        let rerouteBusy = false;
        const onReroute = (event: Event) => {
          if (rerouteBusy || !routeView) return;
          const detail = (event as CustomEvent<{ lat: number; lon: number; accuracyM: number }>).detail;
          if (!detail) return;
          rerouteBusy = true;
          try {
            const result = rerouteWalk({ lat: detail.lat, lon: detail.lon, accuracyM: detail.accuracyM });
            if (result === "no-route") {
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
            const steps = root.querySelector<HTMLElement>("ol.steps");
            if (steps) steps.innerHTML = routeView.noRoute ? "" : stepRowsHtml(routeView);
          } finally {
            rerouteBusy = false;
          }
        };
        view?.addEventListener("evacup:reroute", onReroute);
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
        testBuildBannerHtml() +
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
  window.addEventListener("hashchange", onHash);
  window.addEventListener("resize", onResize);

  return {
    render,
    destroy() {
      destroyed = true;
      renderSeq += 1;
      window.removeEventListener("hashchange", onHash);
      window.removeEventListener("resize", onResize);
      clearMap();
    },
  };
}
