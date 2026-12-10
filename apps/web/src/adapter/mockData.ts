import { t } from "../i18n/en";
import type { DecisionView, MapPackStatus, RouteView, ScenarioId, EvacPoint } from "./types";
import type { PackBounds } from "./packGeo";

/**
 * Test and local-development fixture data only (never imported by production
 * main.ts or coreAdapter.ts). Seaside, OR is the first test case only;
 * the wired core adapter reads region, bounds and size from the loaded pack.
 */
const MOCK_REGION = "Seaside, OR";
const MOCK_DEST = "Seaside Heights";
const MOCK_DEST_AREA = "Seaside Heights assembly area";
export const MOCK_BOUNDS: PackBounds = [-123.961, 45.979, -123.955, 45.988];

const SOURCE = {
  agency: t("copyNationalWeatherServiceNationalTsunamiWarning"),
  issuedText: t("copyIssued1218PmPtDecember"),
  hazardText: t("copyHazardEventRegion", { event: "Tsunami warning", region: MOCK_REGION }),
  officialUrl: "https://www.tsunami.gov/",
  officialLabel: t("copyViewOfficialAlertOnTsunamiGov"),
};
const KIT = [
  { label: t("copyMedications") },
  { label: t("copyPhoneAndCharger") },
  { label: t("copyIdsAndCash") },
  { label: t("copyPetsAndLeashes") },
  { label: t("copyRadioOrFlashlight") },
];

export const MOCK_DECISIONS: Record<Exclude<ScenarioId, "flash-flood" | "distant">, DecisionView> = {
  safe: {
    level: "safe",
    practice: false,
    kicker: "",
    headline: t("copyYouReSafeRightNow"),
    placeName: MOCK_REGION,
    inZone: true,
    inZoneText: t("inZone"),
    rows: [
      {
        tone: "zone",
        icon: "pin",
        label: MOCK_REGION,
        sublabel: t("inZone"),
        paragraphs: [
          t("copyYouAreInsideTheTsunamiEvacuation"),
        ],
        href: "#/map?from=home",
      },
      {
        tone: "maps",
        icon: "download",
        label: t("copyMapsReadySize", { size: t("copyExamplePackSize") }),
        sublabel: MOCK_REGION,
        href: "#/maps",
      },
      { tone: "points", icon: "pin", label: t("pointsTitle"), href: "#/points" },
    ],
    source: SOURCE,
  },
  go: {
    level: "go",
    practice: false,
    kicker: t("copyTsunamiWarning"),
    headline: t("go"),
    windowText: t("copyLeaveWithinWindowRegion", { window: "1 hr", region: MOCK_REGION }),
    placeName: MOCK_REGION,
    inZone: true,
    inZoneText: t("inZone"),
    rows: [
      {
        tone: "pack",
        icon: "download",
        label: t("copyWhatToTake"),
        paragraphs: ["You have about an hour, so pack a short kit, then leave for high ground."],
        checklist: KIT,
      },
      {
        tone: "people",
        icon: "people",
        label: t("copyWhoToBring"),
        paragraphs: [
          t("copyGatherFamilyFriendsAndPetsNow", { destination: MOCK_DEST_AREA, distance: "0.6 mile east" }),
        ],
      },
    ],
    source: SOURCE,
  },
  "go-now": {
    level: "go-now",
    practice: false,
    kicker: t("copyTsunamiWarning"),
    headline: t("goNow"),
    subline: t("copyWithFamilyFriendsAboutMinutes", { minutes: 20, region: MOCK_REGION }),
    placeName: MOCK_REGION,
    inZone: true,
    inZoneText: t("inZone"),
    rows: [
      {
        tone: "people",
        icon: "people",
        label: t("copyGrabFamilyAndFriends"),
        sublabel: t("copyDonTPackLeaveNow"),
        paragraphs: [
          t("copyTakeFamilyAndFriendsWithYou", { destination: MOCK_DEST_AREA, distance: "0.6 mile east" }),
        ],
      },
      {
        tone: "why",
        icon: "info",
        label: t("copyWhyThisDecision"),
        paragraphs: [
          t("copyATsunamiWarningIsInEffect", { region: MOCK_REGION }),
          t("copySourceNwsTsunamiGovIssued12"),
        ],
      },
    ],
    source: SOURCE,
  },
  stay: {
    level: "stay",
    practice: false,
    kicker: t("copyTsunamiAdvisory"),
    headline: t("stay"),
    subline: t("copyStayAwayFromTheBeach"),
    placeName: MOCK_REGION,
    inZone: true,
    inZoneText: t("inZone"),
    rows: [
      {
        tone: "why",
        icon: "info",
        label: t("copyWhyThisAdvisory"),
        paragraphs: [
          t("copyADistantEarthquakeInTheAleutian"),
          t("copySourceNwsTsunamiGov"),
        ],
      },
      {
        tone: "pack",
        icon: "download",
        label: t("copyWhatToTakeIfYouLeave"),
        checklist: KIT,
      },
    ],
    source: { ...SOURCE, hazardText: t("copyHazardEventRegion", { event: "Tsunami advisory", region: MOCK_REGION }) },
  },
  "no-data": {
    level: "no-data",
    practice: false,
    kicker: "",
    headline: t("copyWeDonTHaveEnoughData"),
    placeName: MOCK_REGION,
    inZone: true,
    inZoneText: t("inZone"),
    rows: [
      {
        tone: "why",
        icon: "info",
        label: t("why"),
        paragraphs: [
          t("copyEvacupCouldNotMakeAStay"),
        ],
      },
    ],
    source: SOURCE,
  },
};

