import { poiInHazardZone, poiKindLabel, showPoiCard } from "../map/poiDetail";
import type { GeoJSONSource } from "maplibre-gl";
import type { GeoJsonFeatureCollection, LngLat, MapLayerData, RouteView } from "../adapter/types";
import { boundsFromCoordinates, isPackBounds, type PackBounds } from "../adapter/packGeo";
import {
  BASEMAP_ARCHIVE_KEY,
  HILLSHADE_ARCHIVE_KEY,
  TOPO_ARCHIVE_KEY,
  loadBasemapArchive,
  loadPmtilesArchive,
} from "../map/pmtilesSource";
import { DEFAULT_LAYER_VISIBILITY, enforceMustKeep, type LayerVisibility, type MapLayerId } from "../map/layers";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import { DANGER_ZONE_FILL_OPACITY, DANGER_ZONE_OUTSIDE_OPACITY, applyDangerZoneVisibility, loadDangerZoneShown } from "../map/dangerZone";
import { areaSemanticsPresentation, resolveAreaSemantics, type AreaSemanticsPresentation } from "../area/areaRegistry";

// MapLibre renders the map in the browser. PMTiles stores many tiles in a single archive.
// The service worker, a browser request handler, precaches assets during installation for offline use.
/**
 * Offline map: the basemap is a PMTiles archive bundled in the pack (same origin,
 * precached by the service worker) and read through the pmtiles protocol from memory.
 * No online tile server, no key. Overlay layers (topo, DOGAMI zones, safe points,
 * route) come from the pack through the adapter.
 *
 * Credit "© OpenStreetMap contributors" (ODbL) is rendered by the screen (see .map-credit).
 */

/** MapLibre layer ids grouped by UI layer toggle. */
export const MAPLIBRE_LAYER_GROUPS: Record<MapLayerId, readonly string[]> = {
  base: [
    "base-background",
    "earth",
    "landcover",
    "landuse-green",
    "landuse-beach",
    "landuse-tint",
    "water",
    "water-lines",
    "buildings",
    "roads-path-casing",
    "roads-path",
    "roads-minor-casing",
    "roads-minor",
    "roads-medium-casing",
    "roads-medium",
    "roads-major-casing",
    "roads-major",
    "roads-highway-casing",
    "roads-highway",
    "boundaries",
    "water-labels",
    "road-labels",
    "road-refs",
    "road-shields-state",
    "road-shields-us",
    "place-labels",
    "poi-key",
    "poi-key-dot",
  ],
  topo: ["topo-hillshade", "topo-contours", "topo-contour-labels"],
  zones: ["zones-outside-fill", "zones-fill", "zones-line"],
  "safe-points": ["safe-points-dot", "safe-points-tier2-dot", "custom-points-dot", "focus-ring", "focus-dot", "focus-label"],
  route: ["route-casing", "route-line", "start-dot", "end-dot"],
};

/** Pack extent in geographic degrees, ordered west, south, east, north. */
type Bounds = readonly [west: number, south: number, east: number, north: number];

/** MapLibre image corners run clockwise from northwest, each in longitude, latitude order. */
function imageCorners(b: Bounds) {
  const [w, s, e, n] = b;
  return [
    [w, n],
    [e, n],
    [e, s],
    [w, s],
  ] as [[number, number], [number, number], [number, number], [number, number]];
}

// Points of interest (POIs) are basemap landmarks such as schools or hospitals.
// Noto Sans glyphs shipped in the pack (OFL). Regular for streets and POI text, Medium for
// places and shields, Italic for water. Detail stays muted so the route line and turn
// banner remain the strongest elements.
const FONT_REGULAR = ["Noto Sans Regular"];
const FONT_MEDIUM = ["Noto Sans Medium"];
const FONT_ITALIC = ["Noto Sans Italic"];
const LABEL_FONT = FONT_REGULAR[0];

/** Glyphs for every text layer come from the pack beside the tile archive, including offline. */
function glyphsUrlForPack(pmtilesUrl: string | undefined): string | undefined {
  if (!pmtilesUrl) return undefined;
  const cut = pmtilesUrl.lastIndexOf("/");
  if (cut < 0) return undefined;
  const base = pmtilesUrl.slice(0, cut + 1);
  const abs = new URL(base, globalThis.location?.href ?? "http://localhost/");
  return `${abs.href}glyphs/{fontstack}/{range}.pbf`;
}

/** Sprite base URL for the pack (MapLibre appends .json/.png and @2x). */
function spriteUrlForPack(pmtilesUrl: string | undefined): string | undefined {
  if (!pmtilesUrl) return undefined;
  const cut = pmtilesUrl.lastIndexOf("/");
  if (cut < 0) return undefined;
  const abs = new URL(pmtilesUrl.slice(0, cut + 1), globalThis.location?.href ?? "http://localhost/");
  return `${abs.href}sprites/light`;
}

// Use the tile's shield label when available and choose among the five shipped shield widths.
const SHIELD_TEXT = ["coalesce", ["get", "shield_text"], ["get", "ref"]] as unknown as string;
const SHIELD_CHARS = ["min", 5, ["max", 1, ["length", ["to-string", SHIELD_TEXT]]]];
/** State routes: network "US:XX" (two letters), not interstate or US highway. */
export const STATE_ROUTE_FILTER = [
  "all",
  ["has", "network"],
  ["==", ["slice", ["get", "network"], 0, 3], "US:"],
  ["==", ["length", ["get", "network"]], 5],
  ["!=", ["get", "network"], "US:US"],
  ["!=", ["get", "network"], "US:I"],
] as unknown[];
export const US_ROUTE_FILTER = ["==", ["get", "network"], "US:US"] as unknown[];
/** POI kinds with an icon in the sprite. */
export const POI_ICON_KINDS = ["hospital", "fire_station", "police", "school"] as const;
export const POI_ICON_EXPR = [
  "match",
  ["get", "kind"],
  "hospital",
  "hospital",
  "fire_station",
  "fire",
  "police",
  "police",
  "school",
  "school",
  "",
] as unknown[];


