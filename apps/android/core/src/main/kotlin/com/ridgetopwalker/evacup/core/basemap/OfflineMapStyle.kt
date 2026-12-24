/*
 * Copyright 2026 RidgetopWalker LLC
 * Licensed under the Apache License, Version 2.0.
 */
package com.ridgetopwalker.evacup.core.basemap

/**
 * Builds the MapLibre style JSON for the offline evacuation map.
 *
 * The layer list mirrors the web app's offline Protomaps light style
 * (apps/web/src/ui/map.ts, basemapLayers): land, land cover, parks, beaches,
 * water, buildings, roads with casings, boundaries, and labels for water,
 * roads, places, route shields and key places (hospital, fire, police, school).
 * On top of that it declares the evacuation overlays: tsunami hazard zones,
 * the official evacuation routes (routes.json), the route the app computed,
 * and the safe points. MapScreen fills in the overlay data after the style loads.
 *
 * Tiles, fonts and icons are addressed through the loopback base URL from
 * OfflinePackTileServer (http://127.0.0.1:<port>/<token>), so the style never
 * points at the internet. Zones are drawn above the land and roads but below
 * the labels, so street names stay readable over the shaded hazard area.
 */
object OfflineMapStyle {
    /** Layer ids of the basemap, in draw order. Tests check every one is present. */
    val BASEMAP_LAYER_IDS: List<String> = listOf(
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
        "road-shields-state",
        "road-shields-us",
        "poi-key",
        "poi-key-dot"
    )

    /** Layer ids of the evacuation overlays. */
    val OVERLAY_LAYER_IDS: List<String> = listOf(
        "evacup-zones-fill",
        "evacup-zones-line",
        "evacup-evac-routes-casing",
        "evacup-evac-routes-line",
        "evacup-route-line",
        "evacup-points-circle"
    )

    /**
     * Returns the full style. [baseUrl] is the loopback server base URL, or null
     * when no pack is loaded or the pack has no basemap; then the style falls
     * back to a plain background and the overlays still draw.
     */
    fun build(baseUrl: String?): String {
        if (baseUrl == null) return FALLBACK_STYLE
        require(baseUrl.startsWith("http://127.0.0.1:")) { "Offline style must use the loopback server" }
        return TEMPLATE.replace("__BASE__", baseUrl.trimEnd('/'))
    }

    // Plain background used before a pack is loaded (same look as before).
    private const val FALLBACK_STYLE = """
        {"version": 8, "name": "EvacUp Offline", "sources": {},
         "layers": [{"id": "background", "type": "background", "paint": {"background-color": "#EEF2F6"}}]}
    """

