import { nameArea, nameAreaStable, pointInPolygon, type AreaNames, type AreaNameResult } from "@evacup/core";
import type { LngLat } from "../adapter/types";
import type { LocationFix, LocationResult } from "../location/locationSource";
import { isOutsidePackBounds, type Bounds } from "../nav/navNotices";

export const AREA_STORAGE_KEY = "evacup.area.v1";
const KEPT_AREAS_KEY = "evacup.area.kept.v1";
const ONE_MILE_M = 1609.344;

export interface AreaPack {
  packId: string;
  region: string;
  bounds?: Bounds;
  names?: AreaNames;
}

export interface SelectedArea {
  packId: string;
  kind: AreaNameResult["kind"];
  name: string;
  id?: string;
  source: "detected" | "chosen" | "demo";
}

export type AreaOption = Omit<AreaNameResult, "distanceM"> & {
  packId: string;
  detail?: string;
  center?: LngLat;
};

export function sameArea(a: Pick<SelectedArea, "packId" | "kind" | "id"> | undefined, b: typeof a): boolean {
  return Boolean(a && b && a.packId === b.packId && a.kind === b.kind && a.id === b.id);
}

export function packAreas(pack: AreaPack): AreaOption[] {
  const { packId, names, bounds } = pack;
  const items: AreaOption[] = [];
  if (names) {
    for (const place of names.places) {
      const center: LngLat = [place.lon, place.lat];
      const county = names.counties.find(({ geometry }) => pointInPolygon(center, geometry));
      items.push({ packId, kind: "town", id: place.geoid, name: place.name, state: place.state,
        display: `${place.name}, ${place.state}`, detail: county?.name,
        center: !isOutsidePackBounds(place.lat, place.lon, bounds) ? center : undefined });
    }
    for (const county of names.counties) {
      items.push({ packId, kind: "county", id: county.geoid, name: county.name, state: county.state,
        display: `${county.name}, ${county.state}` });
    }
  }
  if (!items.length && pack.region.trim()) items.push({ packId, ...nameArea([0, 0], undefined, pack.region) });
  return items.sort((a, b) => a.display.localeCompare(b.display, "en"));
}

