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

// Map layer IDs that make up the hazard zone overlay (outside tint, fill, outline). The
// toggle shows or hides exactly these.
export const DANGER_ZONE_LAYER_IDS = ["zones-outside-fill", "zones-fill", "zones-line"] as const;

/** True only if the saved value is "shown"; the default (nothing saved, or storage blocked) is hidden. */
export function loadDangerZoneShown(store: KeyValueStore = browserStore()): boolean {
  try {
    return store.get(DANGER_ZONE_PREF_KEY) === "shown";
  } catch {
    return false;
  }
}

/** Save the choice. Storage errors are swallowed, so the choice then lasts only for this page. */
export function saveDangerZoneShown(shown: boolean, store: KeyValueStore = browserStore()): void {
  try {
    store.set(DANGER_ZONE_PREF_KEY, shown ? "shown" : "hidden");
  } catch {
    // Restricted storage: the choice lasts for this page only.
  }
}

// The two MapLibre map methods used here, so tests can pass a small stand-in object.
type ZoneMap = {
  getLayer: (id: string) => unknown;
  setLayoutProperty: (id: string, name: "visibility", value: "visible" | "none") => unknown;
};

/** Show or hide each zone layer that exists on the map; layers not added yet are skipped. */
export function applyDangerZoneVisibility(map: ZoneMap, shown: boolean): void {
  for (const id of DANGER_ZONE_LAYER_IDS) {
    if (!map.getLayer(id)) continue;
    map.setLayoutProperty(id, "visibility", shown ? "visible" : "none");
  }
}
