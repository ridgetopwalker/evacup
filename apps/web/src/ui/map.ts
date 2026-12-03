import type { LngLat, RouteView } from "../adapter/types";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";

/**
 * MapLibre map with free OpenStreetMap raster tiles (no key, no paid service).
 * Credit "© OpenStreetMap contributors" is rendered by the screen (see .map-credit).
 * Route geometry comes from the adapter (mock in M0; core router later).
 */
export const OSM_TILE_STYLE = {
  version: 8 as const,
  sources: {
    osm: {
      type: "raster" as const,
      tiles: ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"],
      tileSize: 256,
      maxzoom: 19,
      attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>',
    },
  },
  layers: [{ id: "osm", type: "raster" as const, source: "osm" }],
};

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

export async function mountMap(container: HTMLElement, route: RouteView): Promise<() => void> {
  const maplibre = await import("maplibre-gl");
  // MapLibre 6 ships its tile worker as a separate module; bundle it so Vite emits it as an asset.
  maplibre.setWorkerUrl(workerUrl);
  await import("maplibre-gl/dist/maplibre-gl.css");
  const map = new maplibre.Map({
    container,
    style: OSM_TILE_STYLE,
    center: [(route.start[0] + route.end[0]) / 2, (route.start[1] + route.end[1]) / 2],
    zoom: 14.5,
    attributionControl: false,
  });

  map.on("load", () => {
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
    if (route.trailGeometry?.length) {
      map.addSource("trail", { type: "geojson", data: line(route.trailGeometry) });
      map.addLayer({
        id: "trail-line",
        type: "line",
        source: "trail",
        paint: { "line-color": "#2c5034", "line-width": 5, "line-dasharray": [1.2, 1.4] },
        layout: { "line-cap": "round" },
      });
    }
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
    const all = [...route.geometry, ...(route.trailGeometry ?? [])];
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
    container.dataset.mapReady = "1";
  });
  return () => map.remove();
}