const TEXT = ["coalesce", ["get", "name:en"], ["get", "name"]] as unknown as string;

/**
 * Draw broad land and water shapes first, with road strokes and labels over them.
 */
function basemapLayers() {
  const font = FONT_REGULAR;
  return [
    { id: "base-background", type: "background" as const, paint: { "background-color": "#eef2e6" } },
    {
      id: "earth",
      type: "fill" as const,
      source: "basemap",
      "source-layer": "earth",
      paint: { "fill-color": "#eef2e6" },
    },
    {
      id: "landcover",
      type: "fill" as const,
      source: "basemap",
      "source-layer": "landcover",
      paint: {
        "fill-color": ["match", ["get", "kind"], "grassland", "#d5e6c8", "farmland", "#e3ead0", "scrub", "#dce4c4", "forest", "#c5d9b4", "wood", "#c5d9b4", "#d7e4c6"],
        "fill-opacity": 0.85,
      },
    },
    {
      id: "landuse-green",
      type: "fill" as const,
      source: "basemap",
      "source-layer": "landuse",
      filter: ["in", "kind", "park", "forest", "wood", "nature_reserve", "protected_area", "grass", "golf_course", "cemetery", "national_park"],
      paint: { "fill-color": "#c5d9b4", "fill-opacity": 0.9 },
    },
    {
      id: "landuse-beach",
      type: "fill" as const,
      source: "basemap",
      "source-layer": "landuse",
      filter: ["in", "kind", "beach", "sand"],
      paint: { "fill-color": "#efe6c8" },
    },
    {
      id: "landuse-tint",
      type: "fill" as const,
      source: "basemap",
      "source-layer": "landuse",
      filter: ["in", "kind", "residential", "commercial", "industrial", "school", "hospital", "retail"],
      paint: {
        "fill-color": ["match", ["get", "kind"], "industrial", "#e6e2da", "school", "#efe8d2", "hospital", "#efe4e0", "#ebe6dc"],
        "fill-opacity": 0.55,
      },
    },
    {
      id: "water",
      type: "fill" as const,
      source: "basemap",
      "source-layer": "water",
      filter: ["==", "$type", "Polygon"],
      paint: { "fill-color": "#8fbfd0" },
    },
    {
      id: "water-lines",
      type: "line" as const,
      source: "basemap",
      "source-layer": "water",
      filter: ["==", "$type", "LineString"],
      paint: { "line-color": "#8fbfd0", "line-width": ["interpolate", ["linear"], ["zoom"], 9, 0.6, 15, 2] },
    },
    {
      id: "buildings",
      type: "fill" as const,
      source: "basemap",
      "source-layer": "buildings",
      minzoom: 14,
      paint: { "fill-color": "#e4e0d8", "fill-outline-color": "#d5d0c6", "fill-opacity": 0.85 },
    },
    roadPair("roads-path", ["==", "kind", "path"], "#f7f4ee", "#e4ddd0", [12, 0.4, 16, 1.6], true),
    roadPair("roads-minor", ["==", "kind", "minor_road"], "#ffffff", "#cfc5b4", [11, 0.9, 16, 4.6]),
    roadPair("roads-medium", ["==", "kind", "medium_road"], "#ffffff", "#c4b79f", [10, 1.2, 16, 6.2]),
    roadPair("roads-major", ["==", "kind", "major_road"], "#fffdf8", "#d9cbb8", [8, 1, 16, 7]),
    roadPair("roads-highway", ["==", "kind", "highway"], "#fffaf2", "#d2c0a8", [6, 1.2, 16, 8]),
    {
      id: "boundaries",
      type: "line" as const,
      source: "basemap",
      "source-layer": "boundaries",
      paint: { "line-color": "#b7c0b4", "line-width": 0.6, "line-dasharray": [3, 2] },
    },
    {
      id: "water-labels",
      type: "symbol" as const,
      source: "basemap",
      "source-layer": "water",
      filter: ["has", "name"],
      layout: {
        "text-field": TEXT,
        "text-font": FONT_ITALIC,
        "text-size": 12,
      },
      paint: { "text-color": "#2f6f86", "text-halo-color": "#e7f3f7", "text-halo-width": 1.2 },
    },
    {
      id: "road-labels",
      type: "symbol" as const,
      source: "basemap",
      "source-layer": "roads",
      minzoom: 12,
      filter: ["has", "name"],
      layout: {
        "symbol-placement": "line" as const,
        "text-field": TEXT,
        "text-font": font,
        "text-size": 11,
        "text-max-angle": 30,
      },
      paint: { "text-color": "#3d4c58", "text-halo-color": "#ffffff", "text-halo-width": 1.3 },
    },
    // Refs without a network get plain text. State networks (`US:XX`, matched by prefix and
    // length) and U.S. highways (`US:US`) get shields. Other networks such as `US:I` get no ref label.
    {
      id: "road-refs",
      type: "symbol" as const,
      source: "basemap",
      "source-layer": "roads",
      minzoom: 11,
      filter: ["all", ["has", "ref"], ["!", ["has", "network"]]],
      layout: {
        "symbol-placement": "line" as const,
        "text-field": ["get", "ref"] as unknown as string,
        "text-font": font,
        "text-size": 10,
      },
      paint: { "text-color": "#5c4a32", "text-halo-color": "#ffffff", "text-halo-width": 1.2 },
    },
    {
      id: "place-labels",
      type: "symbol" as const,
      source: "basemap",
      "source-layer": "places",
      filter: ["has", "name"],
      layout: {
        "text-field": TEXT,
        "text-font": FONT_MEDIUM,
        "text-size": ["match", ["get", "kind"], "locality", 15, "neighbourhood", 12, "macrohood", 12, 11],
      },
      paint: { "text-color": "#243848", "text-halo-color": "#ffffff", "text-halo-width": 1.4 },
    },
    // Route shields: state routes get the EvacUp state shield (US:S-Nchar), US highways the
    // generic shield. icon-text-fit sizes the shield around the number using the sprite content box.
    {
      id: "road-shields-state",
      type: "symbol" as const,
      source: "basemap",
      "source-layer": "roads",
      minzoom: 11,
      filter: STATE_ROUTE_FILTER,
      layout: {
        "symbol-placement": "line" as const,
        "symbol-spacing": 280,
        "icon-image": ["concat", "US:S-", ["to-string", SHIELD_CHARS], "char"] as unknown as string,
        "icon-text-fit": "both" as const,
        "icon-text-fit-padding": [1, 2, 1, 2] as [number, number, number, number],
        "icon-rotation-alignment": "viewport" as const,
        "text-rotation-alignment": "viewport" as const,
        "text-field": SHIELD_TEXT,
        "text-font": FONT_MEDIUM,
        "text-size": 10,
      },
      paint: { "text-color": "#2b2b2b", "icon-opacity": 0.92 },
    },
    {
      id: "road-shields-us",
      type: "symbol" as const,
      source: "basemap",
      "source-layer": "roads",
      minzoom: 11,
      filter: US_ROUTE_FILTER,
      layout: {
        "symbol-placement": "line" as const,
        "symbol-spacing": 280,
        "icon-image": ["concat", "generic_shield-", ["to-string", SHIELD_CHARS], "char"] as unknown as string,
        "icon-text-fit": "both" as const,
        "icon-text-fit-padding": [1, 2, 1, 2] as [number, number, number, number],
        "icon-rotation-alignment": "viewport" as const,
        "text-rotation-alignment": "viewport" as const,
        "text-field": SHIELD_TEXT,
        "text-font": FONT_MEDIUM,
        "text-size": 10,
      },
      paint: { "text-color": "#2b2b2b", "icon-opacity": 0.92 },
    },
    // Hospital (H), fire, police and school icons from z13. Text sits below the icon, muted.
    {
      id: "poi-key",
      type: "symbol" as const,
      source: "basemap",
      "source-layer": "pois",
      minzoom: 13,
      filter: ["in", ["get", "kind"], ["literal", [...POI_ICON_KINDS]]] as unknown as import("maplibre-gl").FilterSpecification,
      layout: {
        "icon-image": POI_ICON_EXPR as unknown as string,
        "icon-size": 0.95,
        "icon-allow-overlap": false,
        "text-field": TEXT,
        "text-font": font,
        "text-size": 11,
        "text-offset": [0, 1.1],
        "text-anchor": "top" as const,
        "text-optional": true,
      },
      paint: { "text-color": "#4a5a4a", "text-halo-color": "#ffffff", "text-halo-width": 1.2, "icon-opacity": 0.9 },
    },
    {
      id: "poi-key-dot",
      type: "circle" as const,
      source: "basemap",
      "source-layer": "pois",
      minzoom: 13,
      filter: ["==", ["get", "kind"], "shelter"] as unknown as import("maplibre-gl").FilterSpecification,
      paint: {
        "circle-radius": 3.5,
        "circle-color": "#5d7260",
        "circle-stroke-color": "#ffffff",
        "circle-stroke-width": 1,
      },
    },
  ];
}

