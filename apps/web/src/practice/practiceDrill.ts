import type {
  EvacCoreAdapter,
  LngLat,
  MapLayerData,
  PracticeRouteView,
  RouteView,
} from "../adapter/types";
import { formatDistance } from "../nav/navProgress";
import {
  NAV_FOLLOW_ZOOM,
  NAV_HEADING_UP_PITCH_DEG,
  navCarPadding,
  routeSegmentBearing,
} from "../nav/navHeading";
import { esc } from "../ui/html";
import { mountMap, type MapHandle } from "../ui/map";
import { customPointsGeoJson } from "../map/customPointUi";

/**
 * Simplified 3-beat Practice evacuation drill (Sean, 2026-12-21):
 *   setup    clean one-tap Start screen (compact Start-from picker, Walk/Drive toggle, Start practice)
 *   warning  Beat 1 — crisp Practice Warning card mirroring a real tsunami warning
 *   route    Beat 2 — live Practice Route mirroring real Navigation mode (navy turn banner,
 *            Heading-Up car-perspective map with North-Up toggle, Next turn / Previous / Finish)
 *   arrival  Beat 3 — Arrived Safe summary card with Practice again and Done
 *
 * Strictly in-memory: never modifies real alert, GPS, or active navigation state, and exiting
 * always returns cleanly to Home.
 */

export type DrillStage = "setup" | "warning" | "route" | "arrival";
export type DrillMode = "walk" | "drive";
export type DrillOrientation = "heading-up" | "north-up";

/** A place in the area the user can start a drill from (from the area catalog). */
export interface DrillPlace {
  id: string;
  name: string;
  coordinates: LngLat;
}

export interface DrillStart {
  kind: "current" | "place";
  label: string;
  coordinates: LngLat;
}

/** Compact unmistakable drill badge shown on every Practice screen. */
export const PRACTICE_DRILL_BANNER =
  '<div class="practice-drill-banner" role="status" data-practice-drill-banner><strong>PRACTICE</strong> — NOT A REAL ALERT</div>';

interface DrillState {
  stage: DrillStage;
  /** "current" when device location is inside the area, otherwise a place id. */
  startChoice: string;
  mode: DrillMode;
  orientation: DrillOrientation;
  followCamera: boolean;
  start?: DrillStart;
  route?: PracticeRouteView;
  stepIndex: number;
  busy: boolean;
  message?: string;
}

export interface PracticeDrillOptions {
  core: EvacCoreAdapter;
  /** The device location if it is inside the loaded area, otherwise undefined. */
  currentLocation: () => LngLat | undefined;
  /** Places in the loaded area that can be drill starting spots. */
  places: () => DrillPlace[];
  /** Area name for matching default start town, e.g. "Long Beach, Washington". */
  areaName: () => string;
  layers: () => Promise<MapLayerData>;
  /** Leave Practice and go back to normal Home. */
  exit: () => void;
  officialAlertActive: boolean;
}

export interface PracticeDrill {
  /** Markup for the current drill stage. */
  html(): string;
  /** Wire buttons and mount the drill map after the markup is in the page. */
  bind(root: HTMLElement): void;
  /** Drop the drill and its map (called when leaving Practice or destroying the app). */
  reset(): void;
}

function distanceText(meters: number): string {
  return formatDistance(Math.max(0, meters));
}

function modeLabel(mode: DrillMode): string {
  return mode === "drive" ? "Drive" : "Walk";
}

function turnGlyph(instruction: string): string {
  const s = instruction.toLowerCase();
  if (s.includes("u-turn")) return "↺";
  if (s.includes("left")) return "↰";
  if (s.includes("right")) return "↱";
  if (s.includes("arrive") || s.includes("reach")) return "⚑";
  return "↑";
}

/** Pick the default start spot: current location when inside bounds, else the town matching the area name, else first place. */
export function defaultDrillStartChoice(
  current: LngLat | undefined,
  places: readonly DrillPlace[],
  areaName: string,
): string {
  if (current) return "current";
  const areaPrefix = areaName.split(",")[0]?.trim().toLowerCase() ?? "";
  if (areaPrefix) {
    const matched = places.find((p) => p.name.trim().toLowerCase() === areaPrefix);
    if (matched) return matched.id;
  }
  return places[0]?.id ?? "fallback";
}

