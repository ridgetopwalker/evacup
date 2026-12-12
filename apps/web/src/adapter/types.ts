import type { AreaPack } from "../area/areaState";
import type { AreaSemanticsPresentation } from "../area/areaRegistry";
import type { RoutingGraph } from "@evacup/core";
import type {
  Decision,
  DecisionAction,
  DisclaimerSet,
  FloodPackData,
  LngLat,
  RouteResult,
  SafePoint,
  ZoneSemantics,
  ZoneStatus,
} from "@evacup/core";

/**
 * EvacUp UI adapter contract.
 *
 * The web UI talks to the shared core ONLY through `EvacCoreAdapter`. The core's
 * public types (`Decision`, `DecisionAction`, `LngLat`, `RouteResult`, `SafePoint`,
 * from @evacup/core at 1693aee, Stream A) are re-used directly; the view models
 * below are UI-facing presentation shapes (copy, row colors, labels) derived from
 * them. No rules, CAP parsing, geometry, pack reading or routing logic lives here.
 *
 * `createCoreAdapter` is the production adapter and calls those core functions.
 * `createMockAdapter` is a test/preview stand-in that still goes through
 * evaluateRules for flash-flood and distant-tsunami screens.
 */

export type { Decision, DecisionAction, LngLat, RouteResult, SafePoint };

/**
 * Decision levels shown by the UI. GO = leave within the time window; GO NOW = leave ASAP.
 * "safe" is the UI's no-active-alert home state (core: no GO/GO_NOW/STAY decision).
 */
export type DecisionLevel = "safe" | "stay" | "go" | "go-now" | "no-data";

/** No-GPS answer, or unknown when the question has not been answered. */
export type LowLyingState = true | false | "unknown";

export type LowLyingAnswer = "yes" | "no";

/** Options for getDecision, including flash-flood GPS / no-GPS inputs. */
export interface GetDecisionOpts {
  practice?: boolean;
  /** No-GPS answer. Omitted means unanswered; core then treats the location as low-lying. */
  lowLyingAnswer?: LowLyingAnswer;
  dismissFloodAsk?: boolean;
  /** When set, core assesses low-lying from floodPack (GPS path; no one-tap ask). */
  location?: LngLat;
  floodPack?: FloodPackData;
}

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

export type ScenarioId = "safe" | "stay" | "go" | "go-now" | "no-data" | "flash-flood" | "distant";

export interface AlertSource {
  /** e.g. "National Weather Service, National Tsunami Warning Center." */
  agency: string;
  /** Plain-language issue time in the device's time zone, e.g. "Issued 12:18 PM PST, Dec 3, 2026." */
  issuedText: string;
  /** e.g. "Hazard: Tsunami warning · <region>." */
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
  /** ISO time of the last successful T5 poll, when known. */
  lastHeardAt?: string;
  /** When set, this decision is for a flood (flash-flood) or tsunami presentation. */
  hazard?: "flood" | "tsunami";
  /** Flash-flood low-lying input: true, false, or unknown (no location / no answer). */
  lowLying?: LowLyingState;
  /** One-tap low-lying question, shown when location is unknown and the ask was not dismissed. */
  floodAsk?: {
    question: string;
    yesHref: string;
    noHref: string;
    dismissHref: string;
  };
  /** Distant-tsunami arrival window, shown as information (not a "leave within" delay). */
  arrivalWindowText?: string;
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
  /** Home maps card: a button that saves the bundled maps for offline use. */
  action?: "download-maps";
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
  /** Core maneuver when the wired router returned steps. */
  maneuver?: "start" | "continue" | "turn-left" | "turn-right" | "u-turn" | "arrive";
  /** Metres from this step to the next maneuver, from core. */
  distanceM?: number;
  /** OSM street name on the edge, when the graph has one. */
  edgeName?: string;
  coordinates?: LngLat;
  /** Street name from core RouteStep.name, when present. */
  name?: string;
  /** Road reference from core RouteStep.ref, when present. */
  ref?: string;
}

export interface RouteView {
  destinationName: string;
  placeName: string;
  nextStep: RouteStep;
  /** Full step list from the core router, when available. */
  steps?: RouteStep[];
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
  /** True when the core router returned no walking route. */
  noRoute?: boolean;
  outsideArea?: boolean;
  /** Zone status of the destination point, from core zone classification. */
  destinationInHazardZone?: boolean;
  /** Id of the destination point (official pack id or custom id). */
  destinationId?: string;
  /** True when the destination is a user-added point (not official data). */
  destinationCustom?: boolean;
}

