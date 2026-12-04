import type { LngLat, MapLayerData, RouteView } from "../adapter/types";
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
    "place-labels",
    "poi-key",
    "poi-key-dot",
  ],
  topo: ["topo-hillshade", "topo-contours", "topo-contour-labels"],
  zones: ["zones-outside-fill", "zones-fill", "zones-line"],
  "safe-points": ["safe-points-dot"],
  route: ["route-casing", "route-line", "start-dot", "end-dot"],
};

type Bounds = readonly [west: number, south: number, east: number, north: number];

function imageCorners(b: Bounds) {
  const [w, s, e, n] = b;
  return [
    [w, n],
    [e, n],
    [e, s],
    [w, s],
  ] as [[number, number], [number, number], [number, number], [number, number]];
}

const LABEL_FONT = "EvacUpSans-Regular";

function glyphsUrlForPack(pmtilesUrl: string | undefined): string | undefined {
  if (!pmtilesUrl) return undefined;
  const cut = pmtilesUrl.lastIndexOf("/");
  if (cut < 0) return undefined;
  const base = pmtilesUrl.slice(0, cut + 1);
  const abs = new URL(base, globalThis.location?.href ?? "http://localhost/");
  return `${abs.href}glyphs/{fontstack}/{range}.pbf`;
}


const TEXT = ["coalesce", ["get", "name:en"], ["get", "name"]] as unknown as string;

function basemapLayers() {
  const font = [LABEL_FONT];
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
        "text-font": font,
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
    {
      id: "road-refs",
      type: "symbol" as const,
      source: "basemap",
      "source-layer": "roads",
      minzoom: 11,
      filter: ["has", "ref"],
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
        "text-font": font,
        "text-size": ["match", ["get", "kind"], "locality", 15, "neighbourhood", 12, "macrohood", 12, 11],
      },
      paint: { "text-color": "#243848", "text-halo-color": "#ffffff", "text-halo-width": 1.4 },
    },
    {
      id: "poi-key",
      type: "symbol" as const,
      source: "basemap",
      "source-layer": "pois",
      minzoom: 13,
      filter: ["in", "kind", "school", "hospital", "fire_station", "police", "shelter"],
      layout: {
        "text-field": TEXT,
        "text-font": font,
        "text-size": 11,
        "text-offset": [0, 0.8],
        "text-anchor": "top" as const,
      },
      paint: { "text-color": "#3a4a3a", "text-halo-color": "#ffffff", "text-halo-width": 1.2 },
    },
    {
      id: "poi-key-dot",
      type: "circle" as const,
      source: "basemap",
      "source-layer": "pois",
      minzoom: 13,
      filter: ["in", "kind", "school", "hospital", "fire_station", "police", "shelter"],
      paint: {
        "circle-radius": 3.5,
        "circle-color": "#5d7260",
        "circle-stroke-color": "#ffffff",
        "circle-stroke-width": 1,
      },
    },
  ];
}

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


/**
 * DOGAMI tsunami zones, drawn only when the user shows the danger zone (hidden by default).
 * Evacuation tiers (local/distant) get a translucent amber/orange fill with a clear outline.
 * DOGAMI "Outside Hazard Area" polygons get a light green tint so land outside the hazard
 * zone (where the official assembly areas are) reads at a glance. Assembly-area markers
 * are added after this, so they stay on top.
 */
export const ZONE_HAZARD_FILTER = ["!=", ["get", "outsideHazard"], true] as const;
export const ZONE_OUTSIDE_FILTER = ["==", ["get", "outsideHazard"], true] as const;

type ZoneLayerMap = {
  addSource: (id: string, source: never) => unknown;
  addLayer: (layer: never) => unknown;
  getLayer: (id: string) => unknown;
  setLayoutProperty: (id: string, name: "visibility", value: "visible" | "none") => unknown;
};

