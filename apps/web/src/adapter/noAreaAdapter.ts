import { t } from "../i18n/en";
import { parseCustomPoints } from "./customPoints";
import { browserStore, readBoolean, readJson, type KeyValueStore } from "./storage";
import type {
  AlertDetailView,
  DecisionView,
  EvacCoreAdapter,
  EvacPoint,
  LngLat,
  MapPackStatus,
  RouteView,
  ScenarioId,
} from "./types";

const POINTS_KEY = "evacup.points.custom.v1";
const AUTO_DL_KEY = "evacup.settings.autoDownload.v1";

export function createNoAreaAdapter(store: KeyValueStore = browserStore()): EvacCoreAdapter {
  const noDataSource = {
    agency: t("officialAlertGeneric"),
    issuedText: t("lastUpdateUnknown"),
    hazardText: "",
    officialUrl: "https://www.tsunami.gov/",
    officialLabel: t("copyViewOfficialAlertOnTsunamiGov"),
  };

  const noDataDecision = (practice: boolean): DecisionView => ({
    level: "no-data",
    practice,
    kicker: "",
    headline: t("copyWeDonTHaveEnoughData"),
    placeName: "",
    inZone: false,
    inZoneText: "",
    rows: [
      {
        tone: "why",
        icon: "info",
        label: t("why"),
        paragraphs: [t("copyEvacupCouldNotMakeAStay")],
      },
    ],
    source: noDataSource,
  });

  const emptyRoute = (start?: LngLat): RouteView => {
    const pt: LngLat = start ?? [0, 0];
    return {
      destinationName: t("highGround"),
      placeName: "",
      nextStep: { instruction: t("followOfficials") },
      walkMinutes: 0,
      walkMiles: 0,
      driveMinutes: 0,
      driveMiles: 0,
      usesTrail: false,
      notes: [t("noRoute")],
      start: pt,
      end: pt,
      geometry: [],
      noRoute: true,
    };
  };

  return {
    async getAreaPack() {
      return { packId: "", region: "" };
    },
    async getDecision(_scenario: ScenarioId, opts) {
      return noDataDecision(Boolean(opts?.practice));
    },
    async getRoute(_scenario?: ScenarioId, start?: LngLat) {
      return emptyRoute(start);
    },
    async getRouteTo(_pointId: string, start?: LngLat) {
      return emptyRoute(start);
    },
    async getNearestPoint() {
      return undefined;
    },
    async listPoints() {
      return parseCustomPoints(readJson(store, POINTS_KEY));
    },
    async addCustomPoint({ name, location }) {
      const clean = name.trim().slice(0, 80);
      const point: EvacPoint = {
        id: `custom-${Date.now().toString(36)}`,
        name: clean,
        kind: "custom",
        ...(location ? { location } : {}),
        detail: "",
      };
      const custom = parseCustomPoints(readJson(store, POINTS_KEY));
      custom.push(point);
      store.set(POINTS_KEY, JSON.stringify(custom));
      return point;
    },
    async getMapPack(): Promise<MapPackStatus> {
      const auto = readBoolean(store, AUTO_DL_KEY, false);
      return {
        name: "",
        regionName: "",
        sizeLabel: "",
        statusText: "",
        detail: "",
        autoDownloadOnAlert: auto,
        mapAttribution: "",
        credits: [],
      };
    },
    async getLicenceTexts() {
      return [];
    },
    async setAutoDownload(on: boolean) {
      store.set(AUTO_DL_KEY, JSON.stringify(on));
    },
    async getAlertDetail(): Promise<AlertDetailView> {
      return {
        headingLevel: "no-data",
        heading: t("copyWeDonTHaveEnoughData"),
        why: [t("alertFeedStale"), t("followLocalOfficials")],
        sourceParagraphs: [t("lastUpdateUnknown")],
        officialUrl: "https://www.tsunami.gov/",
        officialLabel: t("copyViewOfficialAlertOnTsunamiGov"),
        feedStale: true,
      };
    },
    async getWeather() {
      return {
        source: "",
        asOfText: "",
        stale: true,
        stub: true,
        stubNote: "",
        hours: [],
        alerts: [],
      };
    },
    async getMapLayers() {
      return {
        pmtilesUrl: "",
        hillshadeUrl: "",
        contours: { type: "FeatureCollection" as const, features: [] },
        zones: { type: "FeatureCollection" as const, features: [] },
        safePoints: { type: "FeatureCollection" as const, features: [] },
        bounds: [0, 0, 0, 0] as const,
      };
    },
    async getDefaultLocation() {
      return [0, 0];
    },
    async listOfflineMapUrls() {
      return [];
    },
    async isOfflineMapsSaved() {
      return false;
    },
    async markOfflineMapsSaved() {},
  };
}
