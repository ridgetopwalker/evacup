import type { DecisionView, MapPackStatus, RouteView, ScenarioId, EvacPoint } from "./types";

/** STUB: example data from the approved mockups (Seaside, OR) until @evacup/core is implemented. */

const SOURCE = {
  agency: "National Weather Service, National Tsunami Warning Center.",
  issuedText: "Issued 12:18 PM PT, December 3, 2026.",
  hazardText: "Hazard: Tsunami warning · Seaside, Oregon.",
  officialUrl: "https://www.tsunami.gov/",
  officialLabel: "View official alert on tsunami.gov",
};

const KIT = [
  { label: "Medications" },
  { label: "Phone and charger" },
  { label: "IDs and cash" },
  { label: "Pets and leashes" },
  { label: "Radio or flashlight" },
];

export const MOCK_DECISIONS: Record<ScenarioId, DecisionView> = {
  safe: {
    level: "safe",
    practice: false,
    kicker: "",
    headline: "You're safe\nright now",
    placeName: "Seaside, OR",
    inZone: true,
    inZoneText: "In the tsunami zone",
    rows: [
      {
        tone: "zone",
        icon: "pin",
        label: "Seaside, OR",
        sublabel: "In the tsunami zone",
        paragraphs: [
          "You are inside the tsunami evacuation zone. This is expected here. If an alert is issued, EvacUp will tell you to GO (leave within the time shown) or GO NOW (leave immediately with family and friends).",
        ],
      },
      {
        tone: "maps",
        icon: "download",
        label: "Maps ready · 52 MB",
        sublabel: "Oregon & Washington coast",
        href: "#/maps",
      },
      { tone: "points", icon: "pin", label: "My evacuation points", href: "#/points" },
    ],
    source: SOURCE,
  },
  go: {
    level: "go",
    practice: false,
    kicker: "Tsunami warning",
    headline: "GO",
    windowText: "Leave within ~1 hr · Seaside, OR",
    placeName: "Seaside, OR",
    inZone: true,
    inZoneText: "In the tsunami zone",
    rows: [
      {
        tone: "pack",
        icon: "download",
        label: "What to take",
        paragraphs: ["You have about an hour, so pack a short kit, then leave for high ground."],
        checklist: KIT,
      },
      {
        tone: "people",
        icon: "people",
        label: "Who to bring",
        paragraphs: [
          "Gather family, friends, and pets now, then leave together. Nearest high ground is Seaside Heights assembly area, 0.6 mile east.",
        ],
      },
    ],
    source: SOURCE,
  },
  "go-now": {
    level: "go-now",
    practice: false,
    kicker: "Tsunami warning",
    headline: "GO NOW",
    subline: "With family & friends · about 20 min · Seaside, OR",
    placeName: "Seaside, OR",
    inZone: true,
    inZoneText: "In the tsunami zone",
    rows: [
      {
        tone: "people",
        icon: "people",
        label: "Grab family and friends",
        sublabel: "Don't pack — leave now",
        paragraphs: [
          "Take family and friends with you and leave now. Nearest high ground is Seaside Heights assembly area, 0.6 mile east. Do not take time to pack.",
        ],
      },
      {
        tone: "why",
        icon: "info",
        label: "Why this decision",
        paragraphs: [
          "A tsunami warning is in effect for the Oregon coast after a strong nearby earthquake. You are in the evacuation zone. Official guidance is to go to high ground immediately, and take family and friends with you.",
          "Source: NWS / tsunami.gov. Issued 12:18 PM PT, December 3, 2026.",
        ],
      },
    ],
    source: SOURCE,
  },
  stay: {
    level: "stay",
    practice: false,
    kicker: "Tsunami advisory",
    headline: "STAY",
    subline: "Stay away from the beach",
    placeName: "Seaside, OR",
    inZone: true,
    inZoneText: "In the tsunami zone",
    rows: [
      {
        tone: "why",
        icon: "info",
        label: "Why this advisory",
        paragraphs: [
          "A distant earthquake in the Aleutian Islands triggered this advisory. There is no evacuation order here. Waves may be stronger at the shore, so stay off the beach and out of the water.",
          "Source: NWS / tsunami.gov.",
        ],
      },
      {
        tone: "pack",
        icon: "download",
        label: "What to take if you leave",
        checklist: KIT,
      },
    ],
    source: { ...SOURCE, hazardText: "Hazard: Tsunami advisory · Seaside, Oregon." },
  },
  "no-data": {
    level: "no-data",
    practice: false,
    kicker: "",
    headline: "We don't have enough data",
    placeName: "Seaside, OR",
    inZone: true,
    inZoneText: "In the tsunami zone",
    rows: [
      {
        tone: "why",
        icon: "info",
        label: "Why",
        paragraphs: [
          "EvacUp could not make a stay-or-go decision from the data on this device. Listen for official alerts, and use Practice to walk through a sample tsunami.",
        ],
      },
    ],
    source: SOURCE,
  },
};