/**
 * Keep the wider outline below its road stroke so both use the same path and filter.
 * @param width Two alternating zoom and stroke-width pairs. Widths are in pixels.
 */
function roadPair(
  id: string,
  kindFilter: unknown[],
  color: string,
  casing: string,
  width: [number, number, number, number],
  dashed = false,
) {
  const [z0, w0, z1, w1] = width;
  const lineWidth = ["interpolate", ["linear"], ["zoom"], z0, w0, z1, w1];
  const casingWidth = ["interpolate", ["linear"], ["zoom"], z0, w0 + 1.2, z1, w1 + 2.2];
  return [
    {
      id: `${id}-casing`,
      type: "line" as const,
      source: "basemap",
      "source-layer": "roads",
      filter: kindFilter,
      paint: { "line-color": casing, "line-width": casingWidth },
      layout: { "line-cap": "round" as const, "line-join": "round" as const },
    },
    {
      id,
      type: "line" as const,
      source: "basemap",
      "source-layer": "roads",
      filter: kindFilter,
      paint: {
        "line-color": color,
        "line-width": lineWidth,
        ...(dashed ? { "line-dasharray": [2, 1.5] } : {}),
      },
      layout: { "line-cap": "round" as const, "line-join": "round" as const },
    },
  ];
}


// An inundation zone is an area modeled to flood in a tsunami. An assembly area is a designated
// gathering place. DOGAMI is Oregon's Department of Geology and Mineral Industries.
/**
 * DOGAMI tsunami zones, drawn only when the user shows the danger zone (hidden by default).
 * Evacuation tiers (local/distant) get a translucent amber/orange fill with a clear outline.
 * DOGAMI "Outside Hazard Area" polygons get a light green tint so land outside the hazard
 * zone (where the official assembly areas are) reads at a glance. Assembly-area markers
 * are added after this, so they stay on top.
 */