export function createAreaState(pack: AreaPack) {
  const options = packAreas(pack);
  let selected: SelectedArea | undefined;
  try {
    const stored = JSON.parse(localStorage.getItem(AREA_STORAGE_KEY) ?? "null") as Partial<SelectedArea> | null;
    if (stored?.packId === pack.packId && typeof stored.name === "string" &&
      (stored.source === "chosen" || stored.source === "detected" || stored.source === "demo")) {
      const candidates = options.filter((option) => stored.id
        ? sameArea(option, stored as SelectedArea)
        : option.kind === stored.kind && option.name === stored.name);
      const entry = candidates.length === 1 ? candidates[0] : undefined;
      if (entry) selected = { packId: pack.packId, kind: entry.kind, id: entry.id, name: entry.name, source: stored.source };
      else if (stored.kind === "region" || !pack.names) {
        selected = { packId: pack.packId, kind: "region", name: pack.region, source: stored.source };
      }
    }
  } catch { /* Storage is optional. */ }

  // This build ships one bundled area pack (Long Beach, WA). If the saved choice
  // belongs to a pack this build no longer serves (for example the old Seaside,
  // OR pack), move the phone onto the bundled region's own area so the map and
  // evacuation points show instead of an area with no map data. A first launch
  // with nothing saved still shows the area picker.
  if (!selected && pack.region.trim()) {
    let stalePack = false;
    try {
      const raw = JSON.parse(localStorage.getItem(AREA_STORAGE_KEY) ?? "null") as { packId?: unknown } | null;
      stalePack = typeof raw?.packId === "string" && raw.packId !== pack.packId;
    } catch { /* Storage is optional. */ }
    if (stalePack) {
      selected = { packId: pack.packId, kind: "region", name: pack.region, source: "chosen" };
      try { localStorage.setItem(AREA_STORAGE_KEY, JSON.stringify(selected)); } catch { /* Storage is optional. */ }
    }
  }

  let live: AreaOption | undefined;
  let next: AreaOption | undefined;
  let streak = 0;
  let suggestion: AreaOption | undefined;
  let source: LocationFix["source"] | undefined;
  let official = false;
  let lastFix: LocationFix | undefined;
  const clearSuggestion = () => { if (!official) suggestion = undefined; };
  const kept = new Set<string>();
  try {
    const stored: unknown = JSON.parse(sessionStorage.getItem(KEPT_AREAS_KEY) ?? "null");
    if (Array.isArray(stored)) {
      for (const item of stored) {
        if (typeof item === "string") kept.add(item);
      }
    }
  } catch { /* Storage is optional. */ }
  const key = (area: AreaOption) => `${area.packId}/${area.kind}/${area.id ?? ""}`;
  const current = () => {
    if (!selected) return undefined;
    return options.find((option) => sameArea(option, selected))
      ?? { packId: pack.packId, ...nameArea([0, 0], undefined, pack.region) };
  };

  function select(area: AreaOption, origin: SelectedArea["source"]) {
    selected = { packId: area.packId, kind: area.kind, id: area.id, name: area.name, source: origin };
    try { localStorage.setItem(AREA_STORAGE_KEY, JSON.stringify(selected)); } catch { /* Storage is optional. */ }
    suggestion = undefined;
    streak = 0;
    next = undefined;
  }

  function accept(result: LocationResult) {
    if (result.status !== "granted") {
      live = undefined;
      next = undefined;
      streak = 0;
      clearSuggestion();
      lastFix = undefined;
      return;
    }
    const fix = result.fix;
    if (lastFix && lastFix.source === fix.source && lastFix.timestamp === fix.timestamp &&
      lastFix.lat === fix.lat && lastFix.lon === fix.lon) return;
    lastFix = fix;
    if (source !== fix.source && !(source === "demo" && fix.source === "sim")) {
      live = undefined;
      clearSuggestion();
      next = undefined;
      streak = 0;
    }
    source = fix.source;
    if (fix.accuracyM > ONE_MILE_M && selected) {
      live ??= current();
      next = undefined;
      streak = 0;
      return;
    }
    // Use the live result as the hysteresis anchor, retaining the chosen town as
    // the initial boundary reference. A hand-picked county remains a picker choice.
    const previous = live ?? (current()?.kind === "town" ? current() : undefined);
    const { distanceM: _distance, ...named } = nameAreaStable(
      [fix.lon, fix.lat], pack.names, pack.region, previous,
    );
    live = { ...options.find((option) => sameArea(option, { ...named, packId: pack.packId })),
      ...named, packId: pack.packId };
    if (!selected || sameArea(live, selected) || (kept.has(key(live)) && !sameArea(live, suggestion))) {
      next = undefined;
      streak = 0;
      clearSuggestion();
      return;
    }
    streak = sameArea(live, next) ? streak + 1 : 1;
    next = live;
    if (streak >= 2) suggestion = live;
  }

  return {
    options,
    current,
    selected: () => selected,
    live: () => live,
    suggestion: () => suggestion,
    suggestLive() {
      if (live && selected && !sameArea(live, selected)) suggestion = live;
    },
    select,
    accept,
    isOfficial: () => official,
    setOfficial(active: boolean) { official = active; },
    keep() {
      if (suggestion) {
        kept.add(key(suggestion));
        try { sessionStorage.setItem(KEPT_AREAS_KEY, JSON.stringify([...kept])); } catch { /* Storage is optional. */ }
      }
      suggestion = undefined;
    },
    clearFix() {
      source = undefined;
      suggestion = undefined;
      accept({ status: "unavailable" });
    },
    clearSelected() {
      selected = undefined;
      suggestion = undefined;
      streak = 0;
      next = undefined;
      try {
        localStorage.removeItem(AREA_STORAGE_KEY);
      } catch {
        /* Storage is optional. */
      }
    },
  };
}

export type AreaState = ReturnType<typeof createAreaState>;
