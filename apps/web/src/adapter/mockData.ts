import { t } from "../i18n/en";
import type { DecisionView, MapPackStatus, RouteView, ScenarioId, EvacPoint } from "./types";

/** STUB: example data from the approved mockups (Seaside, OR) until @evacup/core is implemented. */

const SOURCE = {
  agency: t("copyNationalWeatherServiceNationalTsunamiWarning"),
  issuedText: t("copyIssued1218PmPtDecember"),
  hazardText: t("copyHazardTsunamiWarningSeasideOregon"),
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
    placeName: t("placeSeaside"),
    inZone: true,
    inZoneText: t("inZone"),
    rows: [
      {
        tone: "zone",
        icon: "pin",
        label: t("placeSeaside"),
        sublabel: t("inZone"),
        paragraphs: [
          t("copyYouAreInsideTheTsunamiEvacuation"),
        ],
      },
      {
        tone: "maps",
        icon: "download",
        label: t("copyMapsReady52Mb"),
        sublabel: t("copyOregonWashingtonCoast"),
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
    windowText: t("copyLeaveWithin1HrSeasideOr"),
    placeName: t("placeSeaside"),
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
          t("copyGatherFamilyFriendsAndPetsNow"),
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
    subline: t("copyWithFamilyFriendsAbout20Min"),
    placeName: t("placeSeaside"),
    inZone: true,
    inZoneText: t("inZone"),
    rows: [
      {
        tone: "people",
        icon: "people",
        label: t("copyGrabFamilyAndFriends"),
        sublabel: t("copyDonTPackLeaveNow"),
        paragraphs: [
          t("copyTakeFamilyAndFriendsWithYou"),
        ],
      },
      {
        tone: "why",
        icon: "info",
        label: t("copyWhyThisDecision"),
        paragraphs: [
          t("copyATsunamiWarningIsInEffect"),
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
    placeName: t("placeSeaside"),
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
    source: { ...SOURCE, hazardText: t("copyHazardTsunamiAdvisorySeasideOregon") },
  },
  "no-data": {
    level: "no-data",
    practice: false,
    kicker: "",
    headline: t("copyWeDonTHaveEnoughData"),
    placeName: t("placeSeaside"),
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
    t("copyATsunamiWarningIsInEffect2"),
    t("copyWalkingIsRecommendedAfterALong"),
  ],
  source: [
    t("copyNationalWeatherServiceNationalTsunamiWarning"),
    t("copyIssued1218PmPtDecember"),
    t("copyHazardTsunamiWarningSeasideOregon"),
    t("copyEvacupIsACompanionToOfficial"),
  ],
};

/** Approximate Seaside, OR coordinates (example data). */
export const MOCK_ROUTE: RouteView = {
  destinationName: t("copySeasideHeights"),
  placeName: t("placeSeaside"),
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
    name: t("copySeasideHeightsAssemblyArea"),
    kind: "official",
    inZone: false,
    detail:
      t("copyOfficialHighGround06Mile"),
  },
  {
    id: "custom-wahanna",
    name: t("copyFriendSHouseOnWahannaRoad"),
    kind: "custom",
    inZone: false,
    detail: t("copyYourPointOutsideTheTsunamiZone"),
  },
  {
    id: "custom-avenue-u",
    name: t("copyAvenueUParkingLot"),
    kind: "custom",
    inZone: true,
    detail:
      t("copy10MileSouthNearThe"),
  },
];

export const MOCK_PACK: MapPackStatus = {
  name: t("copyOregonWashingtonCoast"),
  regionName: t("placeSeaside"),
  sizeLabel: t("copy52Mb"),
  statusText: t("copyReadyOffline"),
  detail:
    t("copyReadyOfflineUpdatedToday914"),
  autoDownloadOnAlert: true,
  mapAttribution: "© OpenStreetMap",
  credits: [],
};