    private const val TEMPLATE = """
{
 "version": 8,
 "name": "EvacUp Offline Basemap",
 "glyphs": "__BASE__/glyphs/{fontstack}/{range}.pbf",
 "sprite": "__BASE__/sprites/light",
 "sources": {
  "basemap": {
   "type": "vector",
   "tiles": [
    "__BASE__/basemap/{z}/{x}/{y}.mvt"
   ],
   "minzoom": 0,
   "maxzoom": 15,
   "attribution": "(c) OpenStreetMap contributors, Protomaps"
  },
  "evacup-zones": {
   "type": "geojson",
   "data": {
    "type": "FeatureCollection",
    "features": []
   }
  },
  "evacup-evac-routes": {
   "type": "geojson",
   "data": {
    "type": "FeatureCollection",
    "features": []
   }
  },
  "evacup-route": {
   "type": "geojson",
   "data": {
    "type": "FeatureCollection",
    "features": []
   }
  },
  "evacup-points": {
   "type": "geojson",
   "data": {
    "type": "FeatureCollection",
    "features": []
   }
  }
 },
 "layers": [
  {
   "id": "base-background",
   "type": "background",
   "paint": {
    "background-color": "#eef2e6"
   }
  },
  {
   "id": "earth",
   "type": "fill",
   "source": "basemap",
   "source-layer": "earth",
   "paint": {
    "fill-color": "#eef2e6"
   }
  },
  {
   "id": "landcover",
   "type": "fill",
   "source": "basemap",
   "source-layer": "landcover",
   "paint": {
    "fill-color": [
     "match",
     [
      "get",
      "kind"
     ],
     "grassland",
     "#d5e6c8",
     "farmland",
     "#e3ead0",
     "scrub",
     "#dce4c4",
     "forest",
     "#c5d9b4",
     "wood",
     "#c5d9b4",
     "#d7e4c6"
    ],
    "fill-opacity": 0.85
   }
  },
  {
   "id": "landuse-green",
   "type": "fill",
   "source": "basemap",
   "source-layer": "landuse",
   "filter": [
    "in",
    "kind",
    "park",
    "forest",
    "wood",
    "nature_reserve",
    "protected_area",
    "grass",
    "golf_course",
    "cemetery",
    "national_park"
   ],
   "paint": {
    "fill-color": "#c5d9b4",
    "fill-opacity": 0.9
   }
  },
  {
   "id": "landuse-beach",
   "type": "fill",
   "source": "basemap",
   "source-layer": "landuse",
   "filter": [
    "in",
    "kind",
    "beach",
    "sand"
   ],
   "paint": {
    "fill-color": "#efe6c8"
   }
  },
  {
   "id": "landuse-tint",
   "type": "fill",
   "source": "basemap",
   "source-layer": "landuse",
   "filter": [
    "in",
    "kind",
    "residential",
    "commercial",
    "industrial",
    "school",
    "hospital",
    "retail"
   ],
   "paint": {
    "fill-color": [
     "match",
     [
      "get",
      "kind"
     ],
     "industrial",
     "#e6e2da",
     "school",
     "#efe8d2",
     "hospital",
     "#efe4e0",
     "#ebe6dc"
    ],
    "fill-opacity": 0.55
   }
  },
  {
   "id": "water",
   "type": "fill",
   "source": "basemap",
   "source-layer": "water",
   "filter": [
    "==",
    "${"$"}type",
    "Polygon"
   ],
   "paint": {
    "fill-color": "#8fbfd0"
   }
  },
  {
   "id": "water-lines",
   "type": "line",
   "source": "basemap",
   "source-layer": "water",
   "filter": [
    "==",
    "${"$"}type",
    "LineString"
   ],
   "paint": {
    "line-color": "#8fbfd0",
    "line-width": [
     "interpolate",
     [
      "linear"
     ],
     [
      "zoom"
     ],
     9,
     0.6,
     15,
     2
    ]
   }
  },
  {
   "id": "buildings",
   "type": "fill",
   "source": "basemap",
   "source-layer": "buildings",
   "minzoom": 14,
   "paint": {
    "fill-color": "#e4e0d8",
    "fill-outline-color": "#d5d0c6",
    "fill-opacity": 0.85
   }
  },
  {
   "id": "roads-path-casing",
   "type": "line",
   "source": "basemap",
   "source-layer": "roads",
   "filter": [
    "==",
    "kind",
    "path"
   ],
   "paint": {
    "line-color": "#e4ddd0",
    "line-width": [
     "interpolate",
     [
      "linear"
     ],
     [
      "zoom"
     ],
     12,
     1.6,
     16,
     3.8000000000000003
    ]
   },
   "layout": {
    "line-cap": "round",
    "line-join": "round"
   }
  },
  {
   "id": "roads-path",
   "type": "line",
   "source": "basemap",
   "source-layer": "roads",
   "filter": [
    "==",
    "kind",
    "path"
   ],
   "paint": {
    "line-color": "#f7f4ee",
    "line-width": [
     "interpolate",
     [
      "linear"
     ],
     [
      "zoom"
     ],
     12,
     0.4,
     16,
     1.6
    ],
    "line-dasharray": [
     2,
     1.5
    ]
   },
   "layout": {
    "line-cap": "round",
    "line-join": "round"
   }
  },
  {
   "id": "roads-minor-casing",
   "type": "line",
   "source": "basemap",
   "source-layer": "roads",
   "filter": [
    "==",
    "kind",
    "minor_road"
   ],
   "paint": {
    "line-color": "#cfc5b4",
    "line-width": [
     "interpolate",
     [
      "linear"
     ],
     [
      "zoom"
     ],
     11,
     2.1,
     16,
     6.8
    ]
   },
   "layout": {
    "line-cap": "round",
    "line-join": "round"
   }
  },
  {
   "id": "roads-minor",
   "type": "line",
   "source": "basemap",
   "source-layer": "roads",
   "filter": [
    "==",
    "kind",
    "minor_road"
   ],
   "paint": {
    "line-color": "#ffffff",
    "line-width": [
     "interpolate",
     [
      "linear"
     ],
     [
      "zoom"
     ],
     11,
     0.9,
     16,
     4.6
    ]
   },
   "layout": {
    "line-cap": "round",
    "line-join": "round"
   }
  },
  {
   "id": "roads-medium-casing",
   "type": "line",
   "source": "basemap",
   "source-layer": "roads",
   "filter": [
    "==",
    "kind",
    "medium_road"
   ],
   "paint": {
    "line-color": "#c4b79f",
    "line-width": [
     "interpolate",
     [
      "linear"
     ],
     [
      "zoom"
     ],
     10,
     2.4,
     16,
     8.4
    ]
   },
   "layout": {
    "line-cap": "round",
    "line-join": "round"
   }
  },
  {
   "id": "roads-medium",
   "type": "line",
   "source": "basemap",
   "source-layer": "roads",
   "filter": [
    "==",
    "kind",
    "medium_road"
   ],
   "paint": {
    "line-color": "#ffffff",
    "line-width": [
     "interpolate",
     [
      "linear"
     ],
     [
      "zoom"
     ],
     10,
     1.2,
     16,
     6.2
    ]
   },
   "layout": {
    "line-cap": "round",
    "line-join": "round"
   }
  },
  {
   "id": "roads-major-casing",
   "type": "line",
   "source": "basemap",
   "source-layer": "roads",
   "filter": [
    "==",
    "kind",
    "major_road"
   ],
   "paint": {
    "line-color": "#d9cbb8",
    "line-width": [
     "interpolate",
     [
      "linear"
     ],
     [
      "zoom"
     ],
     8,
     2.2,
     16,
     9.2
    ]
   },
   "layout": {
    "line-cap": "round",
    "line-join": "round"
   }
  },
  {
   "id": "roads-major",
   "type": "line",
   "source": "basemap",
   "source-layer": "roads",
   "filter": [
    "==",
    "kind",
    "major_road"
   ],
   "paint": {
    "line-color": "#fffdf8",
    "line-width": [
     "interpolate",
     [
      "linear"
     ],
     [
      "zoom"
     ],
     8,
     1,
     16,
     7
    ]
   },
   "layout": {
    "line-cap": "round",
    "line-join": "round"
   }
  },
  {
   "id": "roads-highway-casing",
   "type": "line",
   "source": "basemap",
   "source-layer": "roads",
   "filter": [
    "==",
    "kind",
    "highway"
   ],
   "paint": {
    "line-color": "#d2c0a8",
    "line-width": [
     "interpolate",
     [
      "linear"
     ],
     [
      "zoom"
     ],
     6,
     2.4,
     16,
     10.2
    ]
   },
   "layout": {
    "line-cap": "round",
    "line-join": "round"
   }
  },
  {
   "id": "roads-highway",
   "type": "line",
   "source": "basemap",
   "source-layer": "roads",
   "filter": [
    "==",
    "kind",
    "highway"
   ],
   "paint": {
    "line-color": "#fffaf2",
    "line-width": [
     "interpolate",
     [
      "linear"
     ],
     [
      "zoom"
     ],
     6,
     1.2,
     16,
     8
    ]
   },
   "layout": {
    "line-cap": "round",
    "line-join": "round"
   }
  },
  {
   "id": "boundaries",
   "type": "line",
   "source": "basemap",
   "source-layer": "boundaries",
   "paint": {
    "line-color": "#b7c0b4",
    "line-width": 0.6,
    "line-dasharray": [
     3,
     2
    ]
   }
  },
  {
   "id": "evacup-zones-fill",
   "type": "fill",
   "source": "evacup-zones",
   "paint": {
    "fill-color": "#DC2626",
    "fill-opacity": 0.24
   }
  },
  {
   "id": "evacup-zones-line",
   "type": "line",
   "source": "evacup-zones",
   "paint": {
    "line-color": "#a8641a",
    "line-width": 1.2
   }
  },
  {
   "id": "evacup-evac-routes-casing",
   "type": "line",
   "source": "evacup-evac-routes",
   "layout": {
    "line-cap": "round",
    "line-join": "round"
   },
   "paint": {
    "line-color": "#ffffff",
    "line-width": [
     "interpolate",
     [
      "linear"
     ],
     [
      "zoom"
     ],
     11,
     3,
     16,
     7
    ],
    "line-opacity": 0.8
   }
  },
  {
   "id": "evacup-evac-routes-line",
   "type": "line",
   "source": "evacup-evac-routes",
   "layout": {
    "line-cap": "round",
    "line-join": "round"
   },
   "paint": {
    "line-color": "#0f766e",
    "line-width": [
     "interpolate",
     [
      "linear"
     ],
     [
      "zoom"
     ],
     11,
     1.5,
     16,
     4
    ],
    "line-dasharray": [
     2,
     1.2
    ]
   }
  },
  {
   "id": "water-labels",
   "type": "symbol",
   "source": "basemap",
   "source-layer": "water",
   "filter": [
    "has",
    "name"
   ],
   "layout": {
    "text-field": [
     "coalesce",
     [
      "get",
      "name:en"
     ],
     [
      "get",
      "name"
     ]
    ],
    "text-font": [
     "Noto Sans Italic"
    ],
    "text-size": 12
   },
   "paint": {
    "text-color": "#2f6f86",
    "text-halo-color": "#e7f3f7",
    "text-halo-width": 1.2
   }
  },
  {
   "id": "road-labels",
   "type": "symbol",
   "source": "basemap",
   "source-layer": "roads",
   "minzoom": 12,
   "filter": [
    "has",
    "name"
   ],
   "layout": {
    "symbol-placement": "line",
    "text-field": [
     "coalesce",
     [
      "get",
      "name:en"
     ],
     [
      "get",
      "name"
     ]
    ],
    "text-font": [
     "Noto Sans Regular"
    ],
    "text-size": 11,
    "text-max-angle": 30
   },
   "paint": {
    "text-color": "#3d4c58",
    "text-halo-color": "#ffffff",
    "text-halo-width": 1.3
   }
  },
  {
   "id": "road-refs",
   "type": "symbol",
   "source": "basemap",
   "source-layer": "roads",
   "minzoom": 11,
   "filter": [
    "all",
    [
     "has",
     "ref"
    ],
    [
     "!",
     [
      "has",
      "network"
     ]
    ]
   ],
   "layout": {
    "symbol-placement": "line",
    "text-field": [
     "get",
     "ref"
    ],
    "text-font": [
     "Noto Sans Regular"
    ],
    "text-size": 10
   },
   "paint": {
    "text-color": "#5c4a32",
    "text-halo-color": "#ffffff",
    "text-halo-width": 1.2
   }
  },
  {
   "id": "place-labels",
   "type": "symbol",
   "source": "basemap",
   "source-layer": "places",
   "filter": [
    "has",
    "name"
   ],
   "layout": {
    "text-field": [
     "coalesce",
     [
      "get",
      "name:en"
     ],
     [
      "get",
      "name"
     ]
    ],
    "text-font": [
     "Noto Sans Medium"
    ],
    "text-size": [
     "match",
     [
      "get",
      "kind"
     ],
     "locality",
     15,
     "neighbourhood",
     12,
     "macrohood",
     12,
     11
    ]
   },
   "paint": {
    "text-color": "#243848",
    "text-halo-color": "#ffffff",
    "text-halo-width": 1.4
   }
  },
  {
   "id": "road-shields-state",
   "type": "symbol",
   "source": "basemap",
   "source-layer": "roads",
   "minzoom": 11,
   "filter": [
    "all",
    [
     "has",
     "network"
    ],
    [
     "==",
     [
      "slice",
      [
       "get",
       "network"
      ],
      0,
      3
     ],
     "US:"
    ],
    [
     "==",
     [
      "length",
      [
       "get",
       "network"
      ]
     ],
     5
    ],
    [
     "!=",
     [
      "get",
      "network"
     ],
     "US:US"
    ],
    [
     "!=",
     [
      "get",
      "network"
     ],
     "US:I"
    ]
   ],
   "layout": {
    "symbol-placement": "line",
    "symbol-spacing": 280,
    "icon-image": [
     "concat",
     "US:S-",
     [
      "to-string",
      [
       "min",
       5,
       [
        "max",
        1,
        [
         "length",
         [
          "to-string",
          [
           "coalesce",
           [
            "get",
            "shield_text"
           ],
           [
            "get",
            "ref"
           ]
          ]
         ]
        ]
       ]
      ]
     ],
     "char"
    ],
    "icon-text-fit": "both",
    "icon-text-fit-padding": [
     1,
     2,
     1,
     2
    ],
    "icon-rotation-alignment": "viewport",
    "text-rotation-alignment": "viewport",
    "text-field": [
     "coalesce",
     [
      "get",
      "shield_text"
     ],
     [
      "get",
      "ref"
     ]
    ],
    "text-font": [
     "Noto Sans Medium"
    ],
    "text-size": 10
   },
   "paint": {
    "text-color": "#2b2b2b",
    "icon-opacity": 0.92
   }
  },
  {
   "id": "road-shields-us",
   "type": "symbol",
   "source": "basemap",
   "source-layer": "roads",
   "minzoom": 11,
   "filter": [
    "==",
    [
     "get",
     "network"
    ],
    "US:US"
   ],
   "layout": {
    "symbol-placement": "line",
    "symbol-spacing": 280,
    "icon-image": [
     "concat",
     "generic_shield-",
     [
      "to-string",
      [
       "min",
       5,
       [
        "max",
        1,
        [
         "length",
         [
          "to-string",
          [
           "coalesce",
           [
            "get",
            "shield_text"
           ],
           [
            "get",
            "ref"
           ]
          ]
         ]
        ]
       ]
      ]
     ],
     "char"
    ],
    "icon-text-fit": "both",
    "icon-text-fit-padding": [
     1,
     2,
     1,
     2
    ],
    "icon-rotation-alignment": "viewport",
    "text-rotation-alignment": "viewport",
    "text-field": [
     "coalesce",
     [
      "get",
      "shield_text"
     ],
     [
      "get",
      "ref"
     ]
    ],
    "text-font": [
     "Noto Sans Medium"
    ],
    "text-size": 10
   },
   "paint": {
    "text-color": "#2b2b2b",
    "icon-opacity": 0.92
   }
  },
  {
   "id": "poi-key",
   "type": "symbol",
   "source": "basemap",
   "source-layer": "pois",
   "minzoom": 13,
   "filter": [
    "in",
    [
     "get",
     "kind"
    ],
    [
     "literal",
     [
      "hospital",
      "fire_station",
      "police",
      "school"
     ]
    ]
   ],
   "layout": {
    "icon-image": [
     "match",
     [
      "get",
      "kind"
     ],
     "hospital",
     "hospital",
     "fire_station",
     "fire",
     "police",
     "police",
     "school",
     "school",
     ""
    ],
    "icon-size": 0.95,
    "icon-allow-overlap": false,
    "text-field": [
     "coalesce",
     [
      "get",
      "name:en"
     ],
     [
      "get",
      "name"
     ]
    ],
    "text-font": [
     "Noto Sans Regular"
    ],
    "text-size": 11,
    "text-offset": [
     0,
     1.1
    ],
    "text-anchor": "top",
    "text-optional": true
   },
   "paint": {
    "text-color": "#4a5a4a",
    "text-halo-color": "#ffffff",
    "text-halo-width": 1.2,
    "icon-opacity": 0.9
   }
  },
  {
   "id": "poi-key-dot",
   "type": "circle",
   "source": "basemap",
   "source-layer": "pois",
   "minzoom": 13,
   "filter": [
    "==",
    [
     "get",
     "kind"
    ],
    "shelter"
   ],
   "paint": {
    "circle-radius": 3.5,
    "circle-color": "#5d7260",
    "circle-stroke-color": "#ffffff",
    "circle-stroke-width": 1
   }
  },
  {
   "id": "evacup-route-line",
   "type": "line",
   "source": "evacup-route",
   "layout": {
    "line-cap": "round",
    "line-join": "round"
   },
   "paint": {
    "line-color": "#1D4ED8",
    "line-width": 5
   }
  },
  {
   "id": "evacup-points-circle",
   "type": "circle",
   "source": "evacup-points",
   "paint": {
    "circle-radius": 7,
    "circle-color": "#15803D",
    "circle-stroke-width": 2,
    "circle-stroke-color": "#ffffff"
   }
  }
 ]
}
    """
}