export const ALERT_DETAIL = {
  heading: "GO NOW to high ground",
  why: [
    "A tsunami warning is in effect for the Oregon coast after a strong nearby earthquake. You are in the Seaside evacuation zone. This is a GO NOW alert: leave immediately, and take family and friends with you. Official guidance is to go to high ground or far inland at once. Do not take time to pack.",
    "Walking is recommended. After a long coastal earthquake, roads may be damaged or jammed, and the first waves can arrive in about 15 to 20 minutes here.",
  ],
  source: [
    "National Weather Service, National Tsunami Warning Center.",
    "Issued 12:18 PM PT, December 3, 2026.",
    "Hazard: Tsunami warning · Seaside, Oregon.",
    "EvacUp is a companion to official alerts, not a replacement for Wireless Emergency Alerts, sirens, or local officials. Example data for this mockup.",
  ],
};

/** Approximate Seaside, OR coordinates (example data). */
export const MOCK_ROUTE: RouteView = {
  destinationName: "Seaside Heights",
  placeName: "Seaside, OR",
  nextStep: { instruction: "Turn right onto the trail" },
  walkMinutes: 12,
  walkMiles: 0.6,
  driveMinutes: 25,
  driveMiles: 1.1,
  usesTrail: true,
  notes: [
    "0.6 mile · uses a trail. Driving is 25 min for 1.1 miles.",
    "Roads may jam. Walking is faster here. US 101 is a chokepoint. The dashed line is a foot trail up the hill.",
  ],
  // Example geometry only (UI mock). The core router (Stream A) will supply the real polyline.
  start: [-123.9235, 45.9932],
  end: [-123.9122, 45.9958],
  geometry: [
    [-123.9235, 45.9932],
    [-123.9218, 45.9932],
    [-123.9176, 45.9931],
    [-123.9148, 45.9931],
  ],
  trailGeometry: [
    [-123.9148, 45.9931],
    [-123.9136, 45.9944],
    [-123.9122, 45.9958],
  ],
};

export const MOCK_POINTS: EvacPoint[] = [
  {
    id: "official-seaside-heights",
    name: "Seaside Heights assembly area",
    kind: "official",
    inZone: false,
    detail:
      "Official high ground, 0.6 mile east, about 80 feet. Recommended for a tsunami. Stored as an official point, not only on this device.",
  },
  {
    id: "custom-wahanna",
    name: "Friend's house on Wahanna Road",
    kind: "custom",
    inZone: false,
    detail: "Your point. Outside the tsunami zone, 1.4 miles. Usable in a tsunami. Stored only on this device.",
  },
  {
    id: "custom-avenue-u",
    name: "Avenue U parking lot",
    kind: "custom",
    inZone: true,
    detail:
      "1.0 mile south, near the beach. Inside the tsunami zone — EvacUp will not route here during a tsunami. Stored only on this device.",
  },
];

export const MOCK_PACK: MapPackStatus = {
  name: "Oregon & Washington coast",
  sizeLabel: "52 MB",
  statusText: "Ready offline",
  detail:
    "Ready offline. Updated today, 9:14 AM PT. Includes tsunami zones, roads, trails, and assembly areas from Seaside to the Washington coast. Always free. No account. No ads. Packs stay on this device. Example size for this mockup.",
  autoDownloadOnAlert: true,
};
