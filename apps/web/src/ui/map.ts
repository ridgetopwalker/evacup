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
  base: ["base-background", "base-roads"],
  topo: ["topo-hillshade", "topo-contours", "topo-contour-labels"],
  zones: ["zones-fill", "zones-line"],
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
    layers: [
      { id: "base-background", type: "background" as const, paint: { "background-color": "#eef2e6" } },
      {
        id: "base-roads",
        type: "line" as const,
        source: "basemap",
        "source-layer": "roads",
        paint: { "line-color": "#ffffff", "line-width": ["interpolate", ["linear"], ["zoom"], 12, 2, 16, 7] as unknown as number },
        layout: { "line-cap": "round" as const, "line-join": "round" as const },
      },
      {
        id: "road-labels",
        type: "symbol" as const,
        source: "basemap",
        "source-layer": "roads",
        minzoom: 12,
        filter: ["has", "name"] as ["has", "name"],
        layout: {
          "symbol-placement": "line" as const,
          "text-field": ["coalesce", ["get", "name:en"], ["get", "name"]] as unknown as string,
          "text-font": [LABEL_FONT],
          "text-size": 12,
          "text-max-angle": 30,
        },
        paint: {
          "text-color": "#1d3348",
          "text-halo-color": "#ffffff",
          "text-halo-width": 1.4,
        },
      },
      {
        id: "place-labels",
        type: "symbol" as const,
        source: "basemap",
        "source-layer": "places",
        minzoom: 10,
        filter: ["has", "name"] as ["has", "name"],
        layout: {
          "text-field": ["coalesce", ["get", "name:en"], ["get", "name"]] as unknown as string,
          "text-font": [LABEL_FONT],
          "text-size": 13,
        },
        paint: {
          "text-color": "#0b2c4b",
          "text-halo-color": "#ffffff",
          "text-halo-width": 1.5,
        },
      },
    ],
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
      map.setLayoutProperty(id, "visibility", safe[group] ? "visible" : "none");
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
          paint: {
            "line-color": "#9a7b4f",
            "line-width": ["case", ["==", ["get", "index"], true], 1.6, 0.9],
            "line-dasharray": [3, 2],
          },
        });
        map.addLayer({
          id: "topo-contour-labels",
          type: "symbol",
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
          paint: { "line-color": "#9a7b4f", "line-width": 1.2, "line-dasharray": [3, 2] },
        });
        map.addLayer({
          id: "topo-contour-labels",
          type: "symbol",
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
      map.addSource("zones", { type: "geojson", data: layers.zones as never });
      map.addLayer({
        id: "zones-fill",
        type: "fill",
        source: "zones",
        paint: {
          "fill-color": ["match", ["get", "tsunamiSource"], "local", "#f2b134", "distant", "#f7d98a", "#f2b134"],
          "fill-opacity": 0.35,
        },
      });
      map.addLayer({
        id: "zones-line",
        type: "line",
        source: "zones",
        paint: { "line-color": "#b7791f", "line-width": 2 },
      });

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
      map.addSource("zones", { type: "geojson", data: layers.zones as never });
      map.addLayer({
        id: "zones-fill",
        type: "fill",
        source: "zones",
        paint: {
          "fill-color": ["match", ["get", "tsunamiSource"], "local", "#f2b134", "distant", "#f7d98a", "#f2b134"],
          "fill-opacity": 0.28,
        },
      });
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
      map.addSource("zones", { type: "geojson", data: layers.zones as never });
      map.addLayer({
        id: "zones-fill",
        type: "fill",
        source: "zones",
        paint: {
          "fill-color": ["match", ["get", "tsunamiSource"], "local", "#f2b134", "distant", "#f7d98a", "#f2b134"],
          "fill-opacity": 0.28,
        },
      });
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
    setVisibility: () => undefined,
    resize: () => map.resize(),
  };
}
