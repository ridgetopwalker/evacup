import { en, t } from "./i18n/en";
import { AreaNotDownloadedError } from "./adapter/browserPack";
import { createNoAreaAdapter } from "./adapter/noAreaAdapter";
import type { EvacCoreAdapter, EvacPoint, LngLat, MapLayerData, RouteView, ScenarioId, WeatherView } from "./adapter/types";
import { GPS_FLOOD_FIXTURE_LOCATION, GPS_FLOOD_ZONE_PACK, GPS_NOT_LOW_LYING_PACK } from "./adapter/floodFixtures";
import { toLowLyingAnswer } from "./adapter/floodDistant";
import { loadLayerVisibility, toggleLayer } from "./map/layerPrefs";
import type { LayerVisibility, MapLayerId } from "./map/layers";
import { syncLayerToggles } from "./ui/mapOverlays";
import { browserStore, type KeyValueStore } from "./adapter/storage";
import { aboutBackHref, parseRoute, type ParsedRoute } from "./router";
import { decisionScreen } from "./screens/decision";
import { navDesktopScreen, navPhoneScreen } from "./screens/nav";
import { licencesScreen } from "./screens/licences";
import { alertDetailScreen, mapsScreen, pointsScreen } from "./screens/other";
import { phoneShell, type FrameOpts } from "./screens/shell";
import { esc } from "./ui/html";
import { mountMap, type MapHandle } from "./ui/map";
import { pointCardHtml } from "./map/pointCard";
import { attachCustomPoints, customPointCopy, customPointsGeoJson } from "./map/customPointUi";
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
import { distanceDirectionText, sortNearestFirst } from "./tabs/pointsFix";
import { coordinates, createLocationSource, type DeviceFix, type LocationStatus } from "./location/locationSource";
import { areaCopy } from "./area/areaCopy";
import { createMultiAreaState, resolveAreaSemantics, type AreaSemanticsPresentation } from "./area/areaRegistry";
import { createAreaState, sameArea, type AreaOption, type AreaPack, type AreaState, type SelectedArea } from "./area/areaState";
import { areaPickerScreen, areaResults, areaSuggestionHtml, closeLocationInstructions, homeAreaHtml, mapAreaHtml, mapLocateHtml, navAreaSuggestion, showLocationInstructions } from "./area/areaUi";
import { createDownloadSession, downloadedAreasScreen, mountDownloadManager, type CatalogDownloadItem, type DownloadManagerHandle, type DownloadSession } from "./area/downloadsUi";
import { dismissFarFromBanner, evaluateFarFromBanner, farFromBannerHtml, type DownloadedAreaLocationInfo } from "./area/farFromBanner";
import type { CatalogArea } from "./adapter/packAssets";
import type { AreaCreditsEntry } from "./adapter/packCredits";
import type { AreaDownloads } from "./offline/areaDownloads";
import { createPracticeDrill, type DrillPlace, type PracticeDrill } from "./practice/practiceDrill";
import { testToolsEnabled } from "./testing/testBuild";
import { bindDangerZoneToggles, registerDangerZoneMap, syncDangerZoneToggles, unregisterDangerZoneMap } from "./ui/dangerZoneToggle";
import { bindLiveNav, createSpokenDirections, type LiveNavCompassState, type LiveNavSession, type NavFixDetail } from "./nav/liveNav";
import { RerouteController } from "./nav/rerouteController";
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
import { endNavSession, ensureNavSession, isNavActive, isStartCardOpen, startNavSession } from "./tabs/navSession";
import { chromeBarsHtml, fitTabLabels, officialAlertBannerHtml, scenarioQuery, testBannerFlowHtml } from "./tabs/shellChrome";
import { backHeaderHtml, bindTabsInteractions, loadAlertState, maybeCloseStartCardByDistance, previousTabHref, type ChromeSpec } from "./tabs/appTabs";
import { bindNavNoticeControls, isOutsidePackBounds, reexpandNoRoute, setNoRouteCollapsed, syncNoRouteControls, updateOutsideNotice } from "./nav/navNotices";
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
  getPointLocation?: () => Promise<LngLat | undefined>;
}

function setOpen(el: Element, open: boolean) {
  el.classList.toggle("open", open);
  const btn = el.querySelector<HTMLElement>("[aria-expanded]");
  if (btn) btn.setAttribute("aria-expanded", String(open));
}

/** Rename / Remove panel opened by the small Edit button on a custom point in the Points list. */
function pointEditPanelHtml(): string {
  return `<div class="cp-manage point-edit-panel" data-point-edit-panel><div class="cp-manage-actions"><button type="button" class="btn ghost cp-btn" data-cp-rename>${esc(
    customPointCopy.rename,
  )}</button><button type="button" class="btn ghost cp-btn cp-danger-btn" data-cp-remove>${esc(
    customPointCopy.remove,
  )}</button></div><div data-cp-manage-extra></div></div>`;
}

function bindPointEditPanel(group: HTMLElement, id: string, name: string, opts: BindOpts): void {
  const core = opts.core;
  const panel = group.querySelector<HTMLElement>("[data-point-edit-panel]");
  if (!panel) return;
  const extra = panel.querySelector<HTMLElement>( "[data-cp-manage-extra]")!;
  const cancel = () =>
    extra.querySelector("[data-cp-manage-cancel]")?.addEventListener("click", () => (extra.innerHTML = ""));
  panel.querySelector("[data-cp-rename]")?.addEventListener("click", () => {
    extra.innerHTML = `<label class="cp-label" for="point-rename-input">${esc(customPointCopy.nameLabel)}</label><input class="cp-input" id="point-rename-input" data-cp-rename-input maxlength="80" autocomplete="off" value="${esc(
      name,
    )}" /><div class="cp-manage-actions"><button type="button" class="btn primary cp-btn" data-cp-rename-save>${esc(
      customPointCopy.saveName,
    )}</button><button type="button" class="btn ghost cp-btn" data-cp-manage-cancel>${esc(customPointCopy.cancel)}</button></div>`;
    extra.querySelector<HTMLInputElement>("[data-cp-rename-input]")?.focus();
    extra.querySelector("[data-cp-rename-save]")?.addEventListener("click", () => {
      const next = extra.querySelector<HTMLInputElement>("[data-cp-rename-input]")?.value.trim() ?? "";
      if (!next || !core.renameCustomPoint) return;
      void core.renameCustomPoint(id, next).then(() => opts.render());
    });
    cancel();
  });
  panel.querySelector("[data-cp-remove]")?.addEventListener("click", () => {
    extra.innerHTML = `<p class="cp-text">${esc(customPointCopy.removeConfirm)}</p><div class="cp-manage-actions"><button type="button" class="btn cp-btn cp-danger-btn" data-cp-remove-yes>${esc(
      customPointCopy.removeYes,
    )}</button><button type="button" class="btn ghost cp-btn" data-cp-manage-cancel>${esc(customPointCopy.cancel)}</button></div>`;
    extra.querySelector("[data-cp-remove-yes]")?.addEventListener("click", () => {
      if (!core.removeCustomPoint) return;
      void core.removeCustomPoint(id).then(async () => {
        // A removed point must not stay the chosen destination for this trip.
        if (getChosenId() === id) clearChosen();
        await opts.render();
      });
    });
    cancel();
  });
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
  // Small Edit button under each saved custom point in the Points list (Sean, Dec 21, 2026).
  // It opens the same Rename / Remove controls the point's Map card shows after Edit.
  root.querySelectorAll<HTMLButtonElement>("[data-point-edit]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const group = btn.closest<HTMLElement>("[data-point-group]");
      const id = btn.dataset.pointEdit;
      if (!group || !id) return;
      const open = group.querySelector<HTMLElement>("[data-point-edit-panel]");
      if (open) {
        open.remove();
        btn.setAttribute("aria-expanded", "false");
        return;
      }
      const name = group.querySelector(".point-row-name")?.textContent ?? "";
      group.insertAdjacentHTML("beforeend", pointEditPanelHtml());
      btn.setAttribute("aria-expanded", "true");
      bindPointEditPanel(group, id, name, opts);
    });
  });

  const addBtn = root.querySelector<HTMLElement>("[data-add-point]");
  const form = root.querySelector<HTMLFormElement>("#add-point-form");
  if (addBtn && form) {
    let saving = false;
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
      if (!name || saving) return;
      saving = true;
      try {
        const location = await opts.getPointLocation?.();
        await core.addCustomPoint(location ? { name, location } : { name });
        await render();
      } finally {
        saving = false;
      }
    });
  }
}

