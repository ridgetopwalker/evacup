import { t } from "../i18n/en";
import type { AreaSemanticsPresentation } from "../area/areaRegistry";
import { loadDangerZoneShown, saveDangerZoneShown } from "../map/dangerZone";
import { esc } from "./html";
import type { MapHandle } from "./map";

// The only part of a map that this module needs: a way to show or hide its hazard zone layers.
type ZoneHandle = Pick<MapHandle, "setDangerZoneShown">;

// Maps that are mounted right now. A toggle tap updates all of them, since the route map,
// the Home card and the point mini-map can be on screen together.
const handles = new Set<ZoneHandle>();

// Shared opening <svg> tag for the two eye icons below (20px, drawn with the current text colour).
const SVG_OPEN =
  '<svg class="dz-icon" viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">';
/** Eye: zone is hidden, tap to show. */
export const EYE_ICON = `${SVG_OPEN}<path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7S1 12 1 12z"/><circle cx="12" cy="12" r="3"/></svg>`;
/** Eye with slash: zone is shown, tap to hide. */
export const EYE_SLASH_ICON = `${SVG_OPEN}<path d="M17.94 17.94A10.07 10.07 0 0 1 12 19c-7 0-11-7-11-7a18.45 18.45 0 0 1 5.06-5.94"/><path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19"/><path d="M14.12 14.12a3 3 0 1 1-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/></svg>`;

/** Legend shown with the zone overlay (hidden while the zone is hidden). */
export function dangerZoneLegendHtml(compact = false, semantics?: AreaSemanticsPresentation): string {
  const hazardLabel = semantics ? semantics.zoneLabel : t("zoneLegendHazard");
  const showOutside = semantics ? semantics.showOutsideHazardGreenTint : true;
  const outsideRow = showOutside
    ? `<span class="zl-row"><span class="zl-swatch zl-outside" aria-hidden="true"></span>${esc(t("zoneLegendOutside"))}</span>`
    : "";
  return `<div class="zone-legend${compact ? " compact" : ""}" data-zone-legend${
    semantics ? ` data-zone-semantics="${esc(semantics.zoneSemantics)}"` : ""
  } hidden><span class="zl-row"><span class="zl-swatch zl-hazard" aria-hidden="true"></span>${esc(hazardLabel)}</span>${outsideRow}<span class="zl-row"><span class="zl-swatch zl-point" aria-hidden="true"></span>${esc(t("officialSafePoint"))}</span></div>`;
}

/** Small round icon button content plus accessible name (aria-label + title). */
export function dangerZoneToggleInner(shown: boolean): string {
  return `<span class="dz-face">${shown ? EYE_SLASH_ICON : EYE_ICON}</span>`;
}

// Redraw one toggle button for the current state: icon, accessible name and tooltip say what
// a tap will do next ("Hide danger zone" while shown), and aria-pressed says whether it is shown.
function label(btn: HTMLElement, shown: boolean): void {
  const text = shown ? t("hideDangerZone") : t("showDangerZone");
  btn.innerHTML = dangerZoneToggleInner(shown);
  btn.setAttribute("aria-label", text);
  btn.setAttribute("title", text);
  btn.setAttribute("aria-pressed", shown ? "true" : "false");
}

/** Sync every corner toggle on the page with the stored choice. */
export function syncDangerZoneToggles(root: ParentNode = document): void {
  const shown = loadDangerZoneShown();
  root.querySelectorAll<HTMLElement>("[data-danger-zone-toggle]").forEach((btn) => label(btn, shown));
  root.querySelectorAll<HTMLElement>("[data-zone-legend]").forEach((el) => {
    el.hidden = !shown;
  });
}

/** Track a mounted map so the corner toggle can change its zone layers. */
export function registerDangerZoneMap(handle: ZoneHandle): void {
  handles.add(handle);
  handle.setDangerZoneShown?.(loadDangerZoneShown());
}

/** Stop tracking a map that has been removed, so later taps do not touch it. */
export function unregisterDangerZoneMap(handle: ZoneHandle): void {
  handles.delete(handle);
}

/**
 * One delegated listener for all corner toggles (route map, Home card, point
 * mini-map). Saves the choice in localStorage only and updates every live map.
 */
export function bindDangerZoneToggles(root: HTMLElement): void {
  if (root.dataset.dangerZoneBound === "1") return;
  root.dataset.dangerZoneBound = "1";
  root.addEventListener("click", (event) => {
    const target = event.target as HTMLElement | null;
    const btn = target?.closest<HTMLElement>("[data-danger-zone-toggle]");
    if (!btn) return;
    event.preventDefault();
    event.stopPropagation();
    const next = !loadDangerZoneShown();
    saveDangerZoneShown(next);
    for (const h of handles) h.setDangerZoneShown?.(next);
    syncDangerZoneToggles(root);
  });
}