export interface EvacPoint {
  id: string;
  name: string;
  kind: "official" | "custom";
  /** True when inside the hazard zone, false when outside, undefined when unknown (e.g. unlocated). */
  inZone?: boolean;
  detail: string;
  location?: LngLat;
  /** Pack tier for official points (2 = published local point with a distinct marker). */
  tier?: 1 | 2;
  /** Pack point kind for official points, e.g. assembly area (drives the tier-2 presentation). */
  pointKind?: SafePoint["kind"];
  /** Pack-provided point attribution. Never shown as a point source or agency line (credits/About only). */
  attribution?: string;
  /** Pack flag: the point lies inside a modeled hazard area. */
  insideModeledHazard?: boolean;
  /** Pack source identifier used to look up Lawyer-cleared source/agency lines (never by state). */
  sourceId?: string;
  /**
   * The matched manifest source's disclaimerSet and zone semantics (source evidence only,
   * never shown). A card rebuilt without line fields re-checks them so conflicting
   * evidence stays neutral there too.
   */
  sourceDisclaimerSet?: DisclaimerSet;
  sourceZoneSemantics?: ZoneSemantics;
  /**
   * Source line: the Lawyer-cleared source-ID profile line, only when every source
   * signal agrees. Omitted for unknown, conflicting and synthetic sources.
   */
  sourceLine?: string;
  /** Approximate-location notice (brochure profile line, or the tier-2 notice). */
  approximateLine?: string;
  /** Agency non-endorsement line when required by the point's source profile. */
  agencyLine?: string;
}

export interface PackCreditSection {
  heading?: string;
  paragraphs: string[];
  urls?: string[];
  fineprint?: string;
  /** This section's own agency profile, from its source ID or source metadata (never the pack's). */
  disclaimerSet?: DisclaimerSet;
  /**
   * Plain text without agency decoration, such as text from an unverified sidecar
   * or legacy manifest attribution without signed agency metadata.
   */
  unverified?: boolean;
}

export interface MapPackStatus {
  /** Pack id from the manifest. */
  name: string;
  /** Display name of the pack region, from attribution.json or the manifest region. */
  regionName: string;
  sizeLabel: string;
  statusText: string;
  detail: string;
  autoDownloadOnAlert: boolean;
  /** True after the user saved the maps for offline use on this device. */
  mapsSaved?: boolean;
  /** Short on-map attribution mark from the pack (e.g. "© OpenStreetMap"). */
  mapAttribution: string;
  credits: PackCreditSection[];
  nonAffiliation?: string;
  contact?: string;
  syntheticNote?: string;
  disclaimerSet?: DisclaimerSet;
  /** Zone semantics for credits, from the zone layer or signed manifest source metadata. */
  zoneSemantics?: ZoneSemantics;
  /** Unsigned manifest metadata vetoes the unprofiled legacy quote. */
  legacyQuoteVetoed?: boolean;
}

/** One licence or notice file shipped in the pack (THIRD-PARTY-NOTICES, LICENSE, font OFL). */
export interface LicenceDoc {
  /** Path inside the pack, e.g. "THIRD-PARTY-NOTICES". */
  path: string;
  title: string;
  /** Full text, unchanged. */
  text: string;
}

export interface WeatherHour {
  label: string;
  tempF: number;
  wind: string;
  summary: string;
}

/** Evacuation-relevant NWS weather strip. Live snapshot is a T6 stub until the poller lands. */
export interface WeatherView {
  source: string;
  asOfText: string;
  /** True when this strip is cached/sample and must not be shown as current live weather. */
  stale: boolean;
  stub: boolean;
  hours: WeatherHour[];
  /** Evacuation-relevant alerts only (tsunami, flood/coastal flood, evacuation order). */
  alerts: string[];
}

export interface GeoJsonFeatureCollection {
  type: "FeatureCollection";
  features: GeoJsonFeature[];
}

export interface GeoJsonFeature {
  type: "Feature";
  properties: Record<string, string | number | boolean | null>;
  geometry: {
    type: string;
    coordinates: unknown;
  };
}