export const ZONE_HAZARD_FILTER = ["all", ["==", ["get", "hazard"], "tsunami"], ["!=", ["get", "outsideHazard"], true]] as const;
export const ZONE_OUTSIDE_FILTER = ["all", ["==", ["get", "hazard"], "tsunami"], ["==", ["get", "outsideHazard"], true]] as const;

type ZoneLayerMap = {
  addSource: (id: string, source: never) => unknown;
  addLayer: (layer: never) => unknown;
  getLayer: (id: string) => unknown;
  setLayoutProperty: (id: string, name: "visibility", value: "visible" | "none") => unknown;
};

/**
 * The zone presentation the map draws: the app's resolved one (the same object the
 * legend and nav use, including the neutral result) when present; otherwise resolved
 * from the layers alone with the same rules. Legacy packs with no semantics keep the
 * Oregon defaults.
 */
export function mapZonePresentation(
  layers: Pick<MapLayerData, "zoneSemantics" | "disclaimerSet" | "zonePresentation">,
): AreaSemanticsPresentation {
  return layers.zonePresentation
    ?? resolveAreaSemantics(layers, undefined)
    ?? areaSemanticsPresentation({ zoneSemantics: "evacuation-zone", disclaimerSet: "dogami-or" });
}

/**
 * The profile flag controls whether the green layer and the legend's green row appear.
 * Translucent green covers each outside-hazard polygon in full. Where an outside-hazard
 * polygon overlaps a hazard zone, the translucent amber fill draws over the green,
 * producing a blended color absent from the legend.
 * Points in the overlap classify as inside (docs/RULES.md).
 */
export function addDangerZoneLayers(
  map: ZoneLayerMap,
  zones: unknown,
  semantics?: Pick<AreaSemanticsPresentation, "showOutsideHazardGreenTint">,
): void {
  const showOutsideGreen = semantics?.showOutsideHazardGreenTint ?? true;
  map.addSource("zones", { type: "geojson", data: zones } as never);
  if (showOutsideGreen) {
    map.addLayer({
      id: "zones-outside-fill",
      type: "fill",
      source: "zones",
      filter: ZONE_OUTSIDE_FILTER,
      paint: { "fill-color": "#5fa86b", "fill-opacity": DANGER_ZONE_OUTSIDE_OPACITY },
    } as never);
  }
  map.addLayer({
    id: "zones-fill",
    type: "fill",
    source: "zones",
    filter: ZONE_HAZARD_FILTER,
    paint: {
      // DOGAMI tiers do not overlap: "distant" is the inner tier (floods in distant and
      // local events), "local" is the outer band a Cascadia (local) event adds.
      "fill-color": ["match", ["get", "tsunamiSource"], "distant", "#e8812a", "local", "#f2b134", "#f2b134"],
      "fill-opacity": DANGER_ZONE_FILL_OPACITY,
    },
  } as never);
  map.addLayer({
    id: "zones-line",
    type: "line",
    source: "zones",
    filter: ZONE_HAZARD_FILTER,
    paint: { "line-color": "#a8641a", "line-width": 2 },
  } as never);
  applyDangerZoneVisibility(map, loadDangerZoneShown());
}

/**
 * Use one source for both evacuation-point marker styles. The outlined marker distinguishes
 * the approximate locations flagged by the adapter (see docs/REGIONS.md).
 */
export function addSafePointLayers(
  map: Pick<ZoneLayerMap, "addSource" | "addLayer">,
  safePoints: unknown,
): void {
  map.addSource("safe-points", { type: "geojson", data: safePoints } as never);
  map.addLayer({
    id: "safe-points-dot",
    type: "circle",
    source: "safe-points",
    filter: ["!=", ["get", "markerVariant"], "tier-2"],
    paint: { "circle-radius": 7, "circle-color": "#2c5034", "circle-stroke-color": "#ffffff", "circle-stroke-width": 2 },
  } as never);
  map.addLayer({
    id: "safe-points-tier2-dot",
    type: "circle",
    source: "safe-points",
    filter: ["==", ["get", "markerVariant"], "tier-2"],
    paint: { "circle-radius": 7, "circle-color": "#ffffff", "circle-stroke-color": "#b45309", "circle-stroke-width": 3 },
  } as never);
}

/**
 * Use the in-memory tile protocol for the basemap and pack-relative assets for labels and icons.
 * @param pmtilesUrl Pack archive URL used to locate the companion fonts and sprites.
 */
export function offlineBaseStyle(bounds: Bounds, pmtilesUrl?: string) {
  const glyphs = glyphsUrlForPack(pmtilesUrl);
  const sprite = spriteUrlForPack(pmtilesUrl);
  return {
    version: 8 as const,
    ...(glyphs ? { glyphs } : {}),
    ...(sprite ? { sprite } : {}),
    sources: {
      basemap: {
        type: "vector" as const,
        url: `pmtiles://${BASEMAP_ARCHIVE_KEY}`,
        attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>',
      },
    },
    layers: basemapLayers().flat() as import("maplibre-gl").LayerSpecification[],
    // Keep the initial view inside the pack; fitBounds on load frames the route.
    center: [(bounds[0] + bounds[2]) / 2, (bounds[1] + bounds[3]) / 2] as [number, number],
  };
}

/** Copy route vertices into a local GeoJSON line in longitude, latitude order. */
function line(coords: readonly LngLat[]) {
  return {
    type: "Feature" as const,
    properties: {},
    geometry: { type: "LineString" as const, coordinates: coords.map((c) => [c[0], c[1]]) },
  };
}

