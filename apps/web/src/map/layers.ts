import { t } from "../i18n/en";

/**
 * UI layer model from M1 plan §4.2.
 * STUB: T2 relevance filter is not in @evacup/core yet. These classes follow the
 * approved must-keep list and are enforced in the UI until core owns the policy.
 */
export type RelevanceClass = "S" | "H";

export type MapLayerId = "base" | "topo" | "zones" | "safe-points" | "route";

export interface MapLayerDef {
  id: MapLayerId;
  relevance: RelevanceClass;
  /** S / must-keep layers can never be toggled off or hidden. */
  locked: boolean;
  label: string;
}

export const MAP_LAYERS: readonly MapLayerDef[] = [
  { id: "base", relevance: "S", locked: true, label: t("layerBase") },
  { id: "topo", relevance: "H", locked: false, label: t("layerTopo") },
  { id: "zones", relevance: "S", locked: true, label: t("layerZones") },
  // Lawyer 2026-12-04 1:14 PM PT: label is "Evacuation points" and this layer may hold
// ONLY official assembly areas. Custom points are not built yet. When they are, split
// this into "Assembly areas" and "My points". A custom point must never sit under an
// "evacuation" label.
    { id: "safe-points", relevance: "S", locked: true, label: t("layerSafePoints") },
  { id: "route", relevance: "S", locked: true, label: t("layerRoute") },
];

export type LayerVisibility = Record<MapLayerId, boolean>;

// Every layer starts on. (The hazard zone overlay has its own saved choice; see dangerZone.ts.)
export const DEFAULT_LAYER_VISIBILITY: LayerVisibility = {
  base: true,
  topo: true,
  zones: true,
  "safe-points": true,
  route: true,
};

/** Look up a layer definition; throws for an ID that is not in MAP_LAYERS. */
export function layerDef(id: MapLayerId): MapLayerDef {
  const found = MAP_LAYERS.find((layer) => layer.id === id);
  if (!found) throw new Error("unknown layer " + id);
  return found;
}

/** Apply a toggle. Locked (must-keep) layers stay visible. */
export function setLayerVisible(current: LayerVisibility, id: MapLayerId, visible: boolean): LayerVisibility {
  const next = { ...current };
  if (layerDef(id).locked) {
    next[id] = true;
    return next;
  }
  next[id] = visible;
  return next;
}

/** Force every must-keep layer on, even if stored preferences say otherwise. */
export function enforceMustKeep(current: Partial<LayerVisibility> | null | undefined): LayerVisibility {
  const next: LayerVisibility = { ...DEFAULT_LAYER_VISIBILITY, ...(current ?? {}) };
  for (const layer of MAP_LAYERS) {
    if (layer.locked) next[layer.id] = true;
  }
  return next;
}

/** Turn stored JSON into layer choices: non-boolean values are ignored, then must-keep layers are forced on. */
export function parseLayerVisibility(raw: unknown): LayerVisibility {
  if (!raw || typeof raw !== "object") return { ...DEFAULT_LAYER_VISIBILITY };
  const rec = raw as Record<string, unknown>;
  const partial: Partial<LayerVisibility> = {};
  for (const layer of MAP_LAYERS) {
    const value = rec[layer.id];
    if (typeof value === "boolean") partial[layer.id] = value;
  }
  return enforceMustKeep(partial);
}