export interface MapLayerData {
  pmtilesUrl: string;
  /** Raster image hillshade (synthetic sample pack). */
  hillshadeUrl?: string;
  /** Raster PMTiles hillshade (signed 5b94f74 pack). */
  hillshadePmtilesUrl?: string;
  /** GeoJSON contours (synthetic sample pack). */
  contours?: GeoJsonFeatureCollection;
  /** Vector PMTiles contours (signed 5b94f74 pack). */
  topoPmtilesUrl?: string;
  zones: GeoJsonFeatureCollection;
  safePoints: GeoJsonFeatureCollection;
  bounds: readonly [west: number, south: number, east: number, north: number];
  zoneSemantics?: ZoneSemantics;
  disclaimerSet?: DisclaimerSet;
  /**
   * The app's one resolved zone presentation (resolveAreaSemantics), set by the app
   * shell so the map zone layers use exactly what the legend and nav use, including
   * the neutral fail-closed result. Adapters never set it.
   */
  zonePresentation?: AreaSemanticsPresentation;
}

export interface EvacCoreAdapter {
  /** Current decision for a scenario. Uses @evacup/core evaluateRules when wired. */
  getDecision(scenario: ScenarioId, opts?: GetDecisionOpts): Promise<DecisionView>;
  getRoute(scenario: ScenarioId, start?: LngLat): Promise<RouteView>;
  /**
   * Route to one chosen point (official or custom) by id, from `start` (default: the pack default
   * location). Built on core `createRouter` with that point as the only destination; core is not changed.
   * A failure resolves to a `noRoute` view and leaves the active route untouched.
   */
  getRouteTo(pointId: string, start?: LngLat): Promise<RouteView>;
  /** The nearest official assembly area (the default destination). No effect on the active route. */
  getNearestPoint(start?: LngLat): Promise<EvacPoint | undefined>;
  listPoints(): Promise<EvacPoint[]>;
  addCustomPoint(input: { name: string; location?: LngLat }): Promise<EvacPoint>;
  getMapPack(): Promise<MapPackStatus>;
  /** Full licence and notice texts from the loaded pack, for About > Open-source licences. */
  getLicenceTexts(): Promise<LicenceDoc[]>;
  setAutoDownload(on: boolean): Promise<void>;
  getAlertDetail(scenario?: ScenarioId, opts?: { practice?: boolean }): Promise<AlertDetailView>;
  getWeather(): Promise<WeatherView>;
  getMapLayers(): Promise<MapLayerData>;
  /** Pack-center stand-in until live device GPS is wired; also used when a screen has no user location. */
  getDefaultLocation(): Promise<LngLat>;
  getAreaPack?(): Promise<AreaPack>;
  getAreaZoneStatus?(point: LngLat): Promise<ZoneStatus>;
  getPracticeGraph?(): Promise<RoutingGraph>;
  /** Same-origin pack files to store for offline maps. Empty when unknown. */
  listOfflineMapUrls(): Promise<string[]>;
  /** True after the user saved maps for offline use on this device. */
  isOfflineMapsSaved(): Promise<boolean>;
  /** Record that maps for this area are saved on this device. */
  markOfflineMapsSaved(): Promise<void>;
}

/** Official alert text, verbatim from the parsed CAP alert (never paraphrased). */
export interface OfficialAlertText {
  /** The CAP message identifier, when available. */
  id?: string;
  /** e.g. "National Tsunami Warning Center alert:" */
  sourceLabel: string;
  /** "As of" time in the device's time zone, from the CAP sent time. */
  asOfText: string;
  /** The CAP info expiration time, when provided. */
  expiresAt?: string;
  headline?: string;
  description?: string;
  instruction?: string;
  /** Exercise/Test alerts are labeled practice. */
  practice: boolean;
  /** CAP info.event, verbatim (e.g. "Tsunami Advisory"). */
  event?: string;
}

/** Official-alert detail shown on #/alert. Comes from the adapter, never hardcoded in the screen. */
export interface AlertDetailView {
  /** Verbatim official alert text, when an alert applies. Absent on the no-data state. */
  officialAlert?: OfficialAlertText;
  /** True when the alert feed is stale or failed: show "follow local officials", never an all-clear. */
  feedStale?: boolean;
  /** ISO time of the last successful T5 poll, when known. Absent while T5 is stubbed. */
  lastHeardAt?: string;
  /** Presentation level used to style the heading (e.g. red NOW). */
  headingLevel: DecisionLevel;
  heading: string;
  why: string[];
  sourceParagraphs: string[];
  officialUrl: string;
  officialLabel: string;
}
