import { esc } from "../ui/html";
import type { EvacPoint, GeoJsonFeatureCollection, LngLat } from "../adapter/types";
import { attachLongPress, type LongPressPoint } from "./longPress";
import { checkDangerZone, dangerZoneLabel, type DangerZoneCheck } from "./customPointZone";
import type { DangerZoneReason } from "./customPointFlow";
import {
  DANGER_ZONE_REASONS,
  DEFAULT_CUSTOM_NAME,
  idleFlow,
  isDangerZoneReason,
  reduceFlow,
  type FlowEvent,
  type FlowState,
} from "./customPointFlow";

/**
 * Map long-press custom evacuation points: the menu, the crosshair fine-tuning, the save
 * confirmations and the manage (rename / remove) controls for a saved custom point.
 *
 * Why: Sean asked that a long press on the map offers to set a custom evacuation point, saved
 * directly when the spot is outside the danger zone but only after two separate confirmations
 * when it is inside one. He also asked to let people fine-tune the spot by moving and zooming the
 * map under a crosshair fixed in the centre.
 *
 * Everything is stored only in this browser through the existing custom-points storage.
 */

/** What the screen needs from the mounted map. */
export interface CustomPointMapApi {
  unproject: (x: number, y: number) => LngLat | undefined;
  /** Map coordinate under the middle of the visible map. */
  centerLngLat: () => LngLat | undefined;
  /** Centre the map on a spot with no padding, keeping the current zoom. */
  centerOn: (location: LngLat) => void;
  /** Calls back whenever the map moves or zooms. Returns an unsubscribe function. */
  onMove: (cb: () => void) => () => void;
}

export interface CustomPointDeps {
  host: HTMLElement;
  mapEl: HTMLElement;
  api: CustomPointMapApi;
  zones: GeoJsonFeatureCollection | undefined;
  savePoint: (name: string, location: LngLat, reason?: DangerZoneReason) => Promise<EvacPoint>;
  renamePoint?: (id: string, name: string) => Promise<void>;
  removePoint?: (id: string) => Promise<void>;
  /** Re-render the Map screen after a change (shows the new marker and card state). */
  refresh: () => Promise<void>;
  closeCards: () => void;
}

export const customPointCopy = {
  menuTitle: "Custom evacuation point",
  nameLabel: "Name",
  setHere: "Set as evacuation point",
  adjust: "Adjust location with crosshair",
  cancel: "Cancel",
  outside: "Outside the mapped tsunami hazard zones.",
  unknown: "Tsunami zone data is not available here, so this spot is treated with care.",
  confirmTitle: "Save this evacuation point?",
  warn1Title: "Double-check: inside a tsunami hazard zone",
  warn1Body: "This location is inside a tsunami hazard zone. Are you sure you want to place an evacuation point here?",
  continueAnyway: "Continue anyway",
  warn2Title: "Final check (2 of 2)",
  warn2Body:
    "Saving an evacuation point inside a tsunami danger zone could lead you into danger during an evacuation. Save anyway?",
  saveAnyway: "Yes, save in danger zone",
  reasonLabel: "Why are you saving a point here?",
  reasonPlaceholder: "Select a reason…",
  reasonHint: "Choose a reason to enable saving.",
  save: "Save point",
  adjustTitle: "Move or zoom the map to line up the crosshair",
  adjustSet: "Set here",
  edit: "Edit",
  rename: "Rename",
  remove: "Remove",
  removeConfirm: "Remove this custom point from this device?",
  removeYes: "Yes, remove",
  saveName: "Save name",
  dangerBadge: "Inside a tsunami hazard zone",
};

function coordsText(p: LngLat): string {
  return `${p[1].toFixed(5)}, ${p[0].toFixed(5)}`;
}

