import { METERS_PER_MILE } from "../ui/units";
import {
  getSourceProfile,
  haversineDistance,
  usStateName,
  type AreaIndexPlace,
  type DisclaimerSet,
  type LngLat,
  type SafePoint,
  type ZoneSemantics,
} from "@evacup/core";
import type { CatalogArea } from "../adapter/packAssets";
import { t } from "../i18n/en";
import { isOutsidePackBounds } from "../nav/navNotices";
import type { LocationFix, LocationResult } from "../location/locationSource";
import { AREA_STORAGE_KEY, sameArea, type AreaOption, type AreaState, type SelectedArea } from "./areaState";

export const AREA_V2_STORAGE_KEY = "evacup.area.v2";

export type AreaChoiceSource = "detected" | "chosen" | "demo";

/** Stored choice v2: strictly `{ areaId, placeId, source }`. Never stores coordinates. */
export interface StoredAreaChoiceV2 {
  readonly areaId: string;
  readonly placeId: string;
  readonly source: AreaChoiceSource;
}

export interface CatalogPlaceOption extends AreaOption {
  readonly areaId: string;
  readonly areaName: string;
  readonly placeId: string;
  readonly subline: string;
  readonly disclaimerSet: DisclaimerSet;
  readonly zoneSemantics: ZoneSemantics;
}

export interface AreaFixMatchResult {
  readonly status: "matched" | "outside";
  readonly area?: CatalogArea;
  readonly place?: AreaIndexPlace;
  /** Label-only place nearest the fix, used only for "You seem to be near X" (never pickable). */
  readonly nearLabelOnlyPlace?: AreaIndexPlace;
  readonly distanceM?: number;
}

export interface AreaSemanticsPresentation {
  readonly zoneSemantics: ZoneSemantics | "unknown";
  readonly disclaimerSet: DisclaimerSet | undefined;
  readonly zoneLabelKey: string;
  readonly zoneLabel: string;
  readonly hazardAreaLabel: string;
  readonly showOutsideHazardGreenTint: boolean;
}

export interface Tier2MarkerPresentation {
  readonly distinctMarker: boolean;
  readonly markerVariant: "tier-1" | "tier-2";
  readonly approximateLocationLine?: string;
  readonly attribution?: string;
}

function isValidSource(value: unknown): value is AreaChoiceSource {
  return value === "detected" || value === "chosen" || value === "demo";
}

function getStorage(storage?: Pick<Storage, "getItem" | "setItem" | "removeItem">): Pick<Storage, "getItem" | "setItem" | "removeItem"> | null {
  if (storage) return storage;
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

export function writeStoredAreaChoiceV2(
  choice: StoredAreaChoiceV2,
  storage?: Pick<Storage, "getItem" | "setItem" | "removeItem">,
): void {
  const store = getStorage(storage);
  if (!store) return;
  const normalized: StoredAreaChoiceV2 = {
    areaId: choice.areaId,
    placeId: choice.placeId,
    source: choice.source,
  };
  try {
    store.setItem(AREA_V2_STORAGE_KEY, JSON.stringify(normalized));
  } catch {
    // Storage is optional in restricted environments.
  }
}

export function clearStoredAreaChoiceV2(
  storage?: Pick<Storage, "getItem" | "setItem" | "removeItem">,
): void {
  const store = getStorage(storage);
  if (!store) return;
  try {
    store.removeItem(AREA_V2_STORAGE_KEY);
    store.removeItem(AREA_STORAGE_KEY);
  } catch {
    // Storage is optional in restricted environments.
  }
}

function parseV2(raw: string | null): StoredAreaChoiceV2 | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown> | null;
    if (
      !parsed ||
      typeof parsed !== "object" ||
      typeof parsed.areaId !== "string" ||
      !parsed.areaId.trim() ||
      typeof parsed.placeId !== "string" ||
      !parsed.placeId.trim() ||
      !isValidSource(parsed.source)
    ) {
      return null;
    }
    return {
      areaId: parsed.areaId,
      placeId: parsed.placeId,
      source: parsed.source,
    };
  } catch {
    return null;
  }
}

/**
 * Read `evacup.area.v2`, or migrate a legacy `evacup.area.v1` stored choice via
 * `area.lineage` (e.g. `<legacy-pack-id>` -> `<state>-<hash>`). Never stores coordinates.
 */
