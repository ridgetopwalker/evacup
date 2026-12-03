import type { EvacCoreAdapter, EvacPoint, MapPackStatus, ScenarioId } from "./types";
import { MOCK_DECISIONS, MOCK_PACK, MOCK_POINTS, MOCK_ROUTE } from "./mockData";
import { browserStore, readJson, type KeyValueStore } from "./storage";

const POINTS_KEY = "evacup.points.custom.v1";
const AUTO_DL_KEY = "evacup.settings.autoDownload.v1";

/**
 * STUB: replace with @evacup/core (packages/core). Returns fixed example data.
 * Custom points and the auto-download setting are kept only in this browser.
 */
export function createMockAdapter(store: KeyValueStore = browserStore()): EvacCoreAdapter {
  return {
    async getDecision(scenario: ScenarioId, opts) {
      const d = MOCK_DECISIONS[scenario];
      return { ...structuredClone(d), practice: Boolean(opts?.practice) || d.practice };
    },
    async getRoute() {
      return structuredClone(MOCK_ROUTE);
    },
    async listPoints() {
      const custom = readJson<EvacPoint[]>(store, POINTS_KEY, []);
      return [...structuredClone(MOCK_POINTS), ...custom];
    },
    async addCustomPoint({ name }) {
      const clean = name.trim().slice(0, 80);
      const point: EvacPoint = {
        id: `custom-${Date.now().toString(36)}`,
        name: clean,
        kind: "custom",
        inZone: false,
        detail: "Your point. Stored only on this device.",
      };
      const custom = readJson<EvacPoint[]>(store, POINTS_KEY, []);
      custom.push(point);
      store.set(POINTS_KEY, JSON.stringify(custom));
      return point;
    },
    async getMapPack(): Promise<MapPackStatus> {
      const auto = readJson<boolean>(store, AUTO_DL_KEY, MOCK_PACK.autoDownloadOnAlert);
      return { ...MOCK_PACK, autoDownloadOnAlert: auto };
    },
    async setAutoDownload(on: boolean) {
      store.set(AUTO_DL_KEY, JSON.stringify(on));
    },
  };
}
