import { browserStore, readJson, type KeyValueStore } from "../adapter/storage";
import { DEFAULT_LAYER_VISIBILITY, enforceMustKeep, parseLayerVisibility, setLayerVisible, type LayerVisibility, type MapLayerId } from "./layers";

/** Layer toggle choices live only in this browser (localStorage). Nothing is sent to a server. */
export const LAYER_PREFS_KEY = "evacup.map.layers.v1";

export function loadLayerVisibility(store: KeyValueStore = browserStore()): LayerVisibility {
  return parseLayerVisibility(readJson(store, LAYER_PREFS_KEY));
}

export function saveLayerVisibility(visibility: LayerVisibility, store: KeyValueStore = browserStore()): LayerVisibility {
  const safe = enforceMustKeep(visibility);
  store.set(LAYER_PREFS_KEY, JSON.stringify(safe));
  return safe;
}

export function toggleLayer(id: MapLayerId, store: KeyValueStore = browserStore()): LayerVisibility {
  const current = loadLayerVisibility(store);
  return saveLayerVisibility(setLayerVisible(current, id, !current[id]), store);
}

export function resetLayerVisibility(): LayerVisibility {
  return { ...DEFAULT_LAYER_VISIBILITY };
}