export function readOrMigrateAreaChoice(
  areas: readonly CatalogArea[],
  storage?: Pick<Storage, "getItem" | "setItem" | "removeItem">,
): StoredAreaChoiceV2 | null {
  const store = getStorage(storage);
  if (!store) return null;

  const existingV2 = parseV2(store.getItem(AREA_V2_STORAGE_KEY));
  if (existingV2 && areas.some((a) => a.areaId === existingV2.areaId)) {
    return existingV2;
  }

  let rawV1: string | null = null;
  try {
    rawV1 = store.getItem(AREA_STORAGE_KEY);
  } catch {
    return null;
  }
  if (!rawV1) return null;

  let parsedV1: Record<string, unknown> | null = null;
  try {
    parsedV1 = JSON.parse(rawV1) as Record<string, unknown> | null;
  } catch {
    return null;
  }
  if (!parsedV1 || typeof parsedV1 !== "object" || typeof parsedV1.packId !== "string") {
    return null;
  }

  const targetArea =
    areas.find((a) => a.areaId === parsedV1.packId) ??
    areas.find((a) => a.lineage === parsedV1.packId);
  if (!targetArea) return null;

  const v1Id = typeof parsedV1.id === "string" ? parsedV1.id : undefined;
  const v1Name = typeof parsedV1.name === "string" ? parsedV1.name.trim().toLowerCase() : undefined;
  const matchedPlace =
    (v1Id ? targetArea.pickablePlaces.find((p) => p.placeId === v1Id) : undefined) ??
    (v1Name ? targetArea.pickablePlaces.find((p) => p.name.trim().toLowerCase() === v1Name) : undefined) ??
    targetArea.pickablePlaces[0];

  const migrated: StoredAreaChoiceV2 = {
    areaId: targetArea.areaId,
    placeId: matchedPlace?.placeId ?? targetArea.areaId,
    source: isValidSource(parsedV1.source) ? parsedV1.source : "chosen",
  };

  try {
    store.setItem(AREA_V2_STORAGE_KEY, JSON.stringify(migrated));
    store.removeItem(AREA_STORAGE_KEY);
  } catch {
    // Storage write is best-effort.
  }
  return migrated;
}

/**
 * Build the flat A-Z list of pickable places across all catalog areas.
 * - Each place is listed at most once, only in the area where it is pickable.
 * - Label-only places are NEVER listed in the picker.
 * - Every place carries the sub-line "Part of {areaName} map".
 */
export function catalogPlaceOptions(areas: readonly CatalogArea[]): CatalogPlaceOption[] {
  const seenPlaceIds = new Set<string>();
  const options: CatalogPlaceOption[] = [];

  for (const area of areas) {
    const stateName = usStateName(area.state) ?? area.state;
    const subline = t("area.downloads.partOfAreaMap", { areaName: area.name });
    for (const place of area.pickablePlaces) {
      if (seenPlaceIds.has(place.placeId)) continue;
      seenPlaceIds.add(place.placeId);
      const display = place.name.includes(",") ? place.name : `${place.name}, ${stateName}`;
      options.push({
        packId: area.areaId,
        areaId: area.areaId,
        areaName: area.name,
        placeId: place.placeId,
        kind: "town",
        id: place.placeId,
        name: place.name,
        state: stateName,
        display,
        detail: subline,
        subline,
        center: place.coordinates,
        disclaimerSet: area.disclaimerSet,
        zoneSemantics: area.zoneSemantics,
      });
    }
  }

  return options.sort(
    (a, b) =>
      a.display.localeCompare(b.display, "en") ||
      (a.placeId < b.placeId ? -1 : a.placeId > b.placeId ? 1 : 0),
  );
}

function areaReferencePoints(
  area: CatalogArea,
  areaPointsById?: ReadonlyMap<string, readonly LngLat[]>,
): readonly LngLat[] {
  const explicit = areaPointsById?.get(area.areaId);
  if (explicit && explicit.length > 0) return explicit;
  const pickableCoords = area.pickablePlaces
    .map((p) => p.coordinates)
    .filter((c): c is LngLat => Boolean(c));
  if (pickableCoords.length > 0) return pickableCoords;
  const [w, s, e, n] = area.bounds;
  return [[(w + e) / 2, (s + n) / 2]];
}