export const ALERT_DETAIL = {
  heading: t("copyGoNowToHighGround"),
  why: [
    t("copyATsunamiWarningIsInEffect2", { region: MOCK_REGION }),
    t("copyWalkingIsRecommendedAfterALong"),
  ],
  source: [
    t("copyNationalWeatherServiceNationalTsunamiWarning"),
    t("copyIssued1218PmPtDecember"),
    t("copyHazardEventRegion", { event: "Tsunami warning", region: MOCK_REGION }),
    t("copyEvacupIsACompanionToOfficial"),
  ],
};

/** Fixture coordinates and names for the M0 mock adapter (Seaside, OR test case). */
export const MOCK_ROUTE: RouteView = {
  destinationName: MOCK_DEST,
  placeName: MOCK_REGION,
  nextStep: { instruction: t("copyTurnRightOntoTheTrail") },
  walkMinutes: 12,
  walkMiles: 0.6,
  driveMinutes: 25,
  driveMiles: 1.1,
  usesTrail: true,
  notes: [
    t("copy06MileUsesATrail"),
    t("copyRoadsMayJamWalkingIsFaster"),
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
    name: MOCK_DEST_AREA,
    kind: "official",
    inZone: false,
    location: [-123.92, 45.99],
    detail:
      t("copyOfficialHighGround06Mile"),
  },
  {
    id: "custom-wahanna",
    name: "Friend's house on Wahanna Road",
    kind: "custom",
    inZone: false,
    location: [-123.93, 45.98],
    detail: t("copyYourPointOutsideTheTsunamiZone"),
  },
  {
    id: "custom-avenue-u",
    name: "Avenue U parking lot",
    kind: "custom",
    inZone: true,
    location: [-123.94, 45.97],
    detail:
      t("copy10MileSouthNearThe"),
  },
];

export const MOCK_PACK: MapPackStatus = {
  name: "seaside-mockup",
  regionName: MOCK_REGION,
  sizeLabel: t("copyExamplePackSize"),
  statusText: t("copyReadyOffline"),
  detail:
    t("copyReadyOfflineUpdatedToday914", { region: MOCK_REGION }),
  autoDownloadOnAlert: true,
  mapAttribution: "© OpenStreetMap",
  credits: [],
};
