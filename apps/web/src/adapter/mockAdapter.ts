import type { AlertDetailView, EvacCoreAdapter, EvacPoint, MapPackStatus, ScenarioId } from "./types";
import { t } from "../i18n/en";
import { evaluateRules, rulesV1 } from "@evacup/core";
import { DISTANT_WINDOW_MINUTES, presentDistantTsunami, presentFlashFlood } from "./floodDistant";
import { SYNTHETIC_FLASH_FLOOD_ALERT, SYNTHETIC_TSUNAMI_WARNING_ALERT } from "./floodFixtures";
import { centerOfBounds } from "./packGeo";
import { ALERT_DETAIL, MOCK_BOUNDS, MOCK_DECISIONS, MOCK_PACK, MOCK_POINTS, MOCK_ROUTE } from "./mockData";
import { browserStore, readBoolean, readJson, type KeyValueStore } from "./storage";

const POINTS_KEY = "evacup.points.custom.v1";
const AUTO_DL_KEY = "evacup.settings.autoDownload.v1";

export function parseCustomPoints(raw: unknown): EvacPoint[] {
  if (!Array.isArray(raw)) return [];
  const out: EvacPoint[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const p = item as Record<string, unknown>;
    if (typeof p.id !== "string" || typeof p.name !== "string") continue;
    if (p.kind !== "official" && p.kind !== "custom") continue;
    if ((p.inZone !== undefined && typeof p.inZone !== "boolean") || typeof p.detail !== "string") continue;
    const point: EvacPoint = {
      id: p.id,
      name: p.name,
      kind: p.kind,
      ...(typeof p.inZone === "boolean" ? { inZone: p.inZone } : {}),
      detail: p.detail,
    };
    const loc = p.location;
    if (Array.isArray(loc) && loc.length === 2 && loc.every((n) => typeof n === "number" && Number.isFinite(n))) {
      point.location = [loc[0] as number, loc[1] as number];
    }
    out.push(point);
  }
  return out;
}

/**
 * STUB: replace with @evacup/core (packages/core). Returns fixed example data.
 * Custom points and the auto-download setting are kept only in this browser.
 */