function minDistanceToPoints(fix: LngLat, points: readonly LngLat[]): number {
  let best = Number.POSITIVE_INFINITY;
  for (const pt of points) {
    const d = haversineDistance(fix, pt);
    if (d < best) best = d;
  }
  return best;
}

function nearestPlaceInList(
  fix: LngLat,
  places: readonly AreaIndexPlace[],
): { place: AreaIndexPlace; distanceM: number } | undefined {
  let best: { place: AreaIndexPlace; distanceM: number } | undefined;
  for (const place of places) {
    if (!place.coordinates) continue;
    const d = haversineDistance(fix, place.coordinates);
    if (
      !best ||
      d < best.distanceM ||
      (d === best.distanceM && place.placeId < best.place.placeId)
    ) {
      best = { place, distanceM: d };
    }
  }
  return best;
}

/**
 * On-device GPS -> area matching across all catalog areas.
 * - Matches areas whose footprint (`bounds`) contains the fix.
 * - If multiple footprints overlap, breaks ties by shortest geodesic distance to
 *   the nearest served cell / assembly point (or pickable place / bbox center),
 *   then lexicographic `areaId`.
 * - If outside every area footprint, returns `{ status: "outside" }`.
 * - Label-only places are never pickable, and only populate `nearLabelOnlyPlace`
 *   when closer than any pickable place for "You seem to be near X".
 */
export function matchAreaForFix(
  fix: { readonly lat: number; readonly lon: number },
  areas: readonly CatalogArea[],
  opts?: { readonly areaPointsById?: ReadonlyMap<string, readonly LngLat[]> },
): AreaFixMatchResult {
  if (!Number.isFinite(fix.lat) || !Number.isFinite(fix.lon) || areas.length === 0) {
    return { status: "outside" };
  }
  const containing = areas.filter((area) => !isOutsidePackBounds(fix.lat, fix.lon, area.bounds));
  if (containing.length === 0) {
    return { status: "outside" };
  }

  const point: LngLat = [fix.lon, fix.lat];
  let winner = containing[0]!;
  let winnerDist = minDistanceToPoints(point, areaReferencePoints(winner, opts?.areaPointsById));

  for (let i = 1; i < containing.length; i += 1) {
    const candidate = containing[i]!;
    const dist = minDistanceToPoints(point, areaReferencePoints(candidate, opts?.areaPointsById));
    if (dist < winnerDist || (dist === winnerDist && candidate.areaId < winner.areaId)) {
      winner = candidate;
      winnerDist = dist;
    }
  }

  const nearestPickable = nearestPlaceInList(point, winner.pickablePlaces);
  const nearestLabelOnly = nearestPlaceInList(point, winner.labelOnlyPlaces);
  const place = nearestPickable?.place ?? winner.pickablePlaces[0];
  const nearLabelOnlyPlace =
    nearestLabelOnly && (!nearestPickable || nearestLabelOnly.distanceM < nearestPickable.distanceM)
      ? nearestLabelOnly.place
      : undefined;

  return {
    status: "matched",
    area: winner,
    place,
    nearLabelOnlyPlace,
    distanceM: winnerDist,
  };
}

/**
 * Agency zone-semantics and disclaimer presentation rules backed by core
 * `SOURCE_PROFILES`. Fails closed to a neutral hazard presentation with green
 * tint off if an unknown or mismatched profile is ever passed (never falls back
 * to DOGAMI).
 */
export function areaSemanticsPresentation(
  area: Pick<CatalogArea, "zoneSemantics" | "disclaimerSet">,
): AreaSemanticsPresentation {
  const profile = getSourceProfile(area.disclaimerSet);
  if (profile && profile.zoneSemantics === area.zoneSemantics) {
    if (profile.zoneSemantics === "modeled-inundation") {
      return {
        zoneSemantics: profile.zoneSemantics,
        disclaimerSet: area.disclaimerSet,
        zoneLabelKey: "wa.zoneSemantics.modeled-inundation",
        zoneLabel: "Modeled flooding area",
        hazardAreaLabel: "Tsunami hazard area",
        showOutsideHazardGreenTint: profile.showOutsideHazardGreenTint,
      };
    }
    return {
      zoneSemantics: profile.zoneSemantics,
      disclaimerSet: area.disclaimerSet,
      zoneLabelKey: "zoneLegendHazard",
      zoneLabel: t("zoneLegendHazard"),
      hazardAreaLabel: t("zoneLegendHazard"),
      showOutsideHazardGreenTint: profile.showOutsideHazardGreenTint,
    };
  }
  return {
    zoneSemantics: "unknown",
    disclaimerSet: undefined,
    zoneLabelKey: "zoneLegendHazard",
    zoneLabel: "Tsunami hazard area",
    hazardAreaLabel: "Tsunami hazard area",
    showOutsideHazardGreenTint: false,
  };
}