type TapMap = {
  on: (type: "click", listener: (e: { point: { x: number; y: number }; lngLat: { lng: number; lat: number } }) => void) => unknown;
  queryRenderedFeatures: (
    geometry: [[number, number], [number, number]],
    opts: { layers: string[] },
  ) => Array<{ properties?: Record<string, unknown> | null; geometry: { type: string; coordinates: unknown } }>;
  getLayer: (id: string) => unknown;
};

export interface MapTapOptions {
  /** Zone geometry used for the local hazard check when a landmark is tapped. */
  zones?: MapLayerData["zones"];
  /** Called when an evacuation point (official or saved) is tapped. */
  onPointTap?: (id: string) => void;
}

const POINT_TAP_LAYERS = ["safe-points-dot", "safe-points-tier2-dot", "custom-points-dot"];
const POI_TAP_LAYERS = ["poi-key", "poi-key-dot"];

/**
 * Tap handling on the one map. An evacuation point opens the point card. A basemap POI
 * (hospital, fire, police, school, shelter) opens a card with the OpenStreetMap detail line, plus
 * "In the hazard zone" when it sits inside the hazard area. POIs are never routable: the card has
 * no Go button and no link. On-device only.
 */
function attachPoiTap(map: TapMap, container: HTMLElement, tap: MapTapOptions): void {
  const host = container.parentElement ?? container;
  map.on("click", (e) => {
    // Search around the tap in screen pixels so small markers can be selected at any zoom.
    const box = (r: number): [[number, number], [number, number]] => [
      [e.point.x - r, e.point.y - r],
      [e.point.x + r, e.point.y + r],
    ];
    const present = (ids: string[]) => ids.filter((id) => map.getLayer(id));
    // Prefer an evacuation point card if a landmark and an evacuation point share the tap area.
    const pts = present(POINT_TAP_LAYERS);
    if (pts.length && tap.onPointTap) {
      const hit = map.queryRenderedFeatures(box(22), { layers: pts })[0];
      const id = hit?.properties?.id;
      if (typeof id === "string" || typeof id === "number") {
        tap.onPointTap(String(id));
        return;
      }
    }
    const pois = present(POI_TAP_LAYERS);
    if (!pois.length) return;
    const f = map.queryRenderedFeatures(box(16), { layers: pois })[0];
    if (!f) return;
    const props = f.properties ?? {};
    const name = String(props["name:en"] ?? props.name ?? "").trim();
    const kind = typeof props.kind === "string" ? props.kind : undefined;
    // Classify the landmark itself when it has point geometry. The check stays in the browser.
    const coords = f.geometry.type === "Point" ? (f.geometry.coordinates as [number, number]) : [e.lngLat.lng, e.lngLat.lat];
    const here: [number, number] = [coords[0], coords[1]];
    host.querySelectorAll("[data-map-point-card]").forEach((el) => el.remove());
    showPoiCard(host, {
      name: name || poiKindLabel(kind) || "Place",
      kind,
      inHazard: poiInHazardZone(here, tap.zones as never),
    });
  });
}

/** Focus emphasis for the Map screen: larger ring plus the name (not colour alone). */
function addFocusLayers(map: { addSource: (id: string, s: never) => unknown; addLayer: (l: never) => unknown }): void {
  map.addSource("focus-point", { type: "geojson", data: { type: "FeatureCollection", features: [] } } as never);
  map.addLayer({
    id: "focus-ring",
    type: "circle",
    source: "focus-point",
    paint: { "circle-radius": 18, "circle-color": "#ffffff", "circle-opacity": 0.35, "circle-stroke-color": "#0b2c4b", "circle-stroke-width": 4 },
  } as never);
  map.addLayer({
    id: "focus-dot",
    type: "circle",
    source: "focus-point",
    paint: { "circle-radius": 8, "circle-color": "#0b2c4b", "circle-stroke-color": "#ffffff", "circle-stroke-width": 3 },
  } as never);
  map.addLayer({
    id: "focus-label",
    type: "symbol",
    source: "focus-point",
    layout: {
      "text-field": ["get", "name"],
      "text-font": FONT_MEDIUM,
      "text-size": 14,
      "text-offset": [0, 1.9],
      "text-anchor": "top",
      "text-allow-overlap": true,
    },
    paint: { "text-color": "#0b2c4b", "text-halo-color": "#ffffff", "text-halo-width": 2 },
  } as never);
}

/** Make a local marker feature from geographic degrees in longitude, latitude order. */
function point(c: LngLat) {
  return {
    type: "Feature" as const,
    properties: {},
    geometry: { type: "Point" as const, coordinates: [c[0], c[1]] },
  };
}


/**
 * Prefer the pack's declared coverage. Geometry supplies a viewport extent for older
 * data without bounds. An undefined result means there is nothing to frame.
 */
function boundsForMap(layers: MapLayerData | undefined, route: RouteView | undefined): PackBounds | undefined {
  if (isPackBounds(layers?.bounds)) return layers.bounds;
  const coords: unknown[] = route ? [route.start, route.end, ...(route.geometry ?? []), ...(route.trailGeometry ?? [])] : [];
  if (layers) coords.push(layers.zones, layers.safePoints, layers.contours);
  return boundsFromCoordinates(coords);
}

export interface MountMapOptions {
  /** Optional area center in longitude, latitude degrees for an unfocused Map view. */
  areaCenter?: LngLat;
  layers?: MapLayerData;
  /** Initial layer settings, subject to the required layers and the separate hazard toggle. */
  visibility?: LayerVisibility;
  /** Saved (custom) points drawn on the Map screen. */
  customPoints?: GeoJsonFeatureCollection;
  /** Tap on an evacuation point (official or saved). */
  onPointTap?: (id: string) => void;
  /** Open focused on one point (Points row, Home point row, point tap): centred at about z16, above the card. */
  focus?: { location: LngLat; name: string };
}

