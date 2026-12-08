/**
 * Synthetic FloodPackData copied from core golden vectors (fixtures/vectors/rules.v1.json)
 * so the UI can exercise GPS low-lying and not-low-lying paths. Not live pack data,
 * not an official flood map. Location for both packs is GPS_FLOOD_FIXTURE_LOCATION.
 */
import type { CapAlert, FloodPackData, LngLat } from "@evacup/core";

/** Point used by the GPS flash-flood golden vectors. */
export const GPS_FLOOD_FIXTURE_LOCATION: LngLat = [0, 0];

/** GPS + pack: inside a mapped flood zone (core: GO_NOW). */
export const GPS_FLOOD_ZONE_PACK: FloodPackData = {
  "bounds": [
    -0.02,
    -0.02,
    0.02,
    0.02
  ],
  "zones": {
    "zones": [
      {
        "id": "mapped-flood",
        "hazard": "flood",
        "sourceId": "synthetic-flood",
        "geometry": {
          "type": "Polygon",
          "coordinates": [
            [
              [
                -0.001,
                -0.001
              ],
              [
                0.001,
                -0.001
              ],
              [
                0.001,
                0.001
              ],
              [
                -0.001,
                0.001
              ],
              [
                -0.001,
                -0.001
              ]
            ]
          ]
        }
      }
    ]
  },
  "waterways": {
    "type": "FeatureCollection",
    "features": [
      {
        "type": "Feature",
        "geometry": {
          "type": "LineString",
          "coordinates": [
            [
              0.004,
              -0.002
            ],
            [
              0.004,
              0.002
            ]
          ]
        },
        "properties": null
      }
    ]
  },
  "graph": {
    "nodes": [
      {
        "id": "near",
        "coordinates": [
          0.0001,
          0
        ],
        "elevationM": 12
      },
      {
        "id": "farther",
        "coordinates": [
          0.002,
          0
        ],
        "elevationM": 15
      }
    ]
  }
} as const;

/** GPS + pack: complete coverage, not low-lying (core: STAY / shelter). */
export const GPS_NOT_LOW_LYING_PACK: FloodPackData = {
  "bounds": [
    -0.02,
    -0.02,
    0.02,
    0.02
  ],
  "zones": {
    "zones": [
      {
        "id": "outside-flood",
        "hazard": "flood",
        "sourceId": "synthetic-flood",
        "outsideHazard": true,
        "geometry": {
          "type": "Polygon",
          "coordinates": [
            [
              [
                -0.001,
                -0.001
              ],
              [
                0.001,
                -0.001
              ],
              [
                0.001,
                0.001
              ],
              [
                -0.001,
                0.001
              ],
              [
                -0.001,
                -0.001
              ]
            ]
          ]
        }
      },
      {
        "id": "mapped-flood",
        "hazard": "flood",
        "sourceId": "synthetic-flood",
        "geometry": {
          "type": "Polygon",
          "coordinates": [
            [
              [
                0.006,
                -0.001
              ],
              [
                0.008,
                -0.001
              ],
              [
                0.008,
                0.001
              ],
              [
                0.006,
                0.001
              ],
              [
                0.006,
                -0.001
              ]
            ]
          ]
        }
      }
    ]
  },
  "waterways": {
    "type": "FeatureCollection",
    "features": [
      {
        "type": "Feature",
        "geometry": {
          "type": "LineString",
          "coordinates": [
            [
              0.004,
              -0.002
            ],
            [
              0.004,
              0.002
            ]
          ]
        },
        "properties": null
      }
    ]
  },
  "graph": {
    "nodes": [
      {
        "id": "near",
        "coordinates": [
          0.0001,
          0
        ],
        "elevationM": 12
      },
      {
        "id": "farther",
        "coordinates": [
          0.002,
          0
        ],
        "elevationM": 15
      }
    ]
  }
} as const;

/** Minimal live Flash Flood Warning used when no CAP XML is loaded (tests / mock). */
export const SYNTHETIC_FLASH_FLOOD_ALERT: CapAlert = {
  id: "synthetic-flash-flood",
  sender: "w-nws.webmaster@noaa.gov",
  sent: "2026-01-02T03:04:05Z",
  status: "Actual",
  msgType: "Alert",
  scope: "Public",
  references: [],
  info: [
    {
      event: "Flash Flood Warning",
      category: ["Met"],
      urgency: "Immediate",
      severity: "Severe",
      certainty: "Likely",
      areas: [],
    },
  ],
  isLive: true,
  contentHash: "0000000000000000",
};

/** Minimal live Tsunami Warning for distant-timed evaluateRules calls in the mock adapter. */
export const SYNTHETIC_TSUNAMI_WARNING_ALERT: CapAlert = {
  id: "synthetic-tsunami-warning",
  sender: "ntwc-fixture@example.invalid",
  sent: "2026-01-02T03:04:05Z",
  status: "Actual",
  msgType: "Alert",
  scope: "Public",
  references: [],
  info: [
    {
      event: "Tsunami Warning",
      category: ["Geo"],
      urgency: "Immediate",
      severity: "Severe",
      certainty: "Likely",
      areas: [],
    },
  ],
  isLive: true,
  contentHash: "0000000000000000",
};