function statusHtml(check: DangerZoneCheck | null, attr = "data-cp-status"): string {
  if (!check || check.status === "unknown") {
    return `<p class="cp-status cp-unknown" ${attr}>${esc(customPointCopy.unknown)}</p>`;
  }
  if (check.status === "outside") {
    return `<p class="cp-status cp-safe" ${attr}>✓ ${esc(customPointCopy.outside)}</p>`;
  }
  return `<p class="cp-status cp-danger" ${attr}>⚠ Inside ${esc(dangerZoneLabel(check))}.</p>`;
}

export function customPointsGeoJson(points: readonly EvacPoint[]): GeoJsonFeatureCollection {
  return {
    type: "FeatureCollection",
    features: points
      .filter((p) => p.kind === "custom" && p.location)
      .map((p) => ({
        type: "Feature" as const,
        // inZone lets the map draw a danger-zone custom point in a warning colour.
        properties: { id: p.id, name: p.name, inZone: p.inZone === true },
        geometry: { type: "Point" as const, coordinates: [p.location![0], p.location![1]] },
      })),
  };
}

export function attachCustomPoints(deps: CustomPointDeps): { destroy: () => void; openManage: (p: EvacPoint) => void } {
  const { host } = deps;
  let state: FlowState = idleFlow;
  let detachMove: (() => void) | undefined;

  const removePanel = () => {
    host
      .querySelectorAll("[data-cp-panel],[data-cp-crosshair],[data-cp-adjust-bar]")
      .forEach((n) => n.remove());
    host.classList.remove("cp-adjusting");
    if (detachMove) {
      detachMove();
      detachMove = undefined;
    }
  };

  const panel = () => host.querySelector<HTMLElement>("[data-cp-panel]");

  let openedAt = 0;
  const dispatch = (event: FlowEvent) => {
    if (event.type === "open") openedAt = Date.now();
    // Keep whatever the user typed in the name box before changing steps.
    const typed = panel()?.querySelector<HTMLInputElement>("[data-cp-name]")?.value;
    if (typed !== undefined && state.step === "menu") state = { ...state, name: typed };
    const result = reduceFlow(state, event);
    state = result.state;
    if (result.save) {
      void doSave(result.save.name, result.save.location, result.save.reason);
      return;
    }
    render();
  };

  const doSave = async (name: string, location: LngLat, reason?: DangerZoneReason) => {
    removePanel();
    try {
      await deps.savePoint(name, location, reason);
    } finally {
      state = idleFlow;
      await deps.refresh();
    }
  };

  function render(): void {
    removePanel();
    if (state.step === "idle" || state.step === "saved" || !state.location) return;
    if (state.step === "adjust") {
      renderAdjust();
      return;
    }
    const loc = state.location;
    let body = "";
    if (state.step === "menu") {
      body = `<h2 class="cp-title" id="cp-title">${esc(customPointCopy.menuTitle)}</h2>
        <p class="cp-coords" data-cp-coords>${esc(coordsText(loc))}</p>
        ${statusHtml(state.check)}
        <label class="cp-label" for="cp-name">${esc(customPointCopy.nameLabel)}</label>
        <input class="cp-input" id="cp-name" data-cp-name maxlength="80" autocomplete="off" value="${esc(state.name)}" />
        <button type="button" class="btn primary cp-btn" data-cp-proceed>${esc(customPointCopy.setHere)}</button>
        <button type="button" class="btn cp-btn" data-cp-adjust>${esc(customPointCopy.adjust)}</button>
        <button type="button" class="btn ghost cp-btn" data-cp-cancel>${esc(customPointCopy.cancel)}</button>`;
    } else if (state.step === "confirm") {
      body = `<h2 class="cp-title" id="cp-title">${esc(customPointCopy.confirmTitle)}</h2>
        <p class="cp-name-line" data-cp-chosen-name>${esc(state.name.trim() || DEFAULT_CUSTOM_NAME)}</p>
        <p class="cp-coords">${esc(coordsText(loc))}</p>
        ${statusHtml(state.check)}
        <button type="button" class="btn primary cp-btn" data-cp-continue>${esc(customPointCopy.save)}</button>
        <button type="button" class="btn ghost cp-btn" data-cp-cancel>${esc(customPointCopy.cancel)}</button>`;
    } else if (state.step === "warn1") {
      body = `<h2 class="cp-title cp-warn" id="cp-title">⚠ ${esc(customPointCopy.warn1Title)}</h2>
        <p class="cp-coords">${esc(coordsText(loc))}</p>
        <p class="cp-text">${esc(customPointCopy.warn1Body)}</p>
        ${statusHtml(state.check)}
        <button type="button" class="btn ghost cp-btn" data-cp-cancel>${esc(customPointCopy.cancel)}</button>
        <button type="button" class="btn cp-btn cp-danger-btn" data-cp-continue>${esc(customPointCopy.continueAnyway)}</button>`;
    } else if (state.step === "warn2") {
      body = `<h2 class="cp-title cp-warn" id="cp-title">⚠ ${esc(customPointCopy.warn2Title)}</h2>
        <p class="cp-text">${esc(customPointCopy.warn2Body)}</p>
        ${statusHtml(state.check)}
        <label class="cp-label" for="cp-reason">${esc(customPointCopy.reasonLabel)}</label>
        <select class="cp-input cp-reason" id="cp-reason" data-cp-reason>
          <option value=""${state.reason ? "" : " selected"}>${esc(customPointCopy.reasonPlaceholder)}</option>
          ${DANGER_ZONE_REASONS.map(
            (r) => `<option value="${r.value}"${state.reason === r.value ? " selected" : ""}>${esc(r.label)}</option>`,
          ).join("")}
        </select>
        ${state.reason ? "" : `<p class="cp-reason-hint" data-cp-reason-hint>${esc(customPointCopy.reasonHint)}</p>`}
        <button type="button" class="btn ghost cp-btn" data-cp-cancel>${esc(customPointCopy.cancel)}</button>
        <button type="button" class="btn cp-btn cp-danger-btn" data-cp-save-anyway${state.reason ? "" : ' disabled aria-disabled="true"'}>${esc(
          customPointCopy.saveAnyway,
        )}</button>`;
    }
    host.insertAdjacentHTML(
      "beforeend",
      `<div class="cp-backdrop" data-cp-panel data-cp-step="${state.step}"><section class="cp-sheet" role="dialog" aria-modal="true" aria-labelledby="cp-title" data-lp-ignore>${body}</section></div>`,
    );
    const p = panel();
    if (!p) return;
    // Tapping the dimmed map area outside the sheet cancels, like Cancel.
    p.addEventListener("click", (e) => {
      if (e.target !== p) return;
      // Lifting the finger after the long press sends a click to whatever is now under it, which is
      // this backdrop. Ignore backdrop taps for a moment after the menu opens so it does not close itself.
      if (Date.now() - openedAt < 700) return;
      dispatch({ type: "cancel" });
    });
    p.querySelector("[data-cp-proceed]")?.addEventListener("click", () => dispatch({ type: "proceed" }));
    p.querySelector("[data-cp-adjust]")?.addEventListener("click", () => dispatch({ type: "adjust" }));
    p.querySelector("[data-cp-continue]")?.addEventListener("click", () => dispatch({ type: "continueAnyway" }));
    p.querySelector("[data-cp-save-anyway]")?.addEventListener("click", () => dispatch({ type: "saveAnyway" }));
    p.querySelector<HTMLSelectElement>("[data-cp-reason]")?.addEventListener("change", (e) => {
      const value = (e.target as HTMLSelectElement).value;
      dispatch({ type: "reason", reason: isDangerZoneReason(value) ? value : null });
    });
    p.querySelectorAll("[data-cp-cancel]").forEach((b) => b.addEventListener("click", () => dispatch({ type: "cancel" })));
    // Focus the main action in the menu, but Cancel on any warning so a stray tap cannot confirm danger.
    const focusTarget = p.querySelector<HTMLElement>(state.step === "menu" ? "[data-cp-proceed]" : "[data-cp-cancel]");
    focusTarget?.focus({ preventScroll: true });
  }

  function renderAdjust(): void {
    const loc = state.location!;
    // Centre the map on the pressed spot so the crosshair starts exactly where the user pressed.
    if (!state.adjusted) deps.api.centerOn(loc);
    host.classList.add("cp-adjusting");
    // The crosshair ignores pointer events, so panning, pinching and wheel zoom reach the map below.
    host.insertAdjacentHTML(
      "beforeend",
      `<div class="cp-crosshair" data-cp-crosshair aria-hidden="true"><svg viewBox="0 0 64 64" width="64" height="64"><circle cx="32" cy="32" r="15" fill="none" stroke="#ffffff" stroke-width="6"/><circle cx="32" cy="32" r="15" fill="none" stroke="#0b2c4b" stroke-width="3"/><path d="M32 2v18M32 44v18M2 32h18M44 32h18" stroke="#ffffff" stroke-width="7" stroke-linecap="round"/><path d="M32 2v18M32 44v18M2 32h18M44 32h18" stroke="#c1121f" stroke-width="3" stroke-linecap="round"/><circle cx="32" cy="32" r="2.5" fill="#c1121f"/></svg></div>
      <div class="cp-adjust-bar" data-cp-adjust-bar role="region" aria-label="${esc(customPointCopy.adjustTitle)}" data-lp-ignore>
        <p class="cp-adjust-hint">${esc(customPointCopy.adjustTitle)}</p>
        <div class="cp-live" data-cp-live>${statusHtml(state.check, "data-cp-live-status")}<span class="cp-coords" data-cp-live-coords>${esc(coordsText(loc))}</span></div>
        <div class="cp-adjust-actions"><button type="button" class="btn ghost cp-btn" data-cp-cancel>${esc(customPointCopy.cancel)}</button><button type="button" class="btn primary cp-btn" data-cp-set-here>${esc(customPointCopy.adjustSet)}</button></div>
      </div>`,
    );
    const bar = host.querySelector<HTMLElement>("[data-cp-adjust-bar]");
    bar?.querySelector("[data-cp-cancel]")?.addEventListener("click", () => dispatch({ type: "cancel" }));
    bar?.querySelector("[data-cp-set-here]")?.addEventListener("click", () => {
      updateLive();
      dispatch({ type: "setHere" });
    });
    function updateLive() {
      const c = deps.api.centerLngLat();
      if (!c || state.step !== "adjust") return;
      const check = checkDangerZone(c, deps.zones);
      state = reduceFlow(state, { type: "moved", location: c, check }).state;
      const live = host.querySelector<HTMLElement>("[data-cp-live]");
      if (live) {
        live.innerHTML = `${statusHtml(state.check, "data-cp-live-status")}<span class="cp-coords" data-cp-live-coords>${esc(coordsText(c))}</span>`;
      }
    }
    detachMove = deps.api.onMove(updateLive);
    updateLive();
  }

  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape" && state.step !== "idle") dispatch({ type: "cancel" });
  };
  host.addEventListener("keydown", onKey);

  const openAt = (p: LongPressPoint) => {
    deps.closeCards();
    host.querySelectorAll("[data-cp-manage-host]").forEach((n) => n.remove());
    dispatch({ type: "open", location: p.lngLat, check: checkDangerZone(p.lngLat, deps.zones) });
  };

  const detachLongPress = attachLongPress(deps.mapEl, {
    toLngLat: (x, y) => deps.api.unproject(x, y),
    onLongPress: openAt,
    rightClickOpens: true,
  });

  /**
   * Adds the danger badge and a small Edit button to a saved custom point's card.
   * Sean (Dec 21, 2026) asked for a small Edit button instead of long-pressing point info to edit;
   * tapping Edit reveals the existing Rename / Remove controls for that point.
   */
  const openManage = (p: EvacPoint) => {
    if (p.kind !== "custom") return;
    const card = host.querySelector<HTMLElement>("[data-map-point-card]");
    if (!card || card.dataset.pointId !== p.id) return;
    card.querySelectorAll("[data-cp-manage]").forEach((n) => n.remove());
    const badge =
      p.inZone === true
        ? `<p class="cp-status cp-danger cp-badge" data-cp-danger-badge>⚠ ${esc(customPointCopy.dangerBadge)}</p>`
        : "";
    card.insertAdjacentHTML(
      "beforeend",
      `<div class="cp-manage" data-cp-manage>${badge}<div class="cp-edit-row"><button type="button" class="cp-edit-btn" data-cp-edit aria-expanded="false" aria-label="${esc(
        customPointCopy.edit,
      )} ${esc(p.name)}">${esc(customPointCopy.edit)}</button></div><div data-cp-edit-panel hidden><div class="cp-manage-actions"><button type="button" class="btn ghost cp-btn" data-cp-rename>${esc(
        customPointCopy.rename,
      )}</button><button type="button" class="btn ghost cp-btn cp-danger-btn" data-cp-remove>${esc(customPointCopy.remove)}</button></div><div data-cp-manage-extra></div></div></div>`,
    );
    const panel = card.querySelector<HTMLElement>("[data-cp-edit-panel]")!;
    const editBtn = card.querySelector<HTMLButtonElement>("[data-cp-edit]")!;
    editBtn.addEventListener("click", () => {
      const opening = panel.hidden;
      panel.hidden = !opening;
      editBtn.setAttribute("aria-expanded", String(opening));
      if (!opening) panel.querySelector<HTMLElement>("[data-cp-manage-extra]")!.innerHTML = "";
      else panel.querySelector<HTMLElement>("[data-cp-rename]")?.focus();
    });
    const extra = card.querySelector<HTMLElement>("[data-cp-manage-extra]")!;
    card.querySelector("[data-cp-rename]")?.addEventListener("click", () => {
      extra.innerHTML = `<label class="cp-label" for="cp-rename-input">${esc(customPointCopy.nameLabel)}</label><input class="cp-input" id="cp-rename-input" data-cp-rename-input maxlength="80" autocomplete="off" value="${esc(
        p.name,
      )}" /><div class="cp-manage-actions"><button type="button" class="btn primary cp-btn" data-cp-rename-save>${esc(
        customPointCopy.saveName,
      )}</button><button type="button" class="btn ghost cp-btn" data-cp-manage-cancel>${esc(customPointCopy.cancel)}</button></div>`;
      extra.querySelector<HTMLInputElement>("[data-cp-rename-input]")?.focus();
      extra.querySelector("[data-cp-rename-save]")?.addEventListener("click", () => {
        const name = extra.querySelector<HTMLInputElement>("[data-cp-rename-input]")?.value.trim() ?? "";
        if (!name || !deps.renamePoint) return;
        void deps.renamePoint(p.id, name).then(() => deps.refresh());
      });
      extra.querySelector("[data-cp-manage-cancel]")?.addEventListener("click", () => (extra.innerHTML = ""));
    });
    card.querySelector("[data-cp-remove]")?.addEventListener("click", () => {
      extra.innerHTML = `<p class="cp-text">${esc(customPointCopy.removeConfirm)}</p><div class="cp-manage-actions"><button type="button" class="btn cp-btn cp-danger-btn" data-cp-remove-yes>${esc(
        customPointCopy.removeYes,
      )}</button><button type="button" class="btn ghost cp-btn" data-cp-manage-cancel>${esc(customPointCopy.cancel)}</button></div>`;
      extra.querySelector("[data-cp-remove-yes]")?.addEventListener("click", () => {
        if (!deps.removePoint) return;
        void deps.removePoint(p.id).then(() => deps.refresh());
      });
      extra.querySelector("[data-cp-manage-cancel]")?.addEventListener("click", () => (extra.innerHTML = ""));
    });
  };

  return {
    openManage,
    destroy: () => {
      detachLongPress();
      removePanel();
      host.removeEventListener("keydown", onKey);
    },
  };
}
