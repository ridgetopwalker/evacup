import type { Decision, DecisionAction, LngLat, RouteResult, SafePoint } from "@evacup/core";

/**
 * EvacUp UI adapter contract.
 *
 * The web UI talks to the shared core ONLY through `EvacCoreAdapter`. The core's
 * public types (`Decision`, `DecisionAction`, `LngLat`, `RouteResult`, `SafePoint`,
 * from @evacup/core at 1693aee, Stream A) are re-used directly; the view models
 * below are UI-facing presentation shapes (copy, row colors, labels) derived from
 * them. No rules, CAP parsing, geometry, pack reading or routing logic lives here.
 *
 * STUB: `createMockAdapter` returns fixed example data until the core functions
 * (evaluateRules, createRouter, createPackReader) are implemented by Stream A.
 */

export type { Decision, DecisionAction, LngLat, RouteResult, SafePoint };

/**
 * Decision levels shown by the UI. GO = leave within the time window; GO NOW = leave ASAP.
 * "safe" is the UI's no-active-alert home state (core: no GO/GO_NOW/STAY decision).
 */
export type DecisionLevel = "safe" | "stay" | "go" | "go-now" | "no-data";

/** Maps the core's DecisionAction to the UI level. Presentation only. */
export function levelFromAction(action: DecisionAction): DecisionLevel {
  switch (action) {
    case "GO":
      return "go";
    case "GO_NOW":
      return "go-now";
    case "STAY":
      return "stay";
    case "NO_DATA":
      return "no-data";
  }
}

export type ScenarioId = "safe" | "stay" | "go" | "go-now" | "no-data";

export interface AlertSource {
  /** e.g. "National Weather Service, National Tsunami Warning Center." */
  agency: string;
  /** Plain-language issue time, e.g. "Issued 12:18 PM PT, December 3, 2026." */
  issuedText: string;
  /** e.g. "Hazard: Tsunami warning · Seaside, Oregon." */
  hazardText: string;
  /** Official source link (tsunami.gov). */
  officialUrl: string;
  officialLabel: string;
}

export interface ChecklistItem {
  label: string;
}

export interface DecisionView {
  level: DecisionLevel;
  /** True when this decision came from a simulated (CAP status Exercise) alert. */
  practice: boolean;
  /** The core decision this view was built from, when there is an active alert. */
  coreDecision?: Decision;
  /** Kicker, e.g. "Tsunami warning". */
  kicker: string;
  /** Headline, e.g. "GO", "GO NOW", "STAY", or safe status text. */
  headline: string;
  /** Time window in plain language, e.g. "Leave within ~1 hr". */
  windowText?: string;
  /** Secondary line under the headline. */
  subline?: string;
  placeName: string;
  /** Whether the current place is inside the tsunami zone (core: point-in-zone). */
  inZone: boolean;
  inZoneText: string;
  rows: DecisionRow[];
  source: AlertSource;
}

export const ROW_TONES = [
  "why",
  "pack",
  "people",
  "maps",
  "points",
  "source",
  "zone",
  "route",
  "settings",
] as const;

export type RowTone = (typeof ROW_TONES)[number];

export interface DecisionRow {
  tone: RowTone;
  icon: IconName;
  label: string;
  sublabel?: string;
  paragraphs?: string[];
  checklist?: ChecklistItem[];
  /** When set, the row is a link to another screen instead of an accordion. */
  href?: string;
}

export type IconName =
  | "check"
  | "pin"
  | "download"
  | "people"
  | "info"
  | "warning"
  | "up-arrow"
  | "waves"
  | "plus"
  | "back"
  | "external"
  | "chevron";

export interface RouteStep {
  instruction: string;
}

export interface RouteView {
  destinationName: string;
  placeName: string;
  nextStep: RouteStep;
  walkMinutes: number;
  walkMiles: number;
  driveMinutes: number;
  driveMiles: number;
  usesTrail: boolean;
  notes: string[];
  start: LngLat;
  end: LngLat;
  /** Route polyline as returned by the core router (mock in M0). */
  geometry: LngLat[];
  /** Optional foot-trail segment (dashed). */
  trailGeometry?: LngLat[];
}

export interface EvacPoint {
  id: string;
  name: string;
  kind: "official" | "custom";
  inZone: boolean;
  detail: string;
  location?: LngLat;
}

export interface MapPackStatus {
  name: string;
  sizeLabel: string;
  statusText: string;
  detail: string;
  autoDownloadOnAlert: boolean;
}

export interface EvacCoreAdapter {
  /** Current decision for a scenario. Mock data in M0. */
  getDecision(scenario: ScenarioId, opts?: { practice?: boolean }): Promise<DecisionView>;
  getRoute(scenario: ScenarioId): Promise<RouteView>;
  listPoints(): Promise<EvacPoint[]>;
  addCustomPoint(input: { name: string }): Promise<EvacPoint>;
  getMapPack(): Promise<MapPackStatus>;
  setAutoDownload(on: boolean): Promise<void>;
  getAlertDetail(scenario?: ScenarioId): Promise<AlertDetailView>;
}

/** Official-alert detail shown on #/alert. Comes from the adapter, never hardcoded in the screen. */
export interface AlertDetailView {
  /** Presentation level used to style the heading (e.g. red NOW). */
  headingLevel: DecisionLevel;
  heading: string;
  why: string[];
  sourceParagraphs: string[];
  officialUrl: string;
  officialLabel: string;
}