/** Interpolate the simulated user marker position along the route for the given step index. */
export function stepPositionAlongRoute(
  route: Pick<PracticeRouteView, "start" | "steps" | "geometry">,
  stepIndex: number,
): LngLat {
  const steps = route.steps;
  if (!steps.length) return route.start;
  const clamped = Math.max(0, Math.min(stepIndex, steps.length - 1));
  const stepLoc = steps[clamped]?.coordinates;
  if (stepLoc) return stepLoc;
  const geom = route.geometry;
  if (geom.length >= 2) {
    const frac = steps.length <= 1 ? 0 : clamped / (steps.length - 1);
    const idx = Math.min(geom.length - 1, Math.round(frac * (geom.length - 1)));
    return geom[idx];
  }
  return route.start;
}

export function createPracticeDrill(o: PracticeDrillOptions): PracticeDrill {
  let state: DrillState = fresh();
  let mapHandle: MapHandle | undefined;
  let marker: { setLngLat(p: [number, number]): unknown; remove(): unknown } | undefined;
  let version = 0;
  let fallbackPlace: LngLat | undefined;

  function fresh(): DrillState {
    const places = o.places();
    return {
      stage: "setup",
      startChoice: defaultDrillStartChoice(o.currentLocation(), places, o.areaName()),
      mode: "walk",
      orientation: "heading-up",
      followCamera: true,
      stepIndex: 0,
      busy: false,
    };
  }

  function destroyMap() {
    marker?.remove();
    marker = undefined;
    mapHandle?.destroy();
    mapHandle = undefined;
  }

  function resolveStart(): DrillStart | undefined {
    const current = o.currentLocation();
    const places = o.places();
    if (state.startChoice === "current" && current) {
      return { kind: "current", label: "My current location", coordinates: current };
    }
    const chosen = places.find((p) => p.id === state.startChoice) ?? places[0];
    if (chosen) return { kind: "place", label: chosen.name, coordinates: chosen.coordinates };
    if (current) return { kind: "current", label: "My current location", coordinates: current };
    if (fallbackPlace) {
      return { kind: "place", label: o.areaName() || "Area center", coordinates: fallbackPlace };
    }
    return undefined;
  }

  function routeViewFor(r: PracticeRouteView): RouteView {
    const mins = Math.max(1, r.minutes);
    return {
      destinationName: r.destinationName,
      placeName: o.areaName(),
      nextStep: r.steps[state.stepIndex] ?? r.steps[0] ?? { instruction: "Follow the evacuation route", distanceM: r.distanceM },
      steps: r.steps,
      walkMinutes: mins,
      walkMiles: r.miles,
      driveMinutes: mins,
      driveMiles: r.miles,
      usesTrail: false,
      notes: [],
      start: r.start,
      end: r.end,
      geometry: r.geometry,
      destinationInHazardZone: r.destinationInHazardZone,
      destinationId: r.destinationId,
      destinationCustom: r.destinationCustom,
    };
  }

  function remainingStats(r: PracticeRouteView): { distM: number; etaMin: number } {
    const remM = r.steps.slice(state.stepIndex).reduce((sum, s) => sum + Math.max(0, s.distanceM ?? 0), 0);
    const ratio = r.distanceM > 0 ? Math.min(1, remM / r.distanceM) : 0;
    const etaMin = Math.max(1, Math.round(r.minutes * ratio));
    return { distM: remM, etaMin };
  }

  function currentBearing(r: PracticeRouteView, pos: LngLat): number {
    return routeSegmentBearing(r.geometry, pos) ?? 0;
  }

  function applyPracticeCamera(animate: boolean) {
    const handle = mapHandle;
    const route = state.route;
    if (!handle || !route || route.noRoute) return;
    const pos = stepPositionAlongRoute(route, state.stepIndex);
    marker?.setLngLat([pos[0], pos[1]]);
    if (!state.followCamera) return;
    const headingUp = state.orientation === "heading-up";
    const bearing = headingUp ? currentBearing(route, pos) : 0;
    const pitch = headingUp ? NAV_HEADING_UP_PITCH_DEG : 0;
    const mapEl = document.querySelector<HTMLElement>("[data-drill-map]");
    const padding = navCarPadding(mapEl?.clientHeight ?? 460, headingUp);
    handle.setPadding?.(padding);
    handle.setCamera?.({
      center: [pos[0], pos[1]],
      zoom: NAV_FOLLOW_ZOOM,
      bearing,
      pitch,
      padding,
      duration: animate ? 380 : 0,
    });
  }

  async function mountDrillMap(root: HTMLElement): Promise<void> {
    const el = root.querySelector<HTMLElement>("[data-drill-map]");
    const route = state.route;
    if (!el || !route || route.noRoute) return;
    destroyMap();
    const mine = version;
    const layers = await o.layers();
    const custom = (await o.core.listPoints()).filter((p) => p.kind === "custom");
    if (mine !== version || !el.isConnected) return;
    const handle = await mountMap(el, routeViewFor(route), {
      layers,
      customPoints: customPointsGeoJson(custom),
    });
    if (mine !== version || !el.isConnected) {
      handle.destroy();
      return;
    }
    mapHandle = handle;
    handle.onReady?.((map, Marker) => {
      if (handle !== mapHandle) return;
      const pos = stepPositionAlongRoute(route, state.stepIndex);
      const dot = document.createElement("div");
      dot.className = "practice-drill-marker";
      dot.dataset.drillMarker = "1";
      dot.setAttribute("aria-label", "Practice position");
      marker = new Marker({ element: dot }).setLngLat([pos[0], pos[1]]).addTo(map);

      // Pause follow when the user manually pans or rotates the map, showing Re-center.
      map.on("dragstart", () => {
        if (state.followCamera) {
          state.followCamera = false;
          const btn = root.querySelector<HTMLElement>("[data-drill-recenter]");
          if (btn) btn.hidden = false;
        }
      });

      (map as { resize?: () => void }).resize?.();
      applyPracticeCamera(false);
    });
  }

  async function computeRoute(root: HTMLElement, mode: DrillMode): Promise<void> {
    const start = state.start ?? resolveStart();
    if (!start) {
      const pts = await o.core.listPoints();
      const firstCoord = pts.find((p) => p.location)?.location;
      if (firstCoord) fallbackPlace = firstCoord;
    }
    const resolved = state.start ?? resolveStart();
    if (!resolved) {
      state.message = "No starting location is available for this area.";
      rerender(root);
      return;
    }
    state.start = resolved;
    state.mode = mode;
    state.busy = true;
    state.message = undefined;
    rerender(root);

    const mine = version;
    try {
      if (!o.core.getPracticeRoute) throw new Error("Practice routing unavailable");
      const computed = await o.core.getPracticeRoute(resolved.coordinates, { mode });
      if (mine !== version) return;
      state.busy = false;
      state.route = computed;
      state.stepIndex = 0;
      state.orientation = "heading-up";
      state.followCamera = true;
      if (computed.noRoute) {
        state.message = "No practice route was found from this starting spot. Try another spot.";
      } else {
        state.stage = "route";
      }
      rerender(root);
    } catch {
      if (mine !== version) return;
      state.busy = false;
      state.message = "Could not build a practice route from this starting spot. Try another spot.";
      rerender(root);
    }
  }

  function renderTopBar(): string {
    return `<div class="practice-drill-top">
      <h1 class="practice-drill-title">Practice</h1>
      <button type="button" class="btn ghost practice-exit" data-drill-exit>Exit</button>
    </div>`;
  }

  function renderSetup(): string {
    const current = o.currentLocation();
    const places = o.places();
    const options: { value: string; label: string }[] = [];
    if (current) options.push({ value: "current", label: "My current location" });
    for (const p of places) options.push({ value: p.id, label: p.name });
    if (options.length === 0) options.push({ value: "fallback", label: o.areaName() || "Area center" });
    if (!options.some((opt) => opt.value === state.startChoice)) {
      state.startChoice = options[0].value;
    }

    const selectOptions = options
      .map(
        (opt) =>
          `<option value="${esc(opt.value)}"${opt.value === state.startChoice ? " selected" : ""}>${esc(opt.label)}</option>`,
      )
      .join("");

    return `${PRACTICE_DRILL_BANNER}
      ${renderTopBar()}
      <div class="practice-drill-body practice-setup-body">
        <p class="practice-lede">Try a practice drill. Not a real alert.</p>
        <div class="practice-control-card">
          <label class="practice-field-label" for="drill-start-select">Start from</label>
          <select id="drill-start-select" class="practice-select" data-drill-start-select>
            ${selectOptions}
          </select>
        </div>
        <div class="practice-control-card">
          <span class="practice-field-label">Travel mode</span>
          <div class="practice-seg" role="group" aria-label="Travel mode">
            <button type="button" class="practice-seg-btn${state.mode === "walk" ? " active" : ""}" data-drill-mode="walk" aria-pressed="${state.mode === "walk"}">Walk</button>
            <button type="button" class="practice-seg-btn${state.mode === "drive" ? " active" : ""}" data-drill-mode="drive" aria-pressed="${state.mode === "drive"}">Drive</button>
          </div>
        </div>
        ${state.message ? `<p class="practice-message" role="alert">${esc(state.message)}</p>` : ""}
      </div>
      <div class="practice-drill-footer">
        <button type="button" class="btn primary" data-drill-begin>Start practice</button>
      </div>`;
  }

  function renderWarning(): string {
    const startLabel = state.start?.label ?? resolveStart()?.label ?? o.areaName();
    return `${PRACTICE_DRILL_BANNER}
      ${renderTopBar()}
      <div class="practice-drill-body">
        <div class="practice-warning-card">
          <p class="practice-warning-kicker">PRACTICE WARNING</p>
          <h2 class="practice-warning-title">Tsunami Warning</h2>
          <p class="practice-warning-sub">This is what a real evacuation alert looks like.</p>
          <ul class="practice-actions-list">
            <li>Drop, Cover, and Hold On if the ground shakes.</li>
            <li>Move immediately to high ground or inland.</li>
            <li>Stay out of the hazard zone until officials give the all-clear.</li>
          </ul>
          <p class="practice-warning-meta">Starting from <strong>${esc(startLabel)}</strong> · ${modeLabel(state.mode)}</p>
        </div>
        ${state.message ? `<p class="practice-message" role="alert">${esc(state.message)}</p>` : ""}
      </div>
      <div class="practice-drill-footer">
        <button type="button" class="btn primary" data-drill-evacuate${state.busy ? " disabled" : ""}>${state.busy ? "Finding route…" : "Start evacuation"}</button>
      </div>`;
  }

  function renderRoute(): string {
    const route = state.route;
    if (!route || route.noRoute) {
      return `${PRACTICE_DRILL_BANNER}
        ${renderTopBar()}
        <div class="practice-drill-body">
          <p class="practice-message" role="alert">${esc(state.message ?? "No route found.")}</p>
        </div>
        <div class="practice-drill-footer">
          <button type="button" class="btn primary" data-drill-again>Try another spot</button>
        </div>`;
    }
    const steps = route.steps;
    const total = Math.max(1, steps.length);
    const idx = Math.max(0, Math.min(state.stepIndex, total - 1));
    const step = steps[idx];
    const instruction = step?.instruction ?? "Follow the evacuation route";
    const { distM, etaMin } = remainingStats(route);
    const isLast = idx >= total - 1;
    const orientLabel = state.orientation === "heading-up" ? "Heading up" : "North up";

    return `<div class="practice-route-shell">
      <div class="practice-drill-banner practice-drill-banner-inline" role="status" data-practice-drill-banner>
        <span><strong>PRACTICE</strong> — NOT A REAL ALERT</span>
        <button type="button" class="practice-banner-exit" data-drill-exit>Exit</button>
      </div>
      <div class="practice-turn-banner" data-drill-turn-banner>
        <div class="practice-turn-row">
          <span class="practice-turn-glyph" aria-hidden="true">${turnGlyph(instruction)}</span>
          <div class="practice-turn-text">
            <p class="practice-turn-instruction" data-drill-instruction>${esc(instruction)}</p>
            <p class="practice-turn-meta" data-drill-destination>
              Step ${idx + 1} of ${total} · ${modeLabel(state.mode)} ${etaMin} min · ${esc(distanceText(distM))} · To ${esc(route.destinationName)}
            </p>
          </div>
        </div>
        <div class="practice-route-mode-row">
          <div class="practice-seg practice-seg-compact" role="group" aria-label="Travel mode">
            <button type="button" class="practice-seg-btn${state.mode === "walk" ? " active" : ""}" data-drill-mode="walk" aria-pressed="${state.mode === "walk"}">Walk</button>
            <button type="button" class="practice-seg-btn${state.mode === "drive" ? " active" : ""}" data-drill-mode="drive" aria-pressed="${state.mode === "drive"}">Drive</button>
          </div>
        </div>
      </div>
      <div class="practice-live-map-wrap">
        <div class="practice-live-map" data-drill-map></div>
        <div class="practice-map-pills">
          <button type="button" class="practice-map-pill" data-drill-recenter${state.followCamera ? " hidden" : ""}>Re-center</button>
          <button type="button" class="practice-map-pill" data-drill-orientation aria-pressed="${state.orientation === "heading-up"}">${orientLabel}</button>
        </div>
      </div>
      <div class="practice-route-controls">
        <button type="button" class="btn ghost practice-ctrl-prev" data-drill-prev${idx === 0 ? " disabled" : ""}>Previous</button>
        <button type="button" class="btn primary practice-ctrl-next" data-drill-next>${isLast ? "Finish" : "Next turn"}</button>
        <button type="button" class="btn ghost practice-ctrl-finish" data-drill-finish>Finish</button>
      </div>
    </div>`;
  }

  function renderArrival(): string {
    const route = state.route;
    const dest = route?.destinationName ?? "high ground";
    const meta = route
      ? `${modeLabel(state.mode)} · ${distanceText(route.distanceM)} · ${Math.max(1, route.minutes)} min`
      : modeLabel(state.mode);
    return `${PRACTICE_DRILL_BANNER}
      ${renderTopBar()}
      <div class="practice-drill-body">
        <div class="practice-arrival-card">
          <p class="practice-arrival-kicker">ARRIVED SAFE</p>
          <h2 class="practice-arrival-title">You reached high ground</h2>
          <p class="practice-arrival-dest" data-drill-arrival-dest>${esc(dest)}</p>
          <p class="practice-arrival-meta">${esc(meta)}</p>
          <p class="practice-arrival-note">In a real emergency, stay on high ground until officials give the all-clear.</p>
        </div>
      </div>
      <div class="practice-drill-footer practice-arrival-actions">
        <button type="button" class="btn ghost" data-drill-again>Practice again</button>
        <button type="button" class="btn primary" data-drill-done>Done</button>
      </div>`;
  }

  function html(): string {
    if (o.officialAlertActive) {
      return `<section class="practice-drill" data-drill-stage="blocked">
        ${PRACTICE_DRILL_BANNER}
        ${renderTopBar()}
        <div class="practice-drill-body">
          <div class="practice-warning-card">
            <p class="practice-warning-kicker">OFFICIAL ALERT ACTIVE</p>
            <h2 class="practice-warning-title">Practice paused</h2>
            <p>Practice is not available while an official alert is active. Follow official instructions.</p>
          </div>
        </div>
        <div class="practice-drill-footer">
          <button type="button" class="btn primary" data-drill-exit>Back to Home</button>
        </div>
      </section>`;
    }
    const inner =
      state.stage === "setup"
        ? renderSetup()
        : state.stage === "warning"
          ? renderWarning()
          : state.stage === "route"
            ? renderRoute()
            : renderArrival();
    return `<section class="practice-drill" data-drill-stage="${state.stage}">${inner}</section>`;
  }

  function rerender(root: HTMLElement) {
    const keepMap = state.stage === "route" && !!mapHandle && !state.busy;
    if (!keepMap) destroyMap();
    root.innerHTML = html();
    bind(root);
  }

  function updateStepUiInPlace(root: HTMLElement) {
    const route = state.route;
    if (!route || route.noRoute) return;
    const total = Math.max(1, route.steps.length);
    const idx = Math.max(0, Math.min(state.stepIndex, total - 1));
    const step = route.steps[idx];
    const instruction = step?.instruction ?? "Follow the evacuation route";
    const { distM, etaMin } = remainingStats(route);
    const glyphEl = root.querySelector<HTMLElement>(".practice-turn-glyph");
    const instrEl = root.querySelector<HTMLElement>("[data-drill-instruction]");
    const metaEl = root.querySelector<HTMLElement>("[data-drill-destination]");
    const prevBtn = root.querySelector<HTMLButtonElement>("[data-drill-prev]");
    const nextBtn = root.querySelector<HTMLButtonElement>("[data-drill-next]");
    if (glyphEl) glyphEl.textContent = turnGlyph(instruction);
    if (instrEl) instrEl.textContent = instruction;
    if (metaEl) {
      metaEl.textContent = `Step ${idx + 1} of ${total} · ${modeLabel(state.mode)} ${etaMin} min · ${distanceText(distM)} · To ${route.destinationName}`;
    }
    if (prevBtn) prevBtn.disabled = idx === 0;
    if (nextBtn) nextBtn.textContent = idx >= total - 1 ? "Finish" : "Next turn";
    applyPracticeCamera(true);
  }

  function bind(root: HTMLElement) {
    root.querySelectorAll<HTMLButtonElement>("[data-drill-exit], [data-drill-done]").forEach((btn) => {
      btn.addEventListener("click", () => {
        reset();
        o.exit();
      });
    });

    const select = root.querySelector<HTMLSelectElement>("[data-drill-start-select]");
    if (select) {
      select.addEventListener("change", () => {
        state.startChoice = select.value;
        state.start = resolveStart();
      });
    }

    root.querySelectorAll<HTMLButtonElement>("[data-drill-mode]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const nextMode = (btn.dataset.drillMode === "drive" ? "drive" : "walk") as DrillMode;
        if (nextMode === state.mode) return;
        state.mode = nextMode;
        if (state.stage === "route") {
          void computeRoute(root, nextMode);
        } else {
          rerender(root);
        }
      });
    });

    root.querySelector<HTMLButtonElement>("[data-drill-begin]")?.addEventListener("click", () => {
      state.start = resolveStart();
      state.message = undefined;
      state.stage = "warning";
      rerender(root);
    });

    root.querySelector<HTMLButtonElement>("[data-drill-evacuate]")?.addEventListener("click", () => {
      void computeRoute(root, state.mode);
    });

    root.querySelector<HTMLButtonElement>("[data-drill-prev]")?.addEventListener("click", () => {
      if (state.stepIndex > 0) {
        state.stepIndex -= 1;
        state.followCamera = true;
        const recenterBtn = root.querySelector<HTMLElement>("[data-drill-recenter]");
        if (recenterBtn) recenterBtn.hidden = true;
        updateStepUiInPlace(root);
      }
    });

    root.querySelector<HTMLButtonElement>("[data-drill-next]")?.addEventListener("click", () => {
      const total = state.route?.steps.length ?? 0;
      if (state.stepIndex + 1 < total) {
        state.stepIndex += 1;
        state.followCamera = true;
        const recenterBtn = root.querySelector<HTMLElement>("[data-drill-recenter]");
        if (recenterBtn) recenterBtn.hidden = true;
        updateStepUiInPlace(root);
      } else {
        destroyMap();
        state.stage = "arrival";
        rerender(root);
      }
    });

    root.querySelector<HTMLButtonElement>("[data-drill-finish]")?.addEventListener("click", () => {
      destroyMap();
      state.stage = "arrival";
      rerender(root);
    });

    root.querySelector<HTMLButtonElement>("[data-drill-again]")?.addEventListener("click", () => {
      destroyMap();
      version += 1;
      state = fresh();
      rerender(root);
    });

    const orientBtn = root.querySelector<HTMLButtonElement>("[data-drill-orientation]");
    if (orientBtn) {
      orientBtn.addEventListener("click", () => {
        state.orientation = state.orientation === "heading-up" ? "north-up" : "heading-up";
        state.followCamera = true;
        orientBtn.textContent = state.orientation === "heading-up" ? "Heading up" : "North up";
        orientBtn.setAttribute("aria-pressed", String(state.orientation === "heading-up"));
        const recenterBtn = root.querySelector<HTMLElement>("[data-drill-recenter]");
        if (recenterBtn) recenterBtn.hidden = true;
        applyPracticeCamera(true);
      });
    }

    const recenterBtn = root.querySelector<HTMLButtonElement>("[data-drill-recenter]");
    if (recenterBtn) {
      recenterBtn.addEventListener("click", () => {
        state.followCamera = true;
        recenterBtn.hidden = true;
        applyPracticeCamera(true);
      });
    }

    if (state.stage === "route" && state.route && !state.route.noRoute) {
      void mountDrillMap(root);
    }
  }

  function reset() {
    version += 1;
    destroyMap();
    state = fresh();
  }

  return { html, bind, reset };
}