export function createMockAdapter(store: KeyValueStore = browserStore()): EvacCoreAdapter {
  return {
    async getDecision(scenario: ScenarioId, opts) {
      if (scenario === "flash-flood") {
        const practice = Boolean(opts?.practice);
        const hasGps = opts?.location !== undefined;
        const alert = practice
          ? { ...SYNTHETIC_FLASH_FLOOD_ALERT, status: "Exercise" as const, isLive: false }
          : SYNTHETIC_FLASH_FLOOD_ALERT;
        const coreDecision = evaluateRules(rulesV1, {
          hazard: "flood",
          ...(hasGps && opts?.location !== undefined ? { location: opts.location } : {}),
          zoneStatus: "unknown",
          officialOrderPresent: false,
          alerts: [alert],
          feltStrongShaking: false,
          dataFreshness: { alerts: "fresh", pack: "fresh" },
          mode: practice ? "simulation" : "live",
          ...(hasGps && opts?.floodPack ? { floodPack: opts.floodPack } : {}),
          ...(opts?.lowLyingAnswer ? { lowLyingAnswer: opts.lowLyingAnswer } : {}),
        });
        return presentFlashFlood(coreDecision, {
          practice,
          hasGps,
          lowLyingAnswer: opts?.lowLyingAnswer,
          dismissFloodAsk: opts?.dismissFloodAsk,
          placeName: MOCK_PACK.regionName,
        });
      }
      if (scenario === "distant") {
        const practice = Boolean(opts?.practice);
        const alert = practice
          ? { ...SYNTHETIC_TSUNAMI_WARNING_ALERT, status: "Exercise" as const, isLive: false }
          : SYNTHETIC_TSUNAMI_WARNING_ALERT;
        const coreDecision = evaluateRules(rulesV1, {
          hazard: "tsunami",
          zoneStatus: "inside",
          officialOrderPresent: false,
          alerts: [alert],
          feltStrongShaking: false,
          dataFreshness: { alerts: "fresh", pack: "fresh" },
          mode: practice ? "simulation" : "live",
          tsunamiSource: "distant",
          timeWindowMinutes: DISTANT_WINDOW_MINUTES,
        });
        return presentDistantTsunami(coreDecision, { practice, placeName: MOCK_PACK.regionName });
      }
      const d = MOCK_DECISIONS[scenario as Exclude<ScenarioId, "flash-flood" | "distant">];
      return { ...structuredClone(d), practice: Boolean(opts?.practice) || d.practice };
    },
    async getAreaPack() { return { packId: "mock", region: "Seaside, OR" }; },
    async getRoute(_scenario?: ScenarioId) {
      return structuredClone(MOCK_ROUTE);
    },
    async getRouteTo(pointId: string) {
      const pts = [...MOCK_POINTS, ...parseCustomPoints(readJson(store, POINTS_KEY))];
      const p = pts.find((x) => x.id === pointId);
      const base = structuredClone(MOCK_ROUTE);
      if (!p) return { ...base, noRoute: true };
      return { ...base, destinationName: p.name, destinationId: p.id, destinationCustom: p.kind === "custom", destinationInHazardZone: p.inZone };
    },
    async getNearestPoint() {
      return structuredClone(MOCK_POINTS.find((p) => p.kind === "official" && p.location));
    },
    async listPoints() {
      const custom = parseCustomPoints(readJson(store, POINTS_KEY));
      return [...structuredClone(MOCK_POINTS), ...custom];
    },
    async addCustomPoint({ name, location }) {
      const clean = name.trim().slice(0, 80);
      const point: EvacPoint = {
        id: `custom-${Date.now().toString(36)}`,
        name: clean,
        kind: "custom",
        ...(location ? { inZone: false, location } : {}),
        detail: "Your point. Stored only on this device.",
      };
      const custom = parseCustomPoints(readJson(store, POINTS_KEY));
      custom.push(point);
      store.set(POINTS_KEY, JSON.stringify(custom));
      return point;
    },
    async getMapPack(): Promise<MapPackStatus> {
      const auto = readBoolean(store, AUTO_DL_KEY, MOCK_PACK.autoDownloadOnAlert);
      return { ...MOCK_PACK, autoDownloadOnAlert: auto };
    },
    async getLicenceTexts() {
      return [];
    },
    async setAutoDownload(on: boolean) {
      store.set(AUTO_DL_KEY, JSON.stringify(on));
    },
    async getWeather() {
      return {
        source: "National Weather Service",
        asOfText: "Sample",
        stale: true,
        stub: true,
        stubNote: "STUB",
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
        bounds: MOCK_BOUNDS,
      };
    },
    async getDefaultLocation() {
      return MOCK_ROUTE.start ?? centerOfBounds(MOCK_BOUNDS);
    },

    async listOfflineMapUrls() {
      return [];
    },

    async isOfflineMapsSaved() {
      return false;
    },

    async markOfflineMapsSaved() {
      /* mock has no pack files to save */
    },

    async getAlertDetail(scenario: ScenarioId = "go-now"): Promise<AlertDetailView> {
      const key = scenario === "flash-flood" || scenario === "distant" ? "go-now" : scenario;
      const d = MOCK_DECISIONS[key] ?? MOCK_DECISIONS["go-now"];
      const links = { officialUrl: d.source.officialUrl, officialLabel: d.source.officialLabel };
      if (scenario === "no-data" || d.level === "no-data") {
        return {
          headingLevel: "no-data",
          heading: d.headline,
          why: d.rows.find((r) => r.tone === "why")?.paragraphs?.slice() ?? [
            t("alertFeedStale"),
            t("followLocalOfficials"),
          ],
          sourceParagraphs: [t("lastUpdateUnknown")],
          ...links,
          feedStale: true,
        };
      }
      if (scenario === "safe" || d.level === "safe") {
        return {
          headingLevel: "safe",
          heading: d.headline,
          why: [t("alertDetailSafeWhy")],
          sourceParagraphs: [t("alertDetailSafeSource")],
          ...links,
          feedStale: false,
        };
      }
      const level = d.level === "go" || d.level === "stay" ? d.level : "go-now";
      if (scenario === "go-now") {
        return {
          headingLevel: "go-now",
          heading: ALERT_DETAIL.heading,
          why: [...ALERT_DETAIL.why],
          sourceParagraphs: [...ALERT_DETAIL.source],
          ...links,
        };
      }
      return {
        headingLevel: level,
        heading: level === "go" ? "GO to high ground" : level === "stay" ? "STAY" : ALERT_DETAIL.heading,
        why: d.rows.find((r) => r.tone === "why")?.paragraphs?.slice() ?? [...ALERT_DETAIL.why],
        sourceParagraphs: [d.source.agency, d.source.issuedText, d.source.hazardText],
        ...links,
      };
    },
  };
}
