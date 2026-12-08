import { browserStore, readJson, type KeyValueStore } from "../adapter/storage";
import { DEFAULT_LAYER_VISIBILITY, enforceMustKeep, parseLayerVisibility, setLayerVisible, type LayerVisibility, type MapLayerId } from "./layers";

/** Layer toggle choices live only in this browser (localStorage). Nothing is sent to a server. */
export const LAYER_PREFS_KEY = "evacup.map.layers.v1";

/** Read the saved layer choices. Missing or invalid data gives the defaults; must-keep layers are always on. */
export function loadLayerVisibility(store: KeyValueStore = browserStore()): LayerVisibility {
  return parseLayerVisibility(readJson(store, LAYER_PREFS_KEY));
}

/** Save the choices (after forcing must-keep layers on) and return what was actually saved. */
export function saveLayerVisibility(visibility: LayerVisibility, store: KeyValueStore = browserStore()): LayerVisibility {
  const safe = enforceMustKeep(visibility);
  store.set(LAYER_PREFS_KEY, JSON.stringify(safe));
  return safe;
}

/** Flip one layer and save. A must-keep layer stays on, so toggling it changes nothing. */
export function toggleLayer(id: MapLayerId, store: KeyValueStore = browserStore()): LayerVisibility {
  const current = loadLayerVisibility(store);
  return saveLayerVisibility(setLayerVisible(current, id, !current[id]), store);
}

/** The default choices. This only returns them; it does not clear anything that was saved. */
export function resetLayerVisibility(): LayerVisibility {
  return { ...DEFAULT_LAYER_VISIBILITY };
}