/** Zoom used when the Map opens focused on a point (spec v4.2: about z16). */
export const FOCUS_ZOOM = 16;

// Camera padding and container dimensions below are in CSS pixels.
/**
 * Camera for a focused point. The bottom padding is the height of the point card over the map (plus a
 * margin), so the point sits in the visible part above the card, not under it.
 */
export function focusCamera(
  location: LngLat,
  cardHeight: number,
  mapHeight: number,
): { center: [number, number]; zoom: number; padding: { top: number; bottom: number; left: number; right: number } } {
  const top = 72; // Back chip and eye row
  // Start with card height plus 24 px, or zero when cardHeight is nonpositive.
  // Cap bottom padding at map height minus top padding and 120 px, with a zero floor.
  const bottom = Math.max(0, Math.min(cardHeight > 0 ? cardHeight + 24 : 0, Math.max(0, mapHeight - top - 120)));
  return { center: [location[0], location[1]], zoom: FOCUS_ZOOM, padding: { top, bottom, left: 0, right: 0 } };
}

type MapRoute = Pick<RouteView, "geometry" | "start" | "end">;

export interface MapHandle {
  /** Release the renderer and its map resources when leaving the view. */
  destroy: () => void;
  setVisibility: (visibility: LayerVisibility) => void;
  resize?: () => void;
  /** Set the map's clockwise rotation from north in degrees. */
  setBearing?: (bearing: number) => void;
  /** Set the tilt from overhead in degrees. */
  setPitch?: (pitch: number) => void;
  /** Move to longitude, latitude degrees with an optional duration in milliseconds. */
  easeToCenter?: (center: readonly [number, number], duration?: number) => void;
  /** Update the overview location marker locally. Omit the fix to clear it. */
  showPosition?: (point?: LngLat) => void;
  /** Suppress routes and evacuation points when the device is outside the available area. */
  setOutsideArea?: (outside: boolean) => void;
  /** Bind map extensions after style load. The returned function detaches the binding. */
  onReady?: (bind: (map: import("maplibre-gl").Map, Marker: typeof import("maplibre-gl").Marker) => void | (() => void)) => () => void;
  /** Replace the drawn route and its endpoints after an on-device reroute. */
  setRoute?: (route: MapRoute) => void;
  /** Show or hide the hazard zone fill and outline (display only). */
  setDangerZoneShown?: (shown: boolean) => void;
  /** Fly to a point and emphasise its marker (larger ring and label). Map screen only. */
  focusPoint?: (location: LngLat, name: string) => void;
  /** Remove the focus emphasis (the point stays drawn). */
  clearFocus?: () => void;
}

/** Apply UI visibility to MapLibre layers. Must-keep (S) layers are forced on. */
export function applyVisibility(
  map: { getLayer: (id: string) => unknown; setLayoutProperty: (id: string, name: "visibility", value: "visible" | "none") => unknown },
  visibility: LayerVisibility,
): LayerVisibility {
  const safe = enforceMustKeep(visibility);
  for (const [group, ids] of Object.entries(MAPLIBRE_LAYER_GROUPS) as [MapLayerId, readonly string[]][]) {
    // Optional sources and the two screen modes can leave some group members absent.
    for (const id of ids) {
      if (!map.getLayer(id)) continue;
      // Danger zone display is controlled by the corner toggle (hidden by default),
      // not by the locked layer list.
      const visible = group === "zones" ? loadDangerZoneShown() : safe[group];
      map.setLayoutProperty(id, "visibility", visible ? "visible" : "none");
    }
  }
  return safe;
}

/**
 * The one map. With a route it is the navigation view. Without a route it is the Map screen:
 * area view fitted to the pack, evacuation points drawn, optional focus on one point.
 */