function titleFor(name: string): string {
  const t: Record<string, string> = {
    home: "EvacUp",
    area: `${areaCopy.C1} · EvacUp`,
    areas: `${en["area.downloads.title"]} · EvacUp`,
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
        // Always re-fetch with cache: "reload" so a saved area picks up a newly
        // deployed pack version (for example the full-peninsula Long Beach pack)
        // instead of keeping the older copy stored under the same URL.
        const res = await fetch(url, { cache: "reload", credentials: "same-origin" });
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

export interface CreateAppOpts {
  desktopMinWidth?: number;
  areaDownloads?: AreaDownloads;
  areaCatalog?: readonly CatalogArea[];
  downloadCatalog?: readonly CatalogDownloadItem[];
  onSelectArea?: (areaId: string) => void | Promise<void>;
  loadAreaAdapter?: (areaId: string) => Promise<EvacCoreAdapter>;
  loadFallbackAdapter?: () => Promise<EvacCoreAdapter>;
  registerActiveAreaGetter?: (getter: () => string | undefined) => void;
  registerActiveRemovedHandler?: (handler: () => void) => void;
  initialDownloadsCatalogOpen?: boolean;
  onAfterAreaRemoved?: (areaId: string, wasActive: boolean) => void | Promise<void>;
  getDownloadedAssemblyPoints?: () => Promise<readonly DownloadedAreaLocationInfo[]> | readonly DownloadedAreaLocationInfo[];
  getDownloadedAreaCredits?: () => Promise<readonly AreaCreditsEntry[]>;
  isOnline?: () => boolean;
  showSaveNearbyStub?: boolean;
}

/** Create the PWA app. `render` is token-cancelled so a stale route or map does not overwrite a newer one. */
export function createApp(root: HTMLElement, initialCore: EvacCoreAdapter, opts?: CreateAppOpts): AppHandle {
  const desktopMin = opts?.desktopMinWidth ?? DESKTOP_MIN_WIDTH;
  if (opts?.areaDownloads) {
    // Fire-and-forget startup cleanup of orphaned staging/uncommitted caches (A3 API rule).
    void opts.areaDownloads.cleanup().catch(() => undefined);
  }
  let core = initialCore;
  let coreIsNoArea = false;
  let pendingCoreSwap:
    | {
        adapter: EvacCoreAdapter;
        areaId: string;
        choice?: AreaOption;
        origin?: SelectedArea["source"];
      }
    | undefined;
  let pendingActiveAreaRemoval: { noticeText?: string } | undefined;
  let pendingAreaNotice: string | undefined;
  let pickerErrorNotice: string | undefined;
  let pendingAutoDownload:
    | {
        areaId: string;
        choice: AreaOption;
        origin: SelectedArea["source"];
        switchToken: number;
        clearMapFocus?: boolean;
      }
    | undefined;
  const pendingSwapNoticeText = (areaDisplay: string) =>
    `Directions are running. ${areaDisplay} will open after directions end.`;
  let unmountMap: (() => void) | null = null;
  let downloadManager: DownloadManagerHandle | null = null;
  let deletedAreaNotice: string | undefined;
  let liveNav: LiveNavSession | null = null;
  /** Compass mode of the current trip, carried across nav re-renders (in memory only). */
  let navCompass: LiveNavCompassState | undefined;
  let setMapVisibility: ((v: LayerVisibility) => void) | null = null;
  let renderSeq = 0;
  let switchSeq = 0;
  let lastDesktop = typeof window !== "undefined" && window.innerWidth >= desktopMin;
  let destroyed = false;
  let tabsCleanup: (() => void) | null = null;
  let disposeDestinationDialog: (() => void) | undefined;
  let packBounds: readonly [number, number, number, number] | undefined;
  /** Active route view held for the current navigation trip (including GPS-start reroutes). */
  let activeRoute: RouteView | null = null;

  const loadAreaPack = (adapter: EvacCoreAdapter): Promise<AreaPack> =>
    adapter.getAreaPack?.() ?? adapter.getMapPack().then((pack) => ({
      packId: pack.name, region: pack.regionName,
    }));
  let packPromise: Promise<AreaPack> = loadAreaPack(core);
  let area: AreaState | undefined;
  opts?.registerActiveAreaGetter?.(() => area?.selected()?.packId);
  opts?.registerActiveRemovedHandler?.(() => handleActiveAreaRemoved());
  const downloadCatalogItems: readonly CatalogDownloadItem[] =
    opts?.downloadCatalog ??
    (opts?.areaCatalog ?? []).map((a) => ({ areaId: a.areaId, name: a.name, dir: a.dir, bytes: a.bytes, lineage: a.lineage }));
  const downloadSession: DownloadSession | null = opts?.areaDownloads
    ? createDownloadSession({
        downloads: opts.areaDownloads,
        catalog: downloadCatalogItems,
        initialCatalogOpen: opts.initialDownloadsCatalogOpen,
        onAfterDownload: async (saved) => {
          if (!opts.loadAreaAdapter) return;
          if (pendingAutoDownload && pendingAutoDownload.areaId === saved.areaId) {
            const target = pendingAutoDownload;
            pendingAutoDownload = undefined;
            if (destroyed || target.switchToken !== switchSeq) return;
            try {
              const nextCore = await opts.loadAreaAdapter(saved.areaId);
              if (destroyed || target.switchToken !== switchSeq) return;
              if (isNavigationBusyFor()) {
                pendingCoreSwap = {
                  adapter: nextCore,
                  areaId: saved.areaId,
                  choice: target.choice,
                  origin: target.origin,
                };
                pendingActiveAreaRemoval = undefined;
                pendingAreaNotice = pendingSwapNoticeText(target.choice.display);
                if (currentRoute?.name === "area") await render();
                return;
              }
              pendingCoreSwap = undefined;
              pendingAreaNotice = undefined;
              pendingActiveAreaRemoval = undefined;
              pickerErrorNotice = undefined;
              swapCoreAdapter(nextCore);
              if (area) area.select(target.choice, target.origin);
              await opts.onSelectArea?.(saved.areaId);
              if (destroyed || target.switchToken !== switchSeq) return;
              if (currentRoute?.name === "area") {
                skipNextQuietRead = true;
                closePicker();
              } else if (target.clearMapFocus) {
                const nextHash = withoutMapFocus(location.hash);
                if (nextHash !== location.hash) navigateHash(nextHash, true);
                else await render();
              } else {
                await render();
              }
            } catch {
              if (destroyed || target.switchToken !== switchSeq) return;
              pickerErrorNotice = t("mapsCheckFailed");
              if (currentRoute?.name === "area") await render();
            }
            return;
          }
          if (saved.areaId === area?.selected()?.packId) {
            try {
              const reloaded = await opts.loadAreaAdapter(saved.areaId);
              if (destroyed || saved.areaId !== area?.selected()?.packId) return;
              if (isNavigationBusyFor()) {
                if (!pendingCoreSwap || pendingCoreSwap.areaId === saved.areaId) {
                  pendingCoreSwap = { adapter: reloaded, areaId: saved.areaId };
                }
                return;
              }
              pendingCoreSwap = undefined;
              swapCoreAdapter(reloaded);
              await render();
            } catch {
              /* keep existing adapter until re-selected */
            }
          }
        },
        onAfterRemove: (removedAreaId, wasActive) => opts.onAfterAreaRemoved?.(removedAreaId, wasActive),
        onActiveDeleted: (noticeText) => {
          handleActiveAreaRemoved(noticeText);
        },
      })
    : null;
  const stopDownloadProgress = downloadSession?.subscribe((progressAreaId) => {
    if (destroyed || !pendingAutoDownload) return;
    const targetId = pendingAutoDownload.areaId;
    const active = downloadSession.inProgress.get(targetId);
    if (active) {
      if (progressAreaId === targetId) {
        const slot = root.querySelector<HTMLElement>(
          `[data-area-download-progress="${targetId}"] [data-area-download-text]`,
        );
        if (slot) {
          slot.textContent = t("area.downloads.progress", {
            areaName: active.areaName,
            percent: active.percent,
          });
          return;
        }
      }
      if (currentRoute?.name === "area" && !root.querySelector(`[data-area-download-progress="${targetId}"]`)) {
        void render();
      }
      return;
    }
    if (downloadSession.errorState?.areaId === targetId) {
      pickerErrorNotice = downloadSession.errorState.message;
      pendingAutoDownload = undefined;
      if (currentRoute?.name === "area") void render();
    } else if (downloadSession.doneAreaName === undefined) {
      pendingAutoDownload = undefined;
      if (currentRoute?.name === "area") void render();
    }
  });

  function isNavigationBusyFor(route?: ParsedRoute): boolean {
    if (!area?.selected()) return false;
    const name = route?.name ?? currentRoute?.name;
    if (name === "nav" || name === "start" || name === "choose" || name === "details") {
      return true;
    }
    return isNavActive() && activeRoute !== null;
  }

  function swapCoreAdapter(nextCore: EvacCoreAdapter, isNoArea = false) {
    core = nextCore;
    coreIsNoArea = isNoArea;
    packPromise = loadAreaPack(nextCore);
    packBounds = undefined;
    activeRoute = null;
    activeRouteHasFix = false;
    locationZone = undefined;
    clearChosen();
    clearMap();
    clearNavigationWatch();
    // A different area means a different map and road network: start any drill over.
    drill?.reset();
    drill = undefined;
  }

  function flushPendingCoreSwap(): boolean {
    if (destroyed) return false;
    if (pendingCoreSwap) {
      const next = pendingCoreSwap;
      pendingCoreSwap = undefined;
      pendingAreaNotice = undefined;
      if (next.choice && next.origin) {
        pendingActiveAreaRemoval = undefined;
        swapCoreAdapter(next.adapter);
        area?.select(next.choice, next.origin);
        void opts?.onSelectArea?.(next.areaId);
        return true;
      }
      if (next.areaId === area?.selected()?.packId && !pendingActiveAreaRemoval) {
        swapCoreAdapter(next.adapter);
        return true;
      }
    }
    if (pendingActiveAreaRemoval) {
      const removal = pendingActiveAreaRemoval;
      pendingActiveAreaRemoval = undefined;
      applyActiveAreaRemoved(removal.noticeText, false);
      return true;
    }
    return false;
  }

  function openDownloadsForArea() {
    if (downloadSession) downloadSession.catalogOpen = true;
    if (location.hash === "#/areas") {
      void render();
    } else {
      navigateHash("#/areas");
    }
  }

  function applyActiveAreaRemoved(noticeText?: string, navigate = true) {
    if (noticeText !== undefined) {
      deletedAreaNotice = noticeText;
    }
    pendingActiveAreaRemoval = undefined;
    if (isNavActive()) {
      endNavSession();
    }
    const needsSwap = Boolean(area?.selected()) || !coreIsNoArea;
    if (needsSwap) {
      pendingCoreSwap = undefined;
      pendingAreaNotice = undefined;
      pendingAutoDownload = undefined;
      skipNextQuietRead = true;
      area?.clearSelected();
      swapCoreAdapter(createNoAreaAdapter(), true);
      if (opts?.loadFallbackAdapter) {
        const mySwitch = ++switchSeq;
        void opts
          .loadFallbackAdapter()
          .then((fallback) => {
            if (!destroyed && mySwitch === switchSeq && !area?.selected()) {
              swapCoreAdapter(fallback, false);
              void render();
            }
          })
          .catch(() => undefined);
      }
    }
    if (!navigate) return;
    if (location.hash === "#/area") {
      void render();
    } else {
      navigateHash("#/area", true);
    }
  }

  function handleActiveAreaRemoved(noticeText?: string) {
    if (destroyed) return;
    if (isNavigationBusyFor()) {
      pendingActiveAreaRemoval = {
        noticeText: noticeText ?? pendingActiveAreaRemoval?.noticeText,
      };
      if (pendingCoreSwap && !pendingCoreSwap.choice && pendingCoreSwap.areaId === area?.selected()?.packId) {
        pendingCoreSwap = undefined;
      }
      return;
    }
    applyActiveAreaRemoved(noticeText, true);
  }

  function activeAreaSemantics(layers?: MapLayerData): AreaSemanticsPresentation | undefined {
    const selectedId = area?.selected()?.packId;
    const catEntry = selectedId ? opts?.areaCatalog?.find((a) => a.areaId === selectedId) : undefined;
    return resolveAreaSemantics(layers, catEntry);
  }

  /**
   * Resolves the active area's zone presentation once and attaches it to the layer
   * data, so the legend, the map zone layers (green tint) and nav all use the same
   * result, including the neutral fail-closed one. Only a resolved agency profile is
   * written back to the layer's zoneSemantics/disclaimerSet fields.
   */
  function withAreaSemantics(layers: MapLayerData): { layers: MapLayerData; semantics?: AreaSemanticsPresentation } {
    const semantics = activeAreaSemantics(layers);
    if (!semantics) return { layers };
    return {
      semantics,
      layers: {
        ...layers,
        zonePresentation: semantics,
        ...(semantics.zoneSemantics !== "unknown" && semantics.disclaimerSet
          ? { zoneSemantics: semantics.zoneSemantics, disclaimerSet: semantics.disclaimerSet }
          : {}),
      },
    };
  }

  const isThenable = (value: unknown): value is PromiseLike<unknown> =>
    typeof value === "object" && value !== null && typeof (value as { then?: unknown }).then === "function";

  async function selectAndLoadArea(
    areaId: string,
    choice: AreaOption | undefined,
    origin: SelectedArea["source"],
    navOpts?: { fromPicker?: boolean; clearMapFocus?: boolean; autoDownload?: boolean },
  ): Promise<void> {
    pickerErrorNotice = undefined;
    if (!opts?.loadAreaAdapter || (choice && area && area.selected()?.packId === areaId)) {
      pendingAutoDownload = undefined;
      if (choice && area) area.select(choice, origin);
      const hook: unknown = opts?.onSelectArea?.(areaId);
      if (navOpts?.fromPicker) {
        closePicker();
      } else if (navOpts?.clearMapFocus) {
        const nextHash = withoutMapFocus(location.hash);
        if (nextHash !== location.hash) navigateHash(nextHash, true);
        else await render();
      } else {
        refreshAreaUi();
        if (isThenable(hook)) {
          void Promise.resolve(hook).then(() => render());
        }
      }
      return;
    }
    if (!choice) {
      if (currentRoute?.name === "area") {
        await render();
      } else {
        openPicker();
      }
      return;
    }
    if (pendingAutoDownload && pendingAutoDownload.areaId !== areaId) {
      pendingAutoDownload = undefined;
    }
    const mySwitch = ++switchSeq;
    try {
      const nextCore = await opts.loadAreaAdapter(areaId);
      if (destroyed || mySwitch !== switchSeq) return;
      pendingAutoDownload = undefined;
      if (isNavigationBusyFor()) {
        pendingCoreSwap = { adapter: nextCore, areaId, choice, origin };
        pendingActiveAreaRemoval = undefined;
        pendingAreaNotice = pendingSwapNoticeText(choice.display);
        if (currentRoute?.name === "area") {
          await render();
        } else {
          refreshAreaUi();
        }
        return;
      }
      pendingCoreSwap = undefined;
      pendingAreaNotice = undefined;
      pendingActiveAreaRemoval = undefined;
      swapCoreAdapter(nextCore);
      if (area) area.select(choice, origin);
      await opts.onSelectArea?.(areaId);
      if (destroyed || mySwitch !== switchSeq) return;
      if (navOpts?.fromPicker) {
        closePicker();
      } else if (navOpts?.clearMapFocus) {
        const nextHash = withoutMapFocus(location.hash);
        if (nextHash !== location.hash) navigateHash(nextHash, true);
        else await render();
      } else {
        await render();
      }
    } catch (err) {
      if (destroyed || mySwitch !== switchSeq) return;
      if (err instanceof AreaNotDownloadedError) {
        if (
          navOpts?.autoDownload &&
          downloadSession &&
          downloadCatalogItems.some((item) => item.areaId === areaId)
        ) {
          pendingAutoDownload = {
            areaId,
            choice,
            origin,
            switchToken: mySwitch,
            clearMapFocus: navOpts.clearMapFocus,
          };
          if (!downloadSession.inProgress.has(areaId)) {
            void downloadSession.startDownload(areaId);
          }
          if (currentRoute?.name === "area") {
            await render();
          }
          return;
        }
        openDownloadsForArea();
        return;
      }
      pickerErrorNotice = t("mapsCheckFailed");
      if (currentRoute?.name === "area") {
        await render();
      } else {
        openPicker();
      }
    }
  }
  let areaReason: LocationStatus | undefined;
  let areaBack: string | undefined;
  let areaQuery = "";
  let browseOutside = false;
  let areaBusy = false;
  let requestVersion = 0;
  let requiredGuard = false;
  let quietHash: string | undefined;
  let skipNextQuietRead = false;
  let drill: PracticeDrill | undefined;
  // Towns in the loaded area offered as drill starting spots, from the v3 area catalog.
  const drillPlaces = (): DrillPlace[] => {
    const packId = area?.selected()?.packId;
    const entry = (opts?.areaCatalog ?? []).find((a) => a.areaId === packId || a.lineage === packId)
      ?? (opts?.areaCatalog ?? [])[0];
    return (entry?.pickablePlaces ?? [])
      .filter((pl) => Array.isArray(pl.coordinates))
      .map((pl) => ({ id: pl.placeId, name: pl.name, coordinates: pl.coordinates as LngLat }));
  };
  let mapHandle: MapHandle | undefined;
  let queuedLocate: DeviceFix | undefined;
  let locationZone: string | undefined;
  let currentRoute: ParsedRoute | undefined;
  let activeRouteHasFix = false;
  let startingRoute = false;
  let navArrived = false;
  let navWatchBound = false;
  let stopNavigationWatch: (() => void) | undefined;
  const spokenDirections = createSpokenDirections();
  let refreshAreaUi = () => {};

  const locationSource = createLocationSource((fix) => {
    if (opts?.areaCatalog && opts.areaCatalog.length > 0) {
      return opts.areaCatalog.every((entry) => isOutsidePackBounds(fix.lat, fix.lon, entry.bounds));
    }
    return isOutsidePackBounds(fix.lat, fix.lon, packBounds);
  });
  const stopAreaFixes = locationSource.subscribe((result) => {
    if (result.status === "granted") browseOutside = false;
    area?.accept(result);
    locationZone = undefined;
    refreshAreaUi();
    if (result.status === "granted" && core.getAreaZoneStatus && root.querySelector("[data-home-area]")) {
      void core.getAreaZoneStatus([result.fix.lon, result.fix.lat]).then((zone) => {
        if (destroyed || locationSource.current() !== result) return;
        locationZone = zone === "inside" ? t("inZone") : zone === "outside" ? t("outsideZone") : undefined;
        refreshAreaUi();
      }).catch(() => undefined);
    }
  });
  const currentFix = () => locationSource.current()?.fix;
  const routingStart = () => coordinates(currentFix());
  const inPackFix = () => locationSource.current()?.status === "granted" ? currentFix() : undefined;
  function centerOnFix(fix: DeviceFix) {
    if (mapHandle) mapHandle.easeToCenter?.([fix.lon, fix.lat]);
    else queuedLocate = fix;
  }

  function withoutMapFocus(href: string) {
    const [screen, raw] = href.split("?");
    if (screen !== "#/map" || !raw) return href;
    const query = new URLSearchParams(raw);
    query.delete("focus");
    return query.size ? `${screen}?${query}` : screen;
  }

  function closePicker() {
    const route = currentRoute ?? parseRoute(location.hash, location.search);
    const back = areaBack ?? `#/${route.from === "map" ? "map" : "home"}${scenarioQuery(route.scenario, route.practice)}`;
    if (requiredGuard) {
      window.removeEventListener("popstate", guardArea);
      requiredGuard = false;
    }
    areaBack = undefined;
    areaQuery = "";
    areaReason = undefined;
    deletedAreaNotice = undefined;
    pickerErrorNotice = undefined;
    const target = withoutMapFocus(back);
    if (target === location.hash) void render();
    else navigateHash(target, true);
  }

  function openPicker(reason?: LocationStatus, from?: ParsedRoute) {
    const route = from ?? parseRoute(location.hash, location.search);
    if (route.name !== "area") {
      areaBack = location.hash || "#/home";
      areaQuery = "";
    }
    areaReason = reason;
    navigateHash(`#/area${scenarioQuery(route.scenario, route.practice, { from: route.name === "map" ? "map" : "home" })}`);
  }

  async function requestArea(intent: "tap" | "granted-only", route: ParsedRoute, locate = false) {
    const version = ++requestVersion;
    const requestedHash = location.hash;
    let requested = false;
    // When detecting an area (no area selected yet or on the area picker), accept
    // rough cell-tower/Wi-Fi location so area selection works indoors without waiting
    // for satellite GPS.
    const useRoughLocation = !locate && (!area?.selected() || route.name === "area");
    const result = await locationSource.read(
      intent,
      () => {
        requested = true;
        areaBusy = true;
        refreshAreaUi();
        if (route.name === "area") void render();
      },
      { rough: useRoughLocation },
    );
    if (version !== requestVersion || destroyed) return;
    areaBusy = false;
    if (requestedHash !== location.hash) {
      refreshAreaUi();
      return;
    }
    if (result.status === "granted") {
      const live = area?.live();
      const different = Boolean(live && area?.selected() && !sameArea(live, area.selected()));
      if ((intent === "tap" || !area?.selected()) && live && area) {
        const origin = result.fix.source === "device" ? "detected" : "demo";
        if (different) {
          area.suggestLive();
        } else if (opts?.loadAreaAdapter) {
          if (route.name === "area") skipNextQuietRead = true;
          await selectAndLoadArea(live.packId, live, origin, {
            fromPicker: route.name === "area",
            autoDownload: origin === "detected",
          });
          if (route.name !== "area" && locate && !destroyed) centerOnFix(result.fix);
          refreshAreaUi();
          return;
        } else {
          area.select(live, origin);
        }
      }
      if (route.name === "area") {
        if (different) {
          areaReason = undefined;
          void render();
        } else if (area?.selected()) {
          skipNextQuietRead = true;
          closePicker();
        }
      } else {
        refreshAreaUi();
        if (locate) centerOnFix(result.fix);
      }
    } else if (intent === "tap" || requested) {
      areaReason = result.status;
      if (route.name === "area") void render();
      else if (!isNavActive() && (intent === "tap" || !area?.isOfficial())) {
        openPicker(result.status, route);
        if (locate && result.status === "denied") showInstructionsOnRender = true;
      }
    }
    refreshAreaUi();
  }

  let showInstructionsOnRender = false;
  const onAreaAction = (event: Event) => {
    const target = (event.target as HTMLElement | null)?.closest<HTMLElement>("[data-area-action], [data-area-pick], [data-far-action]");
    if (!target || !currentRoute || !area) return;
    if (target.dataset.farAction === "dismiss") {
      dismissFarFromBanner();
      root.querySelector("[data-far-from-banner]")?.remove();
      return;
    }
    if (target.dataset.farAction === "switch") {
      const nextAreaId = target.dataset.farAreaId;
      if (nextAreaId) {
        const match = area.options.find((o) => o.packId === nextAreaId);
        void selectAndLoadArea(nextAreaId, match, "chosen");
      }
      return;
    }
    if (target.dataset.areaPick !== undefined) {
      const choice = area.options[Number(target.dataset.areaPick)];
      if (!choice) return;
      requestVersion += 1;
      skipNextQuietRead = areaBusy;
      areaBusy = false;
      deletedAreaNotice = undefined;
      browseOutside = locationSource.current()?.status === "outside";
      // Auto-download the area pack and its evacuation zones as soon as the user
      // picks or enters a location, rather than sending them to manage downloads first.
      void selectAndLoadArea(choice.packId, choice, "chosen", { fromPicker: true, autoDownload: true });
      return;
    }
    switch (target.dataset.areaAction) {
      case "open": openPicker(); break;
      case "read":
        target.closest("dialog")?.remove();
        void requestArea("tap", currentRoute);
        break;
      case "locate": {
        const fix = inPackFix();
        if (fix) centerOnFix(fix);
        else void requestArea("tap", currentRoute, true);
        break;
      }
      case "switch": {
        const suggestion = area.suggestion();
        if (!suggestion || (isNavigationBusyFor() && !navArrived)) break;
        const source = currentFix()?.source;
        const origin = source === "demo" || source === "sim" ? "demo" : "detected";
        if (currentRoute.name === "area") {
          skipNextQuietRead = true;
        }
        void selectAndLoadArea(suggestion.packId, suggestion, origin, {
          fromPicker: currentRoute.name === "area",
          clearMapFocus: currentRoute.name === "map" && Boolean(currentRoute.focus),
          autoDownload: origin === "detected",
        });
        break;
      }
      case "keep":
        area.keep();
        refreshAreaUi();
        break;
      case "instructions": showLocationInstructions(root, target); break;
      case "close-instructions": closeLocationInstructions(target.closest("dialog")!); break;
      case "clear": {
        const input = root.querySelector<HTMLInputElement>("[data-area-search]");
        if (input) {
          input.value = "";
          input.dispatchEvent(new Event("input", { bubbles: true }));
          input.focus();
        }
        break;
      }
    }
  };
  const guardArea = () => {
    if (!requiredGuard || area?.selected()) return;
    if (!location.hash.startsWith("#/area")) history.replaceState(null, "", "#/area");
    history.pushState(null, "", location.href);
  };
  root.addEventListener("click", onAreaAction);

  const navigateHash = (hash: string, replace?: boolean) => {
    if (replace) location.replace(hash);
    else location.hash = hash;
  };

  function clearMap() {
    if (unmountMap) {
      unmountMap();
      unmountMap = null;
    }
    // A nav re-render (start card closing, route found, reroute) keeps the compass mode (WWD-42).
    if (liveNav) navCompass = liveNav.compassState();
    liveNav?.destroy();
    liveNav = null;
    setMapVisibility = null;
    mapHandle = undefined;
  }

  function clearNavigationWatch() {
    spokenDirections.stop();
    stopNavigationWatch?.();
    stopNavigationWatch = undefined;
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
    let customUi: ReturnType<typeof attachCustomPoints> | undefined;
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
      areaCenter: area?.current()?.center,
      // Custom points carry inZone so the map can mark ones saved inside a tsunami hazard zone.
      customPoints: customPointsGeoJson(custom),
      onPointTap: (id) => {
        const p = points.find((x) => x.id === id);
        if (!p) return;
        showCard(p, true);
        if (p.location) handle?.focusPoint?.(p.location, p.name);
        // A saved custom point's card also offers Rename and Remove.
        customUi?.openManage(p);
      },
    });
    // Long-press (touch or mouse) or desktop right-click on the Map screen opens the custom
    // evacuation point menu, with crosshair fine-tuning and the two danger-zone confirmations.
    const h = handle;
    customUi = attachCustomPoints({
      host,
      mapEl: el,
      zones: layers.zones,
      api: {
        unproject: (x, y) => h.customPointApi?.()?.unproject(x, y),
        centerLngLat: () => h.customPointApi?.()?.centerLngLat(),
        centerOn: (location) => h.customPointApi?.()?.centerOn(location),
        onMove: (cb) => h.customPointApi?.()?.onMove(cb) ?? (() => undefined),
      },
      savePoint: (name, location, reason) => core.addCustomPoint({ name, location, ...(reason ? { dangerZoneReason: reason } : {}) }),
      renamePoint: core.renameCustomPoint ? (id, name) => core.renameCustomPoint!(id, name) : undefined,
      removePoint: core.removeCustomPoint
        ? async (id) => {
            await core.removeCustomPoint!(id);
            // A removed point must not stay the chosen destination for this trip.
            if (getChosenId() === id) clearChosen();
          }
        : undefined,
      refresh: () => render(),
      closeCards: closeCard,
    });
    if (focus?.kind === "custom") customUi.openManage(focus);
    if (seq !== renderSeq || destroyed) {
      handle.destroy();
      return;
    }
    registerDangerZoneMap(handle);
    mapHandle = handle;
    if (queuedLocate) {
      centerOnFix(queuedLocate);
      queuedLocate = undefined;
    }
    refreshAreaUi();
    unmountMap = () => {
      customUi?.destroy();
      unregisterDangerZoneMap(handle!);
      handle!.destroy();
    };
    host.querySelector<HTMLElement>("[data-map-compass]")?.addEventListener("click", () => handle?.setBearing?.(0));
    if (focus) {
      // The camera focus is applied by mountMap on load (opts.focus).
      host.querySelector("[data-point-card-close]")?.addEventListener("click", closeCard);
      host.querySelector<HTMLElement>("[data-point-name]")?.focus({ preventScroll: true });
    }
  }

  /**
   * The route for this trip: the chosen destination when there is one (this trip only), else the
   * nearest official assembly area. Never clears a chosen destination while a live route exists.
   */
  async function resolveRoute(scenario: ScenarioId, start = routingStart()): Promise<RouteView> {
    const chosen = getChosenId();
    if (chosen) {
      const alt = await core.getRouteTo(chosen, start);
      if (!alt.noRoute) return alt;
      if (!activeRoute) clearChosen();
    }
    return core.getRoute(scenario, start);
  }

  async function render(): Promise<void> {
    if (destroyed) return;
    clearDestinationDialog();
    const seq = ++renderSeq;
    let route = parseRoute(location.hash, location.search);
    if ((pendingCoreSwap || pendingActiveAreaRemoval) && !isNavigationBusyFor(route)) {
      flushPendingCoreSwap();
    }
    const frame: FrameOpts = { frame: route.frame, mockPill: route.frame };
    document.body.classList.toggle("framed", route.frame);
    try {

    const pack = await packPromise;
    if (seq !== renderSeq || destroyed) return;
    packBounds = pack.bounds;
    area ??= opts?.areaCatalog && opts.areaCatalog.length > 0
      ? createMultiAreaState(opts.areaCatalog)
      : createAreaState(pack);
    let redirectedToArea = false;
    if (!area.selected()) {
      // No active area: a stale navigation session always ends here.
      if (isNavActive()) {
        endNavSession();
        clearNavigationWatch();
        activeRoute = null;
        activeRouteHasFix = false;
      }
      // Redirect to the area picker only when there is something to pick. With no
      // options (e.g. the #/no-data fallback with no pack loaded) stay on the route.
      if (area.options.length > 0) {
        if (route.name !== "area" && route.name !== "areas") {
          redirectedToArea = true;
          history.replaceState(null, "", `#/area${scenarioQuery(route.scenario, false)}`);
          route = { ...route, name: "area", practice: false, from: undefined };
        }
        if (!requiredGuard && route.name === "area") {
          history.pushState(null, "", location.href);
          requiredGuard = true;
          window.addEventListener("popstate", guardArea);
        }
      }
    }
    currentRoute = route;
    const practice = route.practice;
    const testBuild = testToolsEnabled();
    const scenario: ScenarioId = testBuild && (route.name === "go" || route.name === "go-now" || route.name === "stay")
      ? route.name : route.scenario;
    // The existing go-now Practice link selects the exercise fixture. Other
    // official scenarios still interrupt Practice, including Watch/Advisory.
    const getAlert = async () => {
      if (!testBuild) return loadAlertState(core, scenario, false);
      const realAlert = practice && scenario !== "go-now"
        ? await loadAlertState(core, scenario, false) : undefined;
      return realAlert && isOfficialAlert(realAlert.kind)
        ? realAlert : loadAlertState(core, scenario, practice);
    };
    // For a live nav start, resolve the route first. Practice tools need the
    // latest official-alert status before they can supply a position.
    const deferAlert = route.name === "nav" && !practice;
    const reconciledAlert = deferAlert ? undefined : await getAlert();
    if (seq !== renderSeq || destroyed) return;
    if (reconciledAlert) area.setOfficial(isOfficialAlert(reconciledAlert.kind));
    const shouldAutoDetectArea = redirectedToArea && !deletedAreaNotice && !browseOutside && !pendingAutoDownload;
    const willQuietRead = (area.selected() && ["home", "go", "go-now", "stay", "no-data", "map"].includes(route.name)
      && quietHash !== location.hash && !browseOutside) || shouldAutoDetectArea;
    if (willQuietRead) {
      quietHash = location.hash;
      if (!skipNextQuietRead) void requestArea("granted-only", route);
      skipNextQuietRead = false;
    }

    let alert: AlertState = { kind: "none-fresh", fresh: true, alertId: null, eventName: "", issuerLine: "" };
    const areaChrome = () => {
      const selected = area?.current();
      return selected && area ? { area: selected, setup: area, busy: areaBusy, demo: false,
        located: inPackFix(), official: isOfficialAlert(alert.kind) } : undefined;
    };
    const mapHref = `#/map${scenarioQuery(scenario, practice, { from: "home" })}`;
    let homeZone: string | undefined;
    let warningTakeover = false;
    let html = "";
    let chrome: ChromeSpec = { kind: "none" };
    let routeView: RouteView | undefined;
    let layerData: MapLayerData | undefined;
    let weather: WeatherView | undefined;
    let mapPoints: EvacPoint[] = [];
    let mapFix: DeviceFix | null = null;
    let mapFocus: EvacPoint | undefined;
    let finding: EvacPoint | undefined;
    let chooser: { points: EvacPoint[]; from: "start" | "nav" | "details"; alertActive: boolean; nearestId: string | undefined; activeId: string | undefined; scenario: ScenarioId; practice: boolean } | undefined;
    let isHomeRoute = false;
    switch (route.name) {
      case "area": {
        alert = reconciledAlert ?? await getAlert();
        const back = area.selected()
          ? areaBack ?? `#/${route.from === "map" ? "map" : "home"}${scenarioQuery(route.scenario, practice)}` : undefined;
        const activeAutoDl = pendingAutoDownload ? downloadSession?.inProgress.get(pendingAutoDownload.areaId) : undefined;
        html = areaPickerScreen(frame, {
          back,
          first: !area.selected(),
          reason: areaReason,
          busy: areaBusy,
          deletedNotice: deletedAreaNotice,
          pendingNotice: pendingAreaNotice,
          downloadNotice: pendingAutoDownload && activeAutoDl
            ? { areaId: pendingAutoDownload.areaId, areaName: activeAutoDl.areaName, percent: activeAutoDl.percent }
            : undefined,
          errorNotice: pickerErrorNotice,
        });
        break;
      }
      case "areas": {
        alert = reconciledAlert ?? await getAlert();
        const areasBack =
          route.from === "settings"
            ? "#/settings"
            : route.from === "area" || !area.selected()
              ? "#/area"
              : `#/home${scenarioQuery(route.scenario, practice)}`;
        if (downloadSession) {
          await downloadSession.refresh();
        }
        html = downloadedAreasScreen(frame, {
          backHref: areasBack,
          downloaded: downloadSession?.downloaded ?? [],
          totalBytes: downloadSession?.totalBytes ?? 0,
          activeAreaId: area.selected()?.packId,
          directionsActive: Boolean(area.selected()) && isNavActive(),
          catalog: downloadCatalogItems,
          catalogOpen: downloadSession?.catalogOpen ?? false,
          inProgress: downloadSession?.snapshotInProgress() ?? [],
          doneAreaName: downloadSession?.doneAreaName,
          error: downloadSession?.errorState,
          showSaveNearbyStub: opts?.showSaveNearbyStub,
        });
        break;
      }
      case "home":
      case "go":
      case "go-now":
      case "stay":
      case "no-data": {
        isHomeRoute = true;
        // Tabs layout: these hashes all show the Home tab for their preview alert scenario.
        alert = reconciledAlert ?? await getAlert();
        const homeDecision = await core.getDecision("safe", { practice, location: coordinates(inPackFix()) });
        homeZone = inPackFix() ? homeDecision.inZoneText : undefined;
        const warningDecision = alert.kind === "warning" ? await core.getDecision("go-now", { location: routingStart() }) : undefined;
        const stored = loadArrival();
        const arrival = arrivalApplies(stored, alert) ? stored : null;
        warningTakeover = alert.kind === "warning" && !arrival;
        // Warning ended (cancelled or downgraded to no alert): clear the stored arrival.
        if (stored && !arrival && alert.kind === "none-fresh") clearArrival();
        const ac = areaChrome();
        html = homeTabScreen(frame, { alert, arrival, scenario, practice, homeRows: homeDecision.rows, warningDecision,
          areaName: ac?.area.display,
          areaHtml: ac ? homeAreaHtml({ ...ac, zone: locationZone ?? homeZone }, mapHref, warningTakeover) : undefined,
        });
        chrome = { kind: "tab", tab: "home", scenario };
        break;
      }
      case "map": {
        alert = reconciledAlert ?? await getAlert();
        const resolvedMap = withAreaSemantics(await core.getMapLayers());
        layerData = resolvedMap.layers;
        const mapSemantics = resolvedMap.semantics;
        if (locationSource.current()?.status === "outside" && !browseOutside) {
          layerData = { ...layerData, safePoints: { type: "FeatureCollection", features: [] } };
        } else {
          mapPoints = await core.listPoints();
        }
        mapFix = inPackFix() ?? null;
        const focused = route.focus ? mapPoints.find((p) => p.id === route.focus) : undefined;
        mapFocus = focused;
        const ac = areaChrome();
        html = mapTabScreen(frame, {
          areaHtml: ac ? mapAreaHtml(ac) : undefined,
          locateHtml: ac ? mapLocateHtml(ac) : undefined,
          scenario: route.scenario,
          practice,
          alert,
          returnTo: route.from === "points" || route.from === "home" ? route.from : undefined,
          cardHtml: focused ? pointCardHtml(focused, distanceDirectionText(mapFix, focused.location), { canGo: chooseDestinationEnabled(), warning: alert.kind === "warning" }) : "",
          zoneSemantics: mapSemantics,
        });
        chrome = { kind: "tab", tab: "map", scenario: route.scenario };
        break;
      }
      case "more": {
        alert = reconciledAlert ?? await getAlert();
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
        alert = reconciledAlert ?? await getAlert();
        if (alert.kind === "warning") {
          // During a Warning the GO NOW bar starts directions directly; no start screen.
          location.replace(`#/home${scenarioQuery(route.scenario, practice)}`);
          return;
        }
        const canChange = chooseDestinationEnabled();
        let destination: Parameters<typeof goNowStartScreen>[1]["destination"];
        if (!isOfficialAlert(alert.kind)) {
          const startFix = (await locationSource.read("granted-only")).fix;
          const allPoints = await core.listPoints();
          const chosenPoint = canChange && locationSource.current()?.status !== "outside" ? allPoints.find((p) => p.id === getChosenId() && p.location) : undefined;
          if (canChange && getChosenId() && !chosenPoint) clearChosen();
          const nearest = locationSource.current()?.status === "outside" ? undefined : chosenPoint ?? (await core.getNearestPoint(coordinates(startFix)));
          if (nearest) {
            destination = {
              point: nearest,
              chosen: Boolean(chosenPoint),
              distanceText: distanceDirectionText(startFix ?? null, nearest.location),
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
        alert = reconciledAlert ?? await getAlert();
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
        const hasGps = testBuild && (Boolean(route.gps) || demo !== undefined);
        html = decisionScreen(
          await core.getDecision(scenario, {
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
        html = decisionScreen(await core.getDecision(scenario, { practice }), frame);
        break;
      case "nav": {
        const startingNew = location.hash.includes("start=1");
        if (startingNew) {
          clearNavigationWatch();
          activeRoute = null;
          activeRouteHasFix = false;
          navArrived = false;
          navWatchBound = false;
          startNavSession();
          // A new navigation start is a new route attempt: show the full fallback again.
          setNoRouteCollapsed(false);
          // Consume the flag so a re-render (Got it, layer toggle) does not reopen the start card.
          const cleaned = location.hash.replace(/([?&])start=1(&|$)/, (_m, a: string, b: string) => (b ? a : "")).replace(/[?&]$/, "");
          history.replaceState(history.state, "", cleaned || "#/nav");
        } else {
          if (!isNavActive()) {
            clearNavigationWatch();
            activeRoute = null;
            activeRouteHasFix = false;
            navArrived = false;
            navWatchBound = false;
          }
          ensureNavSession();
        }
        if (activeRoute) {
          routeView = activeRoute;
        } else {
          if (!currentFix()) await locationSource.read("granted-only");
          const start = routingStart();
          routeView = await resolveRoute(route.scenario, start);
          if (seq !== renderSeq || destroyed) return;
          activeRouteHasFix = Boolean(start) && !routeView.outsideArea;
          activeRoute = routeView;
          setNavProgressProvider(new CoreNavProgress(getLastWalkRoute()));
        }
        const resolvedNav = withAreaSemantics(await core.getMapLayers());
        layerData = resolvedNav.layers;
        const navSemantics = resolvedNav.semantics;
        weather = await core.getWeather();
        const desktop = route.desktop || window.innerWidth >= desktopMin;
        const pack = await core.getMapPack();
        alert = reconciledAlert ?? await getAlert();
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
          zoneSemantics: navSemantics,
        };
        html = desktop ? navDesktopScreen(routeView, frame, navOpts) : navPhoneScreen(routeView, frame, navOpts);
        chrome = { kind: "takeover", navStartCard: !desktop && isStartCardOpen() };
        break;
      }
      case "alert":
        alert = reconciledAlert ?? await getAlert();
        html = withTabChrome(
          alertDetailScreen(await core.getAlertDetail(route.scenario, { practice }), frame, previousTabHref(route.scenario, practice)),
          chromeBarsHtml(null, alert, route.scenario, practice),
        );
        break;
      case "practice": {
        // Practice is now a step-by-step evacuation drill (setup, warning, route, turn-by-turn
        // steps, arrival). It is drawn on its own, without the tab bar or GO NOW bar, so the
        // only ways on are the drill's own buttons and Exit practice.
        alert = reconciledAlert ?? await getAlert();
        if (!currentFix()) await locationSource.read("granted-only");
        if (seq !== renderSeq || destroyed) return;
        drill ??= createPracticeDrill({
          core,
          currentLocation: () => {
            const fix = inPackFix();
            return fix && fix.source === "device" ? [fix.lon, fix.lat] : undefined;
          },
          places: drillPlaces,
          areaName: () => pack.region,
          layers: async () => withAreaSemantics(await core.getMapLayers()).layers,
          exit: () => {
            // Always return to normal standby Home, never to a practice-flagged screen.
            if (location.hash === "#/home") void render();
            else navigateHash("#/home");
          },
          officialAlertActive: isOfficialAlert(alert.kind),
        });
        html = drill.html();
        chrome = { kind: "none" };
        break;
      }
      case "points":
        alert = reconciledAlert ?? await getAlert();
        const listResult = await locationSource.read("granted-only");
        const listed = listResult.status === "outside" && !browseOutside ? [] : await core.listPoints();
        const listFix = listResult.status === "granted" ? listResult.fix : null;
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
        alert = reconciledAlert ?? await getAlert();
        html = withTabChrome(
          mapsScreen(await core.getMapPack(), frame, { practice, scenario: route.scenario, desktop: route.desktop }, `#/more${scenarioQuery(route.scenario, practice)}`),
          chromeBarsHtml("more", alert, route.scenario, practice),
        );
        break;
      case "about":
      case "credits": {
        alert = reconciledAlert ?? await getAlert();
        let areaCredits: readonly AreaCreditsEntry[] | undefined;
        if (opts?.getDownloadedAreaCredits) {
          try {
            areaCredits = await opts.getDownloadedAreaCredits();
          } catch {
            areaCredits = undefined;
          }
        }
        html = withTabChrome(
          aboutScreen(
            frame,
            aboutBackHref(route),
            await core.getMapPack(),
            `#/licences${scenarioQuery(route.scenario, practice, route.from === "more" ? { from: "more" } : {})}`,
            areaCredits,
          ),
          chromeBarsHtml(route.from === "more" ? "more" : null, alert, route.scenario, practice),
        );
        break;
      }
      case "licences":
        alert = reconciledAlert ?? await getAlert();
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
        alert = reconciledAlert ?? await getAlert();
        const from = route.from === "nav" || route.from === "details" ? route.from : "start";
        const all = choosablePoints(await core.listPoints());
        const chooserResult = await locationSource.read("granted-only");
        const chooserFix = chooserResult.status === "granted" ? chooserResult.fix : null;
        const nearestPoint = chooserResult.status === "outside" ? undefined : await core.getNearestPoint(coordinates(chooserFix));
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
        alert = reconciledAlert ?? await getAlert();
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
    downloadManager?.destroy();
    downloadManager = null;
    if (route.name !== "nav" && (!isNavActive() || !["details", "choose"].includes(route.name))) {
      clearNavigationWatch();
      navCompass = undefined;
    }
    const alertState: AlertState = alert ?? { kind: "none-fresh", fresh: true, alertId: null, eventName: "", issuerLine: "" };
    area.setOfficial(isOfficialAlert(alertState.kind));
    const showBanner = bannerVisible({
      alertKind: alertState.kind,
      startScreen: chrome.kind === "takeover" && chrome.startScreen,
      navStartCard: chrome.kind === "takeover" && chrome.navStartCard,
    });
    const officialBanner = route.name === "start"
      ? ""
      : officialAlertBannerHtml(alertState, route.scenario, practice, { compact: route.name === "nav" || route.name === "details" });
    root.innerHTML = testBannerFlowHtml(showBanner) + officialBanner + html
      + '<div class="sr-only" role="status" aria-live="polite" data-area-suggestion-status></div>';
    if (isHomeRoute && opts?.getDownloadedAssemblyPoints) {
      const applyBanner = (downloadedLocations: readonly DownloadedAreaLocationInfo[]) => {
        if (seq !== renderSeq || destroyed) return;
        const fixNow = currentFix();
        const selectedId = area?.selected()?.packId;
        const catBounds = selectedId ? opts.areaCatalog?.find((a) => a.areaId === selectedId)?.bounds : undefined;
        const evalResult = evaluateFarFromBanner({
          fix: fixNow,
          activeAreaId: selectedId,
          activeAreaBounds: catBounds ?? packBounds,
          downloadedAreas: downloadedLocations,
          online: opts.isOnline?.(),
        });
        root.querySelector("[data-far-from-banner]")?.remove();
        const bannerMarkup = farFromBannerHtml(evalResult);
        if (!bannerMarkup) return;
        const homeAreaSlot = root.querySelector<HTMLElement>("[data-home-area]");
        if (homeAreaSlot) homeAreaSlot.insertAdjacentHTML("afterend", bannerMarkup);
        else root.querySelector<HTMLElement>("#stage > .body")?.insertAdjacentHTML("afterbegin", bannerMarkup);
      };
      try {
        const maybe = opts.getDownloadedAssemblyPoints();
        if (maybe && typeof (maybe as PromiseLike<readonly DownloadedAreaLocationInfo[]>).then === "function") {
          let timer: ReturnType<typeof setTimeout> | undefined;
          const timed = Promise.race([
            Promise.resolve(maybe),
            new Promise<null>((resolve) => {
              timer = setTimeout(() => resolve(null), 5000);
            }),
          ]);
          void timed
            .then((res) => {
              if (timer !== undefined) clearTimeout(timer);
              if (res) applyBanner(res);
            })
            .catch(() => {
              if (timer !== undefined) clearTimeout(timer);
            });
        } else {
          applyBanner(maybe as readonly DownloadedAreaLocationInfo[]);
        }
      } catch {
        /* never fail Home if far-from banner evaluation throws */
      }
    }
    if (route.name === "areas" && opts?.areaDownloads && downloadSession) {
      const areasBack =
        route.from === "settings"
          ? "#/settings"
          : route.from === "area" || !area.selected()
            ? "#/area"
            : `#/home${scenarioQuery(route.scenario, practice)}`;
      const host = root.querySelector<HTMLElement>("#stage") ?? root;
      downloadManager = mountDownloadManager({
        host,
        frame,
        backHref: areasBack,
        downloads: opts.areaDownloads,
        catalog: downloadCatalogItems,
        activeAreaId: () => area?.selected()?.packId,
        isDirectionsRunning: () => Boolean(area?.selected()) && isNavActive(),
        session: downloadSession,
        showSaveNearbyStub: opts.showSaveNearbyStub,
      });
    }
    const mapChrome = root.querySelector<HTMLElement>(".tab-map");
    const navChrome = root.querySelector<HTMLElement>(".route-map, .desk-map-full");
    const mapOverlay = mapChrome ?? navChrome;
    mapOverlay?.insertAdjacentHTML("beforeend", '<div class="area-suggestion area-map-toast nav-area-toast" role="status" aria-live="polite" data-area-nav-info></div>');
    if (route.name === "practice") drill?.bind(root);
    // Leaving Practice by any route (browser Back, a tab link) throws the drill away, so coming
    // back to Practice always starts a fresh drill and nothing from it lingers elsewhere.
    else drill?.reset();
    const renderedMarkup = new WeakMap<HTMLElement, string>();
    const setHtml = (selector: string, markup: string) => {
      const slot = root.querySelector<HTMLElement>(selector);
      if (slot && renderedMarkup.get(slot) !== markup) {
        renderedMarkup.set(slot, markup);
        slot.innerHTML = markup;
      }
    };
    const setText = (selector: string, value: string) => {
      const slot = root.querySelector(selector);
      if (slot && slot.textContent !== value) slot.textContent = value;
    };
    refreshAreaUi = () => {
      const ac = areaChrome();
      if (!ac) return;
      const navOngoing = isNavigationBusyFor() && !navArrived;
      const ownSurface = navOngoing && route.name !== "nav" ? { ...ac, setup: { ...ac.setup, suggestion: () => undefined } } : ac;
      setHtml("[data-home-area]", homeAreaHtml({ ...ownSurface, zone: locationZone ?? homeZone }, mapHref, warningTakeover));
      setHtml("[data-area-picker-suggestion]", areaSuggestionHtml(ownSurface, "home"));
      setHtml("[data-map-area]", mapAreaHtml(ownSurface));
      setHtml("[data-map-locate]", mapLocateHtml(ac));
      setText("[data-area-suggestion-status]", root.querySelector("[data-area-suggestion-copy]")?.textContent ?? "");
      setText("[data-area-nav-info]", navOngoing && route.name === "nav" ? navAreaSuggestion(ac, activeRoute?.destinationName) : "");
      mapHandle?.showPosition?.(coordinates(inPackFix()));
    };
    const areaInput = root.querySelector<HTMLInputElement>("[data-area-search]");
    refreshAreaUi();
    if (areaInput) {
      areaInput.value = areaQuery;
      const updateResults = () => {
        areaQuery = areaInput.value;
        const results = areaResults(area!, areaQuery);
        setHtml("[data-area-results]", results.html);
        setText("[data-area-search-status]", results.announcement);
        const clear = root.querySelector<HTMLElement>('.area-search [data-area-action="clear"]');
        if (clear) clear.hidden = !areaQuery;
      };
      areaInput.addEventListener("input", updateResults);
      // Pressing Enter after typing a town or place name picks the top matching
      // location and immediately starts downloading its area pack and evac zones.
      areaInput.addEventListener("keydown", (event) => {
        if (event.key !== "Enter" || !areaInput.value.trim()) return;
        const topMatch = root.querySelector<HTMLButtonElement>("[data-area-results] [data-area-pick]");
        if (!topMatch) return;
        event.preventDefault();
        topMatch.click();
      });
      updateResults();
      if (showInstructionsOnRender) {
        showInstructionsOnRender = false;
        showLocationInstructions(root);
      }
    }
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
        clearNavigationWatch();
        activeRoute = null;
        activeRouteHasFix = false;
        flushPendingCoreSwap();
      },
      releaseWakeLock: () => liveNav?.releaseWakeLock(),
    });
    const unbindVoice = route.name === "details" || route.name === "nav" ? spokenDirections.bindToggle(root) : null;
    const startDirections = root.querySelectorAll("[data-start-nav]");
    startDirections.forEach((button) => button.addEventListener("click", spokenDirections.prime));
    tabsCleanup = () => {
      unbindVoice?.();
      unbindTabs();
      startDirections.forEach((button) => button.removeEventListener("click", spokenDirections.prime));
    };
    bindInteractions(root, {
      core,
      render,
      getPointLocation: locationSource.pointLocation,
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
        const layers = layerData ?? withAreaSemantics(await core.getMapLayers()).layers;
        if (seq !== renderSeq || destroyed) return;
        const nearest = locationSource.current()?.status === "outside" ? undefined : await core.getNearestPoint(routingStart());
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
      packBounds ??= layerData?.bounds;
      const view = root.querySelector<HTMLElement>(".route-view, [data-nav-route]");
      if (view) {
            const unbindSwitch = bindNavViewSwitch(root, () => handle.resize?.());
        let unbindToast = bindNavToast(root);
        const unbindNotices = bindNavNoticeControls(root);
        const prevUnmount = unmountMap;
        unmountMap = () => {
          unbindSwitch();
          unbindToast();
          unbindNotices();
              prevUnmount?.();
        };
        const showInstruction = (current: RouteView, fix?: NavFixDetail, options?: Parameters<typeof updateNavCard>[3]) => {
          let live;
          if (fix && !current.noRoute && !current.outsideArea) {
            live = fix.currentStepIndex === undefined || fix.alongRouteDistanceM === undefined
              ? navProgress.getProgress({
                steps: current.steps?.length ? current.steps : [current.nextStep],
                routeGeometry: current.geometry, position: [fix.lon, fix.lat], accuracyM: fix.accuracyM,
              })
              : { currentStepIndex: fix.currentStepIndex, distanceToManeuverM: fix.distanceToManeuverM ?? 0,
                offRoute: Boolean(fix.offRoute), arrived: Boolean(fix.arrived), snappedPosition: fix.snappedPosition };
          }
          const card = updateNavCard(root, current, live, options);
          if (live && (card.state === "navigating" || card.state === "arrived")) {
            spokenDirections.announce(card.state === "arrived" ? "arrived" : live.currentStepIndex, card.text, card.spoken);
          }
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
            const fix = currentFix() ?? (await locationSource.read("granted-only")).fix;
            if (mySeq !== renderSeq || destroyed) return;
            const next = await core.getRouteTo(target.id, coordinates(fix));
            if (mySeq !== renderSeq || destroyed) return;
            setPendingChange(null);
            view?.removeAttribute("data-finding");
            unbindToast();
            if (next.noRoute || next.outsideArea) {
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
              spokenDirections.resetSteps();
              const isHazard =
                next.destinationInHazardZone === true || (next.destinationInHazardZone === undefined && target.inZone === true);
              showInstruction(next, fix, { scrollTop: true });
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
        const rerouteCtrl = new RerouteController();
        const rerouteBanner = root.querySelector<HTMLElement>("[data-reroute-banner]");
        const rerouteBannerText = root.querySelector<HTMLElement>("[data-reroute-banner-text]");
        const rerouteRetryBtn = root.querySelector<HTMLButtonElement>("[data-reroute-retry]");
        let lastOffRouteFix: NavFixDetail | null = null;
        const setRerouteBanner = (state: "hidden" | "rerouting" | "failed") => {
          if (!rerouteBanner || !rerouteBannerText) return;
          if (state === "hidden") {
            rerouteBanner.hidden = true;
            if (rerouteRetryBtn) rerouteRetryBtn.hidden = true;
            return;
          }
          rerouteBanner.hidden = false;
          rerouteBannerText.textContent =
            state === "rerouting" ? "Rerouting…" : "Off route — couldn't recalculate yet.";
          if (rerouteRetryBtn) rerouteRetryBtn.hidden = state !== "failed";
        };
        const runReroute = (detail: NavFixDetail, manual = false) => {
          if (!routeView || navArrived) return;
          // Outside the loaded pack: do not route and do not show "No route found" (Sean 2:46 PM PT).
          if (!activeRouteHasFix || isOutsidePackBounds(detail.lat, detail.lon, packBounds)) return;
          const token = rerouteCtrl.tryBegin(manual);
          if (token === null) return;
          lastOffRouteFix = detail;
          setRerouteBanner("rerouting");
          let succeeded = false;
          try {
            const result = rerouteWalk({ lat: detail.lat, lon: detail.lon, accuracyM: detail.accuracyM });
            if (result === "no-route") {
              // Keep the existing route visible so a transient GPS glitch does not blank navigation,
              // and allow calm automatic retry after the cooldown or manual Retry tap.
              if (view?.getAttribute("data-route-state") !== "no-route") reexpandNoRoute(root);
              setRerouteBanner("failed");
            } else {
              succeeded = true;
              routeView = routeViewFromCore(routeView, result);
              handle.setRoute?.(routeView);
              liveNav?.setRouteGeometry(routeView.geometry);
              const nextProgress = new CoreNavProgress(result);
              setNavProgressProvider(nextProgress);
              spokenDirections.resetSteps();
              activeRoute = routeView;
              setRerouteBanner("hidden");
              const wasOff = view?.getAttribute("data-route-state") === "off-route";
              const updated = nextProgress.getProgress({
                steps: [],
                routeGeometry: [],
                position: [detail.lon, detail.lat],
                accuracyM: detail.accuracyM,
              });
              showInstruction(routeView, { ...updated, ...detail }, { announceNewRoute: wasOff, scrollTop: true });
              syncNoRouteControls(root, false, isOfficialAlert(alert.kind));
              unbindToast?.();
              unbindToast = showNavToast(root, { kind: "changed", text: "New route found." });
            }
          } finally {
            rerouteCtrl.finish(token, succeeded);
          }
        };
        const onReroute = (event: Event) => {
          const detail = (event as CustomEvent<NavFixDetail>).detail;
          if (!detail) return;
          runReroute(detail, false);
        };
        rerouteRetryBtn?.addEventListener("click", () => {
          if (lastOffRouteFix) runReroute(lastOffRouteFix, true);
        });
        view?.addEventListener("evacup:reroute", onReroute);
        view?.addEventListener("evacup:nav-fix", (event: Event) => {
          const d = (event as CustomEvent<NavFixDetail>).detail;
          if (!d || !view) return;
          const outside = isOutsidePackBounds(d.lat, d.lon, packBounds);
          updateOutsideNotice(root, outside);
          handle.setOutsideArea?.(outside);
          if (outside) return;
          if (!activeRouteHasFix && !startingRoute && core.getAreaPack) {
            startingRoute = true;
            void (async () => {
              try {
                const next = await resolveRoute(route.scenario, [d.lon, d.lat]);
                if (seq !== renderSeq || destroyed) return;
                activeRouteHasFix = !next.outsideArea;
                activeRoute = routeView = next;
                setNavProgressProvider(new CoreNavProgress(getLastWalkRoute()));
                spokenDirections.resetSteps();
                if (view.dataset.outsideArea === "0") {
                  showInstruction(next, { lat: d.lat, lon: d.lon, accuracyM: d.accuracyM });
                  void render();
                }
              } finally {
                startingRoute = false;
              }
            })().catch(() => undefined);
            return;
          }
          maybeCloseStartCardByDistance(root, d.lat, d.lon, d.accuracyM, () => void render(), d.alongRouteDistanceM);
          if (routeView && !routeView.noRoute && !routeView.outsideArea && !d.offRoute) {
            rerouteCtrl.markOnRoute();
            setRerouteBanner("hidden");
            showInstruction(routeView, d);
          }
        });
        view?.addEventListener("evacup:arrived", () => {
          if (!activeRouteHasFix && currentFix()?.source === "device") return;
          navArrived = true;
            refreshAreaUi();
        });
        if (routeView.outsideArea) updateOutsideNotice(root, true);
        liveNav = bindLiveNav(root, handle, routeView.start, locationSource, navArrived, locationSource.subscribe, {
          // Practice position (demo location, Simulate drive): course from the simulated fixes only.
          restore: navCompass,
        });
        if (!stopNavigationWatch) {
          stopNavigationWatch = locationSource.startNavigationWatch(!navWatchBound);
          navWatchBound = true;
        }
      }
    }
    document.title = titleFor(route.name);
    } catch {
      if (seq !== renderSeq) return;
      clearDestinationDialog();
      clearMap();
      downloadManager?.destroy();
      downloadManager = null;
      clearNavigationWatch();
      document.body.classList.add("has-test-banner");
      root.innerHTML =
        testBannerFlowHtml(true) +
        `<div class="phone route-view" data-route-state="maps-check-failed"><section class="instr-card msg"><div class="instr-txt"><div class="instr-main">${t("mapsCheckFailed")}</div></div></section><div class="map-wrap route-map"></div><div class="route-bar"><div class="bar-row"><a class="btn safe route-safe-action" href="#/home">${t("imSafe")}</a></div></div></div>`;
      document.title = "Maps unavailable · EvacUp";
    }
  }

  const onHash = () => {
    if (parseRoute(location.hash, location.search).name !== "area") {
      areaQuery = "";
      queuedLocate = undefined;
      quietHash = undefined;
    }
    void render();
  };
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
  // If this phone saved maps for offline use, refresh that saved copy in the
  // background whenever the app opens online, so an updated pack replaces the
  // old one without Sean having to download again.
  void (async () => {
    try {
      if (typeof navigator !== "undefined" && navigator.onLine === false) return;
      if (!(await core.isOfflineMapsSaved())) return;
      await saveOfflineMaps(core);
    } catch {
      /* Keep the previously saved copy if the refresh fails. */
    }
  })();

  syncTextScale();
  window.addEventListener("resize", syncTextScale);
  window.addEventListener("hashchange", onHash);
  // The drill asks for a re-draw of the Practice screen after each button press.
  root.addEventListener("evacup:practice-rerender", () => {
    if (currentRoute?.name === "practice") void render();
  });
  window.addEventListener("resize", onResize);

  return {
    render,
    destroy() {
      destroyed = true;
      renderSeq += 1;
      activeRoute = null;
      stopAreaFixes();
      drill?.reset();
      root.removeEventListener("click", onAreaAction);
      if (requiredGuard) window.removeEventListener("popstate", guardArea);
      window.removeEventListener("hashchange", onHash);
      window.removeEventListener("resize", syncTextScale);
      window.removeEventListener("resize", onResize);
      tabsCleanup?.();
      tabsCleanup = null;
      clearDestinationDialog();
      clearMap();
      downloadManager?.destroy();
      downloadManager = null;
      stopDownloadProgress?.();
      downloadSession?.abortAll();
      clearNavigationWatch();
    },
  };
}