type SemanticsFields = { readonly zoneSemantics?: ZoneSemantics; readonly disclaimerSet?: DisclaimerSet };

/**
 * The ONE resolved zone presentation for the active area, shared by the legend,
 * the map zone layers (green outside-hazard tint) and navigation.
 *
 * - Pack values win over catalog values field by field (as before).
 * - Any Washington signal from either the pack or the catalog entry
 *   (`modeled-inundation` semantics or the `wadnr-wa` profile) normalizes to WA
 *   semantics, as 3bc5b92 did: e.g. a WA catalog area whose pack declares
 *   `dogami-or` but omits zone semantics is WA, never Oregon's green tint.
 * - Otherwise the agency profile rules apply (areaSemanticsPresentation), which
 *   fail closed to the neutral presentation (green tint off).
 * - Neither source says anything: undefined (legacy pack defaults).
 */
export function resolveAreaSemantics(
  pack: SemanticsFields | undefined,
  catalog: SemanticsFields | undefined,
): AreaSemanticsPresentation | undefined {
  const zoneSemantics = pack?.zoneSemantics ?? catalog?.zoneSemantics;
  const disclaimerSet = pack?.disclaimerSet ?? catalog?.disclaimerSet;
  if (!zoneSemantics && !disclaimerSet) return undefined;
  const waSignal = [pack, catalog].some(
    (s) => s?.zoneSemantics === "modeled-inundation" || s?.disclaimerSet === "wadnr-wa",
  );
  if (waSignal) {
    return areaSemanticsPresentation({ zoneSemantics: "modeled-inundation", disclaimerSet: "wadnr-wa" });
  }
  return areaSemanticsPresentation({
    zoneSemantics: zoneSemantics ?? "evacuation-zone",
    disclaimerSet: disclaimerSet ?? "dogami-or",
  });
}

/**
 * Distinct marker styling and attribution metadata for tier-2 published local assembly areas.
 */
export function tier2PointPresentation(
  point: Pick<SafePoint, "tier" | "kind" | "attribution">,
): Tier2MarkerPresentation {
  const isTier2 = point.tier === 2 || point.kind === "published-local-assembly-area";
  if (!isTier2) {
    return { distinctMarker: false, markerVariant: "tier-1" };
  }
  return {
    distinctMarker: true,
    markerVariant: "tier-2",
    approximateLocationLine: "Approximate location.",
    attribution: point.attribution,
  };
}

const KEPT_MULTI_AREAS_KEY = "evacup.area.kept.v1";

export interface MultiAreaState extends AreaState {
  readonly areas: readonly CatalogArea[];
  activeAreaId(): string | undefined;
  activeArea(): CatalogArea | undefined;
  isOutsideAll(): boolean;
  nearLabelName(): string | undefined;
}

/**
 * Multi-area v3 AreaState implementation:
 * - Lists each pickable place once with "Part of {areaName} map" sub-line; omits label-only places.
 * - Migrates `evacup.area.v1` -> `evacup.area.v2` via `lineage` and stores only `{ areaId, placeId, source }`.
 * - Resolves GPS fixes on device across all catalog footprints with overlap tie-break.
 */
