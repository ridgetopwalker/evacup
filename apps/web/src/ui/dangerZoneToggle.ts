import { t } from "../i18n/en";
import { loadDangerZoneShown, saveDangerZoneShown } from "../map/dangerZone";
import type { MapHandle } from "./map";

type ZoneHandle = Pick<MapHandle, "setDangerZoneShown">;

const handles = new Set<ZoneHandle>();

function label(btn: HTMLElement, shown: boolean): void {
  const text = shown ? t("hideDangerZone") : t("showDangerZone");
  btn.textContent = text;
  btn.setAttribute("aria-pressed", shown ? "true" : "false");
}

/** Sync every corner toggle on the page with the stored choice. */
export function syncDangerZoneToggles(root: ParentNode = document): void {
  const shown = loadDangerZoneShown();
  root.querySelectorAll<HTMLElement>("[data-danger-zone-toggle]").forEach((btn) => label(btn, shown));
}

/** Track a mounted map so the corner toggle can change its zone layers. */
export function registerDangerZoneMap(handle: ZoneHandle): void {
  handles.add(handle);
  handle.setDangerZoneShown?.(loadDangerZoneShown());
}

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
