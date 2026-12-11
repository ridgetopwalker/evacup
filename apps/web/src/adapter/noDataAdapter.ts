import type { LngLat } from "@evacup/core";
import { t } from "../i18n/en";
import { browserStore, readBoolean, type KeyValueStore } from "./storage";
import type {
  AlertDetailView,
  DecisionView,
  EvacCoreAdapter,
  EvacPoint,
  MapLayerData,
  MapPackStatus,
  RouteView,
  ScenarioId,
  WeatherView,
} from "./types";

const AUTO_DL_KEY = "evacup.settings.autoDownload.v1";

/**
 * Production fail-closed adapter used when the offline pack or alert fixtures
 * fail to load. Shows no mock region name, no fixture alerts, and no points —
 * only the no-data / follow-official-instructions view.
 */
export function createNoDataAdapter(store: KeyValueStore = browserStore()): EvacCoreAdapter {
  const noDataDecision = (practice = false): DecisionView => ({
    level: "no-data",
    practice,
    coreDecision: {
      action: "NO_DATA",
      mode: null,
      reasons: [t("followOfficials")],
      citationIds: [],
      matchedRuleId: null,
    },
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
        paragraphs: [t("alertFeedStale"), t("followLocalOfficials")],
      },
    ],
    source: {
      agency: t("officialAlertGeneric").replace(/:$/, "."),
      issuedText: t("lastUpdateUnknown"),
      hazardText: "",
      officialUrl: "https://www.tsunami.gov/",
      officialLabel: t("copyViewOfficialAlertOnTsunamiGov"),
    },
  });

  const noRoute = (start?: LngLat): RouteView => {
    const pos: LngLat = start ?? [0, 0];
    return {
      destinationName: t("highGround"),
      placeName: "",
      nextStep: { instruction: t("followOfficials") },
      walkMinutes: 0,
      walkMiles: 0,
      driveMinutes: 0,
      driveMiles: 0,
      usesTrail: false,
      notes: [t("followOfficials")],
      start: pos,
      end: pos,
      geometry: [],
      noRoute: true,
    };
  };

  return {
    async getAreaPack() {
      return { packId: "", region: "" };
    },
    async getAreaZoneStatus() {
      return "unknown";
    },
    async getDecision(_scenario: ScenarioId, opts) {
      return noDataDecision(Boolean(opts?.practice));
    },
    async getRoute(_scenario?: ScenarioId, start?: LngLat) {
      return noRoute(start);
    },
    async getRouteTo(_pointId: string, start?: LngLat) {
      return noRoute(start);
    },
    async getNearestPoint() {
      return undefined;
    },
    async listPoints(): Promise<EvacPoint[]> {
      return [];
    },
    async addCustomPoint({ name, location }): Promise<EvacPoint> {
      return {
        id: `custom-${Date.now().toString(36)}`,
        name: name.trim().slice(0, 80),
        kind: "custom",
        detail: t("customPointDetail"),
        ...(location ? { location } : {}),
      };
    },
    async getMapPack(): Promise<MapPackStatus> {
      return {
        name: "",
        regionName: "",
        sizeLabel: "",
        statusText: t("copyWeDonTHaveEnoughData"),
        detail: t("followOfficials"),
        autoDownloadOnAlert: readBoolean(store, AUTO_DL_KEY, true),
        mapsSaved: false,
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
        why: [t("alertFeedStale"), t("followLocalOfficials"), t("alertDetailNoDataWhy")],
        sourceParagraphs: [t("lastUpdateUnknown")],
        officialUrl: "https://www.tsunami.gov/",
        officialLabel: t("copyViewOfficialAlertOnTsunamiGov"),
        feedStale: true,
      };
    },
    async getWeather(): Promise<WeatherView> {
      return {
        source: "National Weather Service",
        asOfText: t("lastUpdateUnknown"),
        stale: true,
        stub: true,
        stubNote: "",
        hours: [],
        alerts: [],
      };
    },
    async getMapLayers(): Promise<MapLayerData> {
      return {
        pmtilesUrl: "",
        zones: { type: "FeatureCollection", features: [] },
        safePoints: { type: "FeatureCollection", features: [] },
        bounds: [0, 0, 0, 0],
      };
    },
    async getDefaultLocation(): Promise<LngLat> {
      return [0, 0];
    },
    async listOfflineMapUrls() {
      return [];
    },
    async isOfflineMapsSaved() {
      return false;
    },
    async markOfflineMapsSaved() {
      // No pack loaded.
    },
  };
}