export function createMultiAreaState(
  areas: readonly CatalogArea[],
  opts?: {
    storage?: Pick<Storage, "getItem" | "setItem" | "removeItem">;
    session?: Pick<Storage, "getItem" | "setItem" | "removeItem">;
    areaPointsById?: ReadonlyMap<string, readonly LngLat[]>;
  },
): MultiAreaState {
  const options = catalogPlaceOptions(areas);
  const migrated = readOrMigrateAreaChoice(areas, opts?.storage);

  let selected: SelectedArea | undefined;
  if (migrated) {
    const matchedOption =
      options.find((o) => o.areaId === migrated.areaId && o.placeId === migrated.placeId) ??
      options.find((o) => o.areaId === migrated.areaId);
    if (matchedOption) {
      selected = {
        packId: matchedOption.areaId,
        kind: matchedOption.kind,
        id: matchedOption.placeId,
        name: matchedOption.name,
        source: migrated.source,
      };
    }
  }

  let live: AreaOption | undefined;
  let next: AreaOption | undefined;
  let streak = 0;
  let suggestion: AreaOption | undefined;
  let source: LocationFix["source"] | undefined;
  let official = false;
  let lastFix: LocationFix | undefined;
  let outsideAll = false;
  let nearLabel: string | undefined;

  const clearSuggestion = () => {
    if (!official) suggestion = undefined;
  };
  const kept = new Set<string>();
  const sessionStore = opts?.session ?? (() => {
    try {
      return globalThis.sessionStorage ?? null;
    } catch {
      return null;
    }
  })();
  try {
    const stored: unknown = JSON.parse(sessionStore?.getItem(KEPT_MULTI_AREAS_KEY) ?? "null");
    if (Array.isArray(stored)) {
      for (const item of stored) {
        if (typeof item === "string") kept.add(item);
      }
    }
  } catch {
    // Storage is optional.
  }

  const key = (area: AreaOption) => `${area.packId}/${area.kind}/${area.id ?? ""}`;
  const current = (): AreaOption | undefined => {
    if (!selected) return undefined;
    return options.find((o) => sameArea(o, selected)) ?? options.find((o) => o.areaId === selected!.packId);
  };

  function select(area: AreaOption, origin: SelectedArea["source"]) {
    const placeId = area.id ?? area.packId;
    selected = {
      packId: area.packId,
      kind: area.kind,
      id: placeId,
      name: area.name,
      source: origin,
    };
    writeStoredAreaChoiceV2({ areaId: area.packId, placeId, source: origin }, opts?.storage);
    suggestion = undefined;
    streak = 0;
    next = undefined;
  }

  function accept(result: LocationResult) {
    if (result.status !== "granted") {
      live = undefined;
      next = undefined;
      streak = 0;
      outsideAll = result.status === "outside";
      nearLabel = undefined;
      clearSuggestion();
      lastFix = undefined;
      return;
    }
    const fix = result.fix;
    if (
      lastFix &&
      lastFix.source === fix.source &&
      lastFix.timestamp === fix.timestamp &&
      lastFix.lat === fix.lat &&
      lastFix.lon === fix.lon
    ) {
      return;
    }
    lastFix = fix;
    if (source !== fix.source && !(source === "demo" && fix.source === "sim")) {
      live = undefined;
      clearSuggestion();
      next = undefined;
      streak = 0;
    }
    source = fix.source;
    const match = matchAreaForFix(fix, areas, { areaPointsById: opts?.areaPointsById });
    if (match.status === "outside" || !match.area) {
      outsideAll = true;
      nearLabel = undefined;
      live = undefined;
      next = undefined;
      streak = 0;
      clearSuggestion();
      return;
    }
    if (fix.accuracyM > METERS_PER_MILE && selected && match.area.areaId === selected.packId) {
      live ??= current();
      next = undefined;
      streak = 0;
      return;
    }
    outsideAll = false;
    nearLabel = match.nearLabelOnlyPlace?.name;
    const matchedOption =
      (match.place
        ? options.find((o) => o.areaId === match.area!.areaId && o.placeId === match.place!.placeId)
        : undefined) ?? options.find((o) => o.areaId === match.area!.areaId);
    if (!matchedOption) {
      live = undefined;
      return;
    }
    live = matchedOption;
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
    areas,
    options,
    current,
    selected: () => selected,
    activeAreaId: () => selected?.packId,
    activeArea: () => (selected ? areas.find((a) => a.areaId === selected!.packId) : undefined),
    isOutsideAll: () => outsideAll,
    nearLabelName: () => nearLabel,
    live: () => live,
    suggestion: () => suggestion,
    suggestLive() {
      if (live && selected && !sameArea(live, selected)) suggestion = live;
    },
    select,
    accept,
    isOfficial: () => official,
    setOfficial(active: boolean) {
      official = active;
    },
    keep() {
      if (suggestion) {
        kept.add(key(suggestion));
        try {
          sessionStore?.setItem(KEPT_MULTI_AREAS_KEY, JSON.stringify([...kept]));
        } catch {
          // Storage is optional.
        }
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
      clearStoredAreaChoiceV2(opts?.storage);
    },
  };
}