export function addDangerZoneLayers(map: ZoneLayerMap, zones: unknown): void {
  map.addSource("zones", { type: "geojson", data: zones } as never);
  map.addLayer({
    id: "zones-outside-fill",
    type: "fill",
    source: "zones",
    filter: ZONE_OUTSIDE_FILTER,
    paint: { "fill-color": "#5fa86b", "fill-opacity": DANGER_ZONE_OUTSIDE_OPACITY },
  } as never);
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

export function offlineBaseStyle(bounds: Bounds, pmtilesUrl?: string) {
  const glyphs = glyphsUrlForPack(pmtilesUrl);
  return {
    version: 8 as const,
    ...(glyphs ? { glyphs } : {}),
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

function line(coords: readonly LngLat[]) {
  return {
    type: "Feature" as const,
    properties: {},
    geometry: { type: "LineString" as const, coordinates: coords.map((c) => [c[0], c[1]]) },
  };
}

function point(c: LngLat) {
  return {
    type: "Feature" as const,
    properties: {},
    geometry: { type: "Point" as const, coordinates: [c[0], c[1]] },
  };
}


function boundsForMap(layers: MapLayerData | undefined, route: RouteView): PackBounds | undefined {
  if (isPackBounds(layers?.bounds)) return layers.bounds;
  const coords: unknown[] = [route.start, route.end, ...(route.geometry ?? []), ...(route.trailGeometry ?? [])];
  if (layers) coords.push(layers.zones, layers.safePoints, layers.contours);
  return boundsFromCoordinates(coords);
}

export interface MountMapOptions {
  layers?: MapLayerData;
  visibility?: LayerVisibility;
}

export interface MapHandle {
  destroy: () => void;
  setVisibility: (visibility: LayerVisibility) => void;
  resize?: () => void;
  setBearing?: (bearing: number) => void;
  setPitch?: (pitch: number) => void;
  easeToCenter?: (center: readonly [number, number]) => void;
  /** Replace the drawn route after an on-device reroute. */
  setRouteGeometry?: (geometry: readonly LngLat[]) => void;
  /** Show or hide the hazard zone fill and outline (display only). */
  setDangerZoneShown?: (shown: boolean) => void;
}

/** Apply UI visibility to MapLibre layers. Must-keep (S) layers are forced on. */
export function applyVisibility(
  map: { getLayer: (id: string) => unknown; setLayoutProperty: (id: string, name: "visibility", value: "visible" | "none") => unknown },
  visibility: LayerVisibility,
): LayerVisibility {
  const safe = enforceMustKeep(visibility);
  for (const [group, ids] of Object.entries(MAPLIBRE_LAYER_GROUPS) as [MapLayerId, readonly string[]][]) {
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

export async function mountMap(container: HTMLElement, route: RouteView, opts: MountMapOptions = {}): Promise<MapHandle> {
  const maplibre = await import("maplibre-gl");
  // MapLibre 6 ships its tile worker as a separate module; bundle it so Vite emits it as an asset.
  maplibre.setWorkerUrl(workerUrl);
  await import("maplibre-gl/dist/maplibre-gl.css");

  const bounds = boundsForMap(opts.layers, route);
  if (!bounds) {
    throw new Error("Map has no pack bounds or geometry to frame");
  }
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
  const style = offlineBaseStyle(bounds, opts.layers?.pmtilesUrl);
  const map = new maplibre.Map({
    container,
    style: baseOk ? style : { version: 8, sources: {}, layers: [style.layers[0]] },
    center: style.center,
    zoom: 14.5,
    attributionControl: false,
  });
  let visibility = enforceMustKeep(opts.visibility ?? DEFAULT_LAYER_VISIBILITY);
  container.dataset.basemap = baseOk ? "pmtiles" : "missing";
  const onUserCamera = (e: { originalEvent?: unknown }) => {
    if (!e.originalEvent) return;
    container.dispatchEvent(new Event("evacup:map-user-gesture"));
  };
  map.on("movestart", onUserCamera);
  map.on("zoomstart", onUserCamera);

  map.on("load", () => {
    const layers = opts.layers;
    if (layers) {
      // Topo (H): raster hillshade (image or PMTiles) + contours (GeoJSON or PMTiles).
      if (layers.hillshadePmtilesUrl) {
        map.addSource("hillshade", { type: "raster", url: `pmtiles://${HILLSHADE_ARCHIVE_KEY}`, tileSize: 256 });
        map.addLayer({ id: "topo-hillshade", type: "raster", source: "hillshade", paint: { "raster-opacity": 0.45 } });
      } else if (layers.hillshadeUrl) {
        map.addSource("hillshade", { type: "image", url: layers.hillshadeUrl, coordinates: imageCorners(bounds) });
        map.addLayer({ id: "topo-hillshade", type: "raster", source: "hillshade", paint: { "raster-opacity": 0.45 } });
      }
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

      // DOGAMI tsunami zones (S): local vs distant distinguished by color.
      addDangerZoneLayers(map, layers.zones);

      map.addSource("safe-points", { type: "geojson", data: layers.safePoints as never });
      map.addLayer({
        id: "safe-points-dot",
        type: "circle",
        source: "safe-points",
        paint: { "circle-radius": 7, "circle-color": "#2c5034", "circle-stroke-color": "#ffffff", "circle-stroke-width": 2 },
      });
    }

    map.addSource("route", { type: "geojson", data: line(route.geometry) });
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
    map.addSource("start", { type: "geojson", data: point(route.start) });
    map.addLayer({
      id: "start-dot",
      type: "circle",
      source: "start",
      paint: { "circle-radius": 8, "circle-color": "#0b9ac6", "circle-stroke-color": "#ffffff", "circle-stroke-width": 3 },
    });
    map.addSource("end", { type: "geojson", data: point(route.end) });
    map.addLayer({
      id: "end-dot",
      type: "circle",
      source: "end",
      paint: { "circle-radius": 10, "circle-color": "#2c5034", "circle-stroke-color": "#ffffff", "circle-stroke-width": 3 },
    });
    const all = [...route.geometry];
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
    visibility = applyVisibility(map, visibility);
    container.dataset.mapReady = "1";
  });
  return {
    destroy: () => map.remove(),
    setDangerZoneShown: (shown) => applyDangerZoneVisibility(map, shown),
    setVisibility: (next) => {
      visibility = applyVisibility(map, next);
    },
    resize: () => map.resize(),
    setBearing: (bearing) => map.setBearing(bearing),
    setPitch: (pitch) => map.setPitch(pitch),
    easeToCenter: (center) => map.easeTo({ center: [center[0], center[1]], duration: 400 }),
    setRouteGeometry: (geometry) => {
      const source = map.getSource("route") as { setData?: (data: unknown) => void } | undefined;
      source?.setData?.(line(geometry));
    },

  };
}

/**
 * Small offline map for one saved evacuation point. Uses the pack PMTiles
 * basemap only (same protocol as the route map). No online tile server.
 */
export async function mountPointMiniMap(
  container: HTMLElement,
  location: LngLat,
  layers?: MapLayerData,
): Promise<MapHandle> {
  const maplibre = await import("maplibre-gl");
  maplibre.setWorkerUrl(workerUrl);
  await import("maplibre-gl/dist/maplibre-gl.css");

  const bounds = isPackBounds(layers?.bounds)
    ? layers.bounds
    : boundsFromCoordinates([location, layers?.zones, layers?.safePoints]);
  if (!bounds) {
    throw new Error("Map has no pack bounds or geometry to frame");
  }
  let baseOk = false;
  if (layers?.pmtilesUrl) {
    try {
      await loadBasemapArchive(layers.pmtilesUrl);
      baseOk = true;
    } catch {
      baseOk = false;
    }
  }
  const style = offlineBaseStyle(bounds, layers?.pmtilesUrl);
  const map = new maplibre.Map({
    container,
    style: baseOk ? style : { version: 8, sources: {}, layers: [style.layers[0]] },
    center: [location[0], location[1]],
    zoom: 14,
    attributionControl: false,
    interactive: false,
  });
  container.dataset.basemap = baseOk ? "pmtiles" : "missing";

  map.on("load", () => {
    if (layers?.zones) {
      addDangerZoneLayers(map, layers.zones);
    }
    map.addSource("point-marker", { type: "geojson", data: point(location) });
    map.addLayer({
      id: "point-marker-dot",
      type: "circle",
      source: "point-marker",
      paint: { "circle-radius": 9, "circle-color": "#0b2c4b", "circle-stroke-color": "#ffffff", "circle-stroke-width": 3 },
    });
    map.jumpTo({ center: [location[0], location[1]], zoom: 14 });
    container.dataset.mapReady = "1";
  });

  return {
    destroy: () => map.remove(),
    setDangerZoneShown: (shown) => applyDangerZoneVisibility(map, shown),
    setVisibility: () => undefined,
  };
}

/**
 * Offline overview of the loaded pack area: pack PMTiles, zones, and the
 * official safe/assembly points already filtered by the adapter (no unbuilt VES).
 */
export async function mountAreaMap(container: HTMLElement, layers?: MapLayerData): Promise<MapHandle> {
  const maplibre = await import("maplibre-gl");
  maplibre.setWorkerUrl(workerUrl);
  await import("maplibre-gl/dist/maplibre-gl.css");

  const bounds = isPackBounds(layers?.bounds)
    ? layers.bounds
    : boundsFromCoordinates([layers?.zones, layers?.safePoints]);
  if (!bounds) {
    throw new Error("Map has no pack bounds or geometry to frame");
  }
  let baseOk = false;
  if (layers?.pmtilesUrl) {
    try {
      await loadBasemapArchive(layers.pmtilesUrl);
      baseOk = true;
    } catch {
      baseOk = false;
    }
  }
  const style = offlineBaseStyle(bounds, layers?.pmtilesUrl);
  const map = new maplibre.Map({
    container,
    style: baseOk ? style : { version: 8, sources: {}, layers: [style.layers[0]] },
    center: style.center,
    zoom: 12,
    attributionControl: false,
  });
  container.dataset.basemap = baseOk ? "pmtiles" : "missing";

  map.on("load", () => {
    if (layers?.zones) {
      addDangerZoneLayers(map, layers.zones);
    }
    if (layers?.safePoints) {
      map.addSource("safe-points", { type: "geojson", data: layers.safePoints as never });
      map.addLayer({
        id: "safe-points-dot",
        type: "circle",
        source: "safe-points",
        paint: { "circle-radius": 7, "circle-color": "#2c5034", "circle-stroke-color": "#ffffff", "circle-stroke-width": 2 },
      });
    }
    map.resize();
    const box: [[number, number], [number, number]] = [
      [bounds[0], bounds[1]],
      [bounds[2], bounds[3]],
    ];
    map.fitBounds(box, { padding: 0, duration: 0 });
    // fitBounds is contain. map.getBounds() is the viewport, so compare the
    // projected pack-bounds rectangle with the card and zoom until it covers.
    const sw = map.project([bounds[0], bounds[1]]);
    const ne = map.project([bounds[2], bounds[3]]);
    const packW = Math.abs(ne.x - sw.x);
    const packH = Math.abs(ne.y - sw.y);
    const scale = Math.max(container.clientWidth / Math.max(1, packW), container.clientHeight / Math.max(1, packH));
    if (scale > 1.01) map.setZoom(map.getZoom() + Math.log2(scale));
    container.dataset.mapReady = "1";
  });

  return {
    destroy: () => map.remove(),
    setDangerZoneShown: (shown) => applyDangerZoneVisibility(map, shown),
    setVisibility: () => undefined,
    resize: () => map.resize(),
  };
}