export async function mountMap(container: HTMLElement, route: RouteView | undefined, opts: MountMapOptions = {}): Promise<MapHandle> {
  const maplibre = await import("maplibre-gl");
  // MapLibre 6 ships its tile worker as a separate module; bundle it so Vite emits it as an asset.
  maplibre.setWorkerUrl(workerUrl);
  await import("maplibre-gl/dist/maplibre-gl.css");

  const bounds = boundsForMap(opts.layers, route);
  if (!bounds) {
    throw new Error("Map has no pack bounds or geometry to frame");
  }
  // Load archives before the renderer tries to resolve their protocol URLs.
  let baseOk = false;
  if (opts.layers?.pmtilesUrl) {
    try {
      await loadBasemapArchive(opts.layers.pmtilesUrl);
      baseOk = true;
    } catch {
      baseOk = false;
    }
  }
  if (opts.layers?.hillshadePmtilesUrl) {
    try {
      await loadPmtilesArchive(HILLSHADE_ARCHIVE_KEY, opts.layers.hillshadePmtilesUrl);
    } catch {
      // Hillshade is helpful (H), not required to show the map.
    }
  }
  if (opts.layers?.topoPmtilesUrl) {
    try {
      await loadPmtilesArchive(TOPO_ARCHIVE_KEY, opts.layers.topoPmtilesUrl);
    } catch {
      // Contours are helpful (H).
    }
  }
  // A missing basemap still leaves a background for pack overlays and route geometry.
  const style = offlineBaseStyle(bounds, opts.layers?.pmtilesUrl);
  const map = new maplibre.Map({
    container,
    style: baseOk ? style : { version: 8, sources: {}, layers: [style.layers[0]] },
    center: style.center,
    zoom: route ? 14.5 : 12,
    attributionControl: false,
  });
  let visibility = enforceMustKeep(opts.visibility ?? DEFAULT_LAYER_VISIBILITY);
  // Focus asked for before the style has loaded is kept and applied on load, after the area fit
  // (applying it earlier was overridden by the load-time fitBounds: the "general map" bug).
  let loaded = false;
  let userPosition: LngLat | undefined;
  let outsideArea = route?.outsideArea ?? false;
  // Keep the location in a local source, including fixes arriving before style load.
  // Updating the marker sends no coordinates or analytics.
  const userData = () => userPosition ? point(userPosition) : {
    type: "FeatureCollection" as const, features: [],
  };
  /** Apply the layer preferences before masking guidance while outside coverage. */
  const applyMapVisibility = () => {
    visibility = applyVisibility(map, visibility);
    if (!outsideArea) return;
    for (const id of [...MAPLIBRE_LAYER_GROUPS.route, ...MAPLIBRE_LAYER_GROUPS["safe-points"]]) {
      if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", "none");
    }
  };
  let latestRoute: MapRoute | undefined = route;
  let pendingFocus: { location: LngLat; name: string } | null = opts.focus ?? null;
  const cardHeight = () =>
    container.parentElement?.querySelector<HTMLElement>("[data-map-point-card]")?.getBoundingClientRect().height ?? 0;
  /** Update the existing highlight and frame it using the card's current footprint. */
  const applyFocus = (f: { location: LngLat; name: string }, animate: boolean) => {
    const source = map.getSource("focus-point") as { setData?: (data: unknown) => void } | undefined;
    source?.setData?.({ type: "Feature", properties: { name: f.name }, geometry: { type: "Point", coordinates: [f.location[0], f.location[1]] } });
    const cam = focusCamera(f.location, cardHeight(), container.clientHeight);
    const reduce = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (animate && !reduce) map.flyTo({ ...cam, duration: 600 });
    else map.jumpTo(cam);
    container.dataset.mapFocus = "1";
  };
  container.dataset.basemap = baseOk ? "pmtiles" : "missing";
  /** Let the view distinguish manual camera gestures from its own camera updates. */
  const onUserCamera = (e: { originalEvent?: unknown }) => {
    if (!e.originalEvent) return;
    container.dispatchEvent(new Event("evacup:map-user-gesture"));
  };
  map.on("movestart", onUserCamera);
  map.on("zoomstart", onUserCamera);
  if (baseOk) attachPoiTap(map as never, container, { zones: opts.layers?.zones, onPointTap: opts.onPointTap });

  // Add sources before their layers. Appended overlays draw above the base style in this
  // order so terrain is background context and markers and directions sit above hazard shading.
  map.on("load", () => {
    const layers = opts.layers;
    if (layers) {
      // Topo (H): raster hillshade (image or PMTiles) + contours (GeoJSON or PMTiles).
      // Packed hillshade uses raster tiles. The image variant needs its corners in map degrees.
      if (layers.hillshadePmtilesUrl) {
        map.addSource("hillshade", { type: "raster", url: `pmtiles://${HILLSHADE_ARCHIVE_KEY}`, tileSize: 256 });
        map.addLayer({ id: "topo-hillshade", type: "raster", source: "hillshade", paint: { "raster-opacity": 0.45 } });
      } else if (layers.hillshadeUrl) {
        map.addSource("hillshade", { type: "image", url: layers.hillshadeUrl, coordinates: imageCorners(bounds) });
        map.addLayer({ id: "topo-hillshade", type: "raster", source: "hillshade", paint: { "raster-opacity": 0.45 } });
      }
      // Both contour formats report elevations in metres under their own source field names.
      if (layers.topoPmtilesUrl) {
        map.addSource("contours", { type: "vector", url: `pmtiles://${TOPO_ARCHIVE_KEY}` });
        map.addLayer({
          id: "topo-contours",
          type: "line",
          source: "contours",
          "source-layer": "contours",
          minzoom: 13,
          paint: {
            "line-color": "#9a7b4f",
            "line-width": ["case", ["==", ["get", "index"], true], 0.9, 0.5],
            "line-opacity": 0.35,
            "line-dasharray": [3, 2],
          },
        });
        map.addLayer({
          id: "topo-contour-labels",
          type: "symbol",
          minzoom: 15,
          source: "contours",
          "source-layer": "contours",
          layout: {
            "symbol-placement": "line",
            "text-field": ["concat", ["to-string", ["get", "ele"]], " m"],
            "text-font": [LABEL_FONT],
            "text-size": 11,
          },
          paint: { "text-color": "#6b5230", "text-halo-color": "#ffffff", "text-halo-width": 1 },
        });
      } else if (layers.contours) {
        map.addSource("contours", { type: "geojson", data: layers.contours as never });
        map.addLayer({
          id: "topo-contours",
          type: "line",
          source: "contours",
          minzoom: 13,
          paint: { "line-color": "#9a7b4f", "line-width": 0.6, "line-opacity": 0.35, "line-dasharray": [3, 2] },
        });
        map.addLayer({
          id: "topo-contour-labels",
          type: "symbol",
          minzoom: 15,
          source: "contours",
          layout: {
            "symbol-placement": "line",
            "text-field": ["concat", ["to-string", ["get", "elevationM"]], " m"],
            "text-font": [LABEL_FONT],
            "text-size": 11,
          },
          paint: { "text-color": "#6b5230", "text-halo-color": "#ffffff", "text-halo-width": 1 },
        });
      }

      // Use the same profile flag as the legend to decide whether to add the green layer.
      addDangerZoneLayers(map, layers.zones, mapZonePresentation(layers));

      addSafePointLayers(map, layers.safePoints);
    }

    if (opts.customPoints) {
      map.addSource("custom-points", { type: "geojson", data: opts.customPoints as never });
      map.addLayer({
        id: "custom-points-dot",
        type: "circle",
        source: "custom-points",
        paint: { "circle-radius": 7, "circle-color": "#0b2c4b", "circle-stroke-color": "#ffffff", "circle-stroke-width": 2 },
      });
    }
    // Place the route over the point and hazard layers. The white casing separates the
    // route from detail underneath, and endpoint markers go above both strokes.
    if (latestRoute) {
      map.addSource("route", { type: "geojson", data: line(latestRoute.geometry) });
      map.addLayer({
        id: "route-casing",
        type: "line",
        source: "route",
        paint: { "line-color": "#ffffff", "line-width": 10 },
        layout: { "line-cap": "round", "line-join": "round" },
      });
      map.addLayer({
        id: "route-line",
        type: "line",
        source: "route",
        paint: { "line-color": "#0b2c4b", "line-width": 6 },
        layout: { "line-cap": "round", "line-join": "round" },
      });
      map.addSource("start", { type: "geojson", data: point(latestRoute.start) });
      map.addLayer({
        id: "start-dot",
        type: "circle",
        source: "start",
        paint: { "circle-radius": 8, "circle-color": "#0b9ac6", "circle-stroke-color": "#ffffff", "circle-stroke-width": 3 },
      });
      map.addSource("end", { type: "geojson", data: point(latestRoute.end) });
      map.addLayer({
        id: "end-dot",
        type: "circle",
        source: "end",
        paint: { "circle-radius": 10, "circle-color": "#2c5034", "circle-stroke-color": "#ffffff", "circle-stroke-width": 3 },
      });
      // In navigation, frame the route's own extent to keep its geometry in view.
      const all = latestRoute.geometry;
      if (all.length) {
        const lons = all.map((c) => c[0]);
        const lats = all.map((c) => c[1]);
        map.fitBounds(
          [
            [Math.min(...lons), Math.min(...lats)],
            [Math.max(...lons), Math.max(...lats)],
          ],
          { padding: 60, duration: 0 },
        );
      }
    } else {
      addFocusLayers(map);
      const box: [[number, number], [number, number]] = [
        [bounds[0], bounds[1]],
        [bounds[2], bounds[3]],
      ];
      map.resize();
      map.fitBounds(box, { padding: 0, duration: 0 });
      // fitBounds is contain: zoom until the pack rectangle covers the screen.
      const sw = map.project([bounds[0], bounds[1]]);
      const ne = map.project([bounds[2], bounds[3]]);
      // Each zoom level doubles the pixel scale. Use the larger ratio to cover both dimensions.
      const scale = Math.max(
        container.clientWidth / Math.max(1, Math.abs(ne.x - sw.x)),
        container.clientHeight / Math.max(1, Math.abs(ne.y - sw.y)),
      );
      if (scale > 1.01) map.setZoom(map.getZoom() + Math.log2(scale));
      if (pendingFocus) {
        // Focused open: no flight from the area view, jump straight to the point.
        applyFocus(pendingFocus, false);
        pendingFocus = null;
      }
    }
    // Add the live position last so the marker stays above the overview's other features.
    if (!latestRoute) {
      map.addSource("user-location", { type: "geojson", data: userData() });
      map.addLayer({ id: "user-location", source: "user-location", type: "circle",
        paint: { "circle-radius": 8, "circle-color": "#0b9ac6", "circle-stroke-color": "#fff", "circle-stroke-width": 3 } });
      if (opts.areaCenter && !opts.focus) map.jumpTo({ center: [...opts.areaCenter] });
    }
    applyMapVisibility();
    loaded = true;
    container.dataset.mapReady = "1";
  });
  return {
    destroy: () => map.remove(),
    setDangerZoneShown: (shown) => applyDangerZoneVisibility(map, shown),
    setVisibility: (next) => {
      visibility = next;
      applyMapVisibility();
    },
    resize: () => map.resize(),
    setBearing: (bearing) => map.setBearing(bearing),
    setPitch: (pitch) => map.setPitch(pitch),
    easeToCenter: (center, duration = 400) => map.easeTo({ center: [center[0], center[1]], duration }),
    showPosition: (position) => {
      userPosition = position;
      map.getSource<GeoJSONSource>("user-location")?.setData(userData());
    },
    setOutsideArea: (outside) => {
      if (outsideArea === outside) return;
      outsideArea = outside;
      if (loaded) applyMapVisibility();
    },
    /** Allow callers to detach before load or clean up an extension that already bound. */
    onReady(bind) {
      let cleanup: void | (() => void);
      const ready = () => { cleanup = bind(map, maplibre.Marker); };
      if (loaded) ready();
      else map.once("load", ready);
      return () => {
        map.off("load", ready);
        cleanup?.();
      };
    },
    setRoute: route
      ? (next) => {
          // Keep only the latest route during startup. Once loaded, reuse the sources so
          // the camera and layer order survive a reroute.
          latestRoute = next;
          if (!loaded) return;
          map.getSource<GeoJSONSource>("route")?.setData(line(next.geometry));
          map.getSource<GeoJSONSource>("start")?.setData(point(next.start));
          map.getSource<GeoJSONSource>("end")?.setData(point(next.end));
        }
      : undefined,
    focusPoint: (location, name) => {
      // Store focus during load. The Map screen applies it after fitting the area, then
      // jumps to opts.areaCenter if supplied and the map was opened without opts.focus.
      // The route view skips the stored focus on load.
      if (!loaded) {
        pendingFocus = { location, name };
        return;
      }
      applyFocus({ location, name }, true);
    },
    clearFocus: () => {
      const source = map.getSource("focus-point") as { setData?: (data: unknown) => void } | undefined;
      source?.setData?.({ type: "FeatureCollection", features: [] });
    },

  };
}
