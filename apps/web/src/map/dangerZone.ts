import { browserStore, type KeyValueStore } from "../adapter/storage";

/**
 * Sean 2026-12-04 1:34 PM PT: hazard zone overlay hidden initially, shown with a
 * corner "Show danger zone" button. The choice lives only in this browser
 * (localStorage). Display only: zone data and in-zone logic are unchanged.
 */
export const DANGER_ZONE_PREF_KEY = "evacup.map.dangerZone.v1";

/** Fill opacity while the danger zone is shown (lighter so streets still read). */
export const DANGER_ZONE_FILL_OPACITY = 0.2;

/** Light green tint on DOGAMI "Outside Hazard Area" polygons while the danger zone is shown. */
export const DANGER_ZONE_OUTSIDE_OPACITY = 0.2;

export const DANGER_ZONE_LAYER_IDS = ["zones-outside-fill", "zones-fill", "zones-line"] as const;

export function loadDangerZoneShown(store: KeyValueStore = browserStore()): boolean {
  try {
    return store.get(DANGER_ZONE_PREF_KEY) === "shown";
  } catch {
    return false;
  }
}

export function saveDangerZoneShown(shown: boolean, store: KeyValueStore = browserStore()): void {
  try {
    store.set(DANGER_ZONE_PREF_KEY, shown ? "shown" : "hidden");
  } catch {
    // Restricted storage: the choice lasts for this page only.
  }
}

type ZoneMap = {
  getLayer: (id: string) => unknown;
  setLayoutProperty: (id: string, name: "visibility", value: "visible" | "none") => unknown;
};

export function applyDangerZoneVisibility(map: ZoneMap, shown: boolean): void {
  for (const id of DANGER_ZONE_LAYER_IDS) {
    if (!map.getLayer(id)) continue;
    map.setLayoutProperty(id, "visibility", shown ? "visible" : "none");
  }
}
