import type { AreaNames } from "@evacup/core";
import { isOutsidePackBounds } from "../nav/navNotices";
import {
  classifyZoneLocation,
  createPackReader,
  createRouter,
  evaluateRules,
  parseCapXml,
  rulesV1,
  type AreaGeometry,
  type CapAlert,
  type DisclaimerSet,
  type LngLat,
  type PackFreshness,
  type PackManifest,
  type PackSignatureVerifier,
  type RouteResult,
  type PackSource,
  type SafePoint,
  type Zone,
  type ZoneSemantics,
  type ZoneStatus,
} from "@evacup/core";
import { tier2PointPresentation } from "../area/areaRegistry";
import { officialSourceLabel } from "./sourceLabel";
import { arrivalWindowInfo, DISTANT_WINDOW_MINUTES, presentDistantTsunami, presentFlashFlood } from "./floodDistant";
import {
  detectDisclaimerSet,
  loadPackAttribution,
  packSizeLabel,
  resolvePackCredits,
  type ResolvedPackCredits,
} from "./packCredits";
import { centerOfBounds, packViewBounds, type PackBounds } from "./packGeo";
import { packSizePaths } from "./packAssets";
import { testToolsEnabled } from "../testing/testBuild";
import { formatPtAsOf } from "../ui/time";
import { parseCustomPoints } from "./customPoints";
import { decisionTemplate } from "./decisionTemplates";
import { officialPointLinesFor, type OfficialPointLines } from "./pointSourceLines";
import { autoAddedOfficialPoints, isDeepInsideDangerZone, isOfficialBorderPoint } from "./officialPointHazard";
import { browserStore, readBoolean, readJson, type KeyValueStore } from "./storage";
import type {
  AlertDetailView,
  DecisionLevel,
  DecisionView,
  EvacCoreAdapter,
  EvacPoint,
  GeoJsonFeatureCollection,
  MapLayerData,
  MapPackStatus,
  PracticeRouteView,
  RouteView,
  ScenarioId,
  OfficialAlertText,
  WeatherView,
  LicenceDoc,
} from "./types";
import { levelFromAction } from "./types";
import { t } from "../i18n/en";
import { navCopy } from "../nav/navCopy";

/**
 * Union of the pack's tsunami evacuation zones (Local and Distant) into one
 * MultiPolygon. Presentation/zone-status input only; geometry math stays in core.
 */
function unionAreas(geoms: readonly AreaGeometry[]): AreaGeometry | undefined {
  const coords = geoms.flatMap((g) => (g.type === "Polygon" ? [g.coordinates] : [...g.coordinates]));
  if (coords.length === 0) return undefined;
  return { type: "MultiPolygon", coordinates: coords };
}

const POINTS_KEY = "evacup.points.custom.v1";

/**
 * Custom points remember which area pack they were saved on ("packId" on the stored entry), so a
 * point dropped on the Long Beach, WA map never shows up on another area's map. They stay in the
 * one existing list (POINTS_KEY). Points saved by older builds have no packId; they are shown on
 * every pack, exactly as before, so nobody loses a point they already saved.
 */
type StoredCustomPoint = EvacPoint & { packId?: string };

function readStoredCustomPoints(store: KeyValueStore): StoredCustomPoint[] {
  const raw = readJson(store, POINTS_KEY);
  const parsed = parseCustomPoints(raw);
  if (!Array.isArray(raw)) return parsed;
  // parseCustomPoints drops unknown fields, so copy each kept entry's packId back by id.
  const packOf = new Map<string, string>();
  for (const item of raw) {
    const r = item as { id?: unknown; packId?: unknown } | null;
    if (r && typeof r.id === "string" && typeof r.packId === "string") packOf.set(r.id, r.packId);
  }
  return parsed.map((p) => (packOf.has(p.id) ? { ...p, packId: packOf.get(p.id) } : p));
}

const AUTO_DL_KEY = "evacup.settings.autoDownload.v1";
const MAPS_SAVED_KEY = "evacup.maps.saved.v1";

const METERS_PER_MILE = 1609.344;

export interface CoreAdapterOptions {
  pack: PackSource;
  alerts?: {
    warningXml: string;
    advisoryXml: string;
    exerciseXml: string;
    flashFloodXml?: string;
  };
  contours?: GeoJsonFeatureCollection;
  pmtilesUrl: string;
  hillshadeUrl?: string;
  hillshadePmtilesUrl?: string;
  topoPmtilesUrl?: string;
  store?: KeyValueStore;
  /** Byte length of the bundled pack files, used for the maps-row size label. */
  packSizeBytes?: number;
  /** When set, the pack manifest (and files on load) must verify. */
  verifySignature?: PackSignatureVerifier;
  /** Required to accept a schemaVersion 3 pack. An Ed25519-only verifier rejects v3. */
  verifyHybrid?: (payload: Uint8Array, manifest: PackManifest) => Promise<boolean>;
  /** Clock used for schemaVersion 3 expiry reporting. Defaults to the current time. */
  now?: string;
  /** Default true so existing synthetic-sample tests keep working. */
  allowUnsigned?: boolean;
}


/**
 * Formats the detail string for an official assembly area row from its merged
 * source-ID / tier-2 lines (officialPointLinesFor).
 */
function officialPointDetail(
  lines: OfficialPointLines | undefined,
  tier: SafePoint["tier"],
  credits: Pick<ResolvedPackCredits, "syntheticNote">,
): string {
  // Do not show the raw pack kind slug (e.g. "assembly-area"). Source/agency lines
  // are keyed strictly by source ID, with no DOGAMI fallback for unknown or synthetic
  // sources. pointCard.ts strips these lines from the detail and shows each once in
  // its own card row.
  //
  // Status copy (Lawyer item 4, 2026-12-10): a point with no source profile (a
  // profile always supplies a source line) that is tier 1, or that has no tier-2
  // notice at all, is never called "Official". It shows "Assembly area. Source not
  // confirmed. Check with local officials.", followed only by the approximate-
  // location line its kind adds, if any. No sample-pack note is appended: a pack's
  // syntheticNote can come from unverified attribution, so it is not proof of a sample.
  const hasProfile = Boolean(lines?.sourceLine);
  if (!hasProfile && (tier === 1 || !lines)) {
    return [t("unconfirmedSourcePoint"), lines?.approximateLine].filter(Boolean).join(" ");
  }
  // From here on, lines is set: a profiled point, or a tier-2 point with no profile.
  const resolved = lines as OfficialPointLines;
  const base = `${t("officialSafePoint")}.`;
  if (credits.syntheticNote && !resolved.sourceLine) {
    return [base, resolved.approximateLine, `${t("fromSamplePack")}.`].filter(Boolean).join(" ");
  }
  return [base, resolved.approximateLine, resolved.sourceLine, resolved.agencyLine]
    .filter(Boolean)
    .join(" ");
}

/** Licence and notice files listed in the pack manifest (full texts shown in About). */
export function licencePathsFromManifest(paths: readonly string[]): string[] {
  const wanted = paths.filter((p) => /(^|\/)(THIRD-PARTY-NOTICES|LICEN[CS]E|NOTICE|OFL)(\.txt|\.md)?$/i.test(p));
  const rank = (p: string) => (/THIRD-PARTY/i.test(p) ? 0 : /^LICEN/i.test(p) ? 1 : 2);
  return [...new Set(wanted)].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}

export function licenceTitle(path: string): string {
  if (/THIRD-PARTY-NOTICES/i.test(path)) return "Third-party notices";
  if (/^LICEN/i.test(path)) return "EvacUp pack licence";
  const font = path.match(/^glyphs\/([^/]+)\/OFL/i);
  if (font) return `Font licence (OFL): ${font[1]}`;
  if (/OFL/i.test(path)) return "Font licence (OFL)";
  return path;
}

function packAssetBase(pmtilesUrl: string): string {
  const cut = pmtilesUrl.lastIndexOf("/");
  if (cut < 0) return "";
  return pmtilesUrl.slice(0, cut + 1);
}

function parseAlert(xml: string): CapAlert {
  const parsed = parseCapXml(xml);
  if (!parsed.ok) throw new Error("CAP fixture failed to parse");
  return parsed.alert;
}

/**
 * All tsunami evacuation zones in the pack (Local and Distant tiers), as one geometry.
 * DOGAMI "Outside Hazard Area" polygons (outsideHazard: true) are NOT hazard and must
 * never be merged in: they cover the high ground where the official assembly areas are.
 */
export function zoneGeometryUnion(zones: readonly Zone[]): AreaGeometry | undefined {
  return unionAreas(zones.filter((z) => z.hazard === "tsunami" && z.outsideHazard !== true).map((z) => z.geometry));
}

function miles(distanceM: number): number {
  return Math.round((distanceM / METERS_PER_MILE) * 10) / 10;
}

function minutes(seconds: number): number {
  return Math.max(1, Math.round(seconds / 60));
}

function featureCollection(features: GeoJsonFeatureCollection["features"]): GeoJsonFeatureCollection {
  return { type: "FeatureCollection", features };
}

/**
 * UI adapter wired to @evacup/core:
 * createPackReader, classifyZoneLocation, evaluateRules, createRouter, parseCapXml.
 *
 * Still stubbed (not core):
 * - alert poller / snapshot (T5): test builds use bundled CAP fixtures
 * - weather snapshot (T6): sample evacuation-relevant strip
 * - live device GPS: review fixtures and the pack center until GPS is wired
 *
 * The preview adapter supplies verifySignature. A failed verify blocks use.
 */
let lastWalkRoute: Extract<RouteResult, { status: "ok" }> | null = null;
let lastRouter: ReturnType<typeof createRouter> | null = null;

/** Core route behind the last successful getRoute, for the on-device progress tracker. */
export function getLastWalkRoute(): Extract<RouteResult, { status: "ok" }> | null {
  return lastWalkRoute;
}

export interface RerouteFix {
  lat: number;
  lon: number;
  accuracyM: number;
}

/**
 * On-device reroute to the same destination. No network. Position is not sent anywhere.
 * Returns "no-route" when core cannot reroute.
 */

export function routeViewFromCore(
  previous: RouteView,
  walk: Extract<RouteResult, { status: "ok" }>,
): RouteView {
  const next = walk.steps.find((s) => s.maneuver !== "start") ?? walk.steps[0];
  const steps = walk.steps.map((s) => ({
    instruction: s.instruction,
    maneuver: s.maneuver,
    distanceM: s.distanceM,
    edgeName: s.name ?? s.edgeName ?? s.ref,
    name: s.name,
    ref: s.ref,
    coordinates: s.coordinates,
  }));
  return {
    ...previous,
    nextStep: {
      instruction: next?.instruction ?? previous.nextStep.instruction,
      maneuver: next?.maneuver,
      distanceM: next?.distanceM,
      edgeName: next?.name ?? next?.edgeName ?? next?.ref,
      name: next?.name,
      ref: next?.ref,
      coordinates: next?.coordinates,
    },
    steps,
    walkMinutes: minutes(walk.etaSeconds),
    walkMiles: miles(walk.distanceM),
    geometry: [...walk.coordinates],
    start: walk.coordinates[0] ?? previous.start,
    end: walk.coordinates[walk.coordinates.length - 1] ?? previous.end,
    noRoute: false,
  };
}

export function noRouteView(previous: RouteView): RouteView {
  return {
    ...previous,
    noRoute: true,
    nextStep: { instruction: navCopyNoRoute() },
  };
}

function navCopyNoRoute(): string {
  return navCopy.noRoute;
}

export function rerouteWalk(fix: RerouteFix): Extract<RouteResult, { status: "ok" }> | "no-route" {
  if (!lastRouter || !lastWalkRoute) return "no-route";
  // Try standard 100 m road snap first; if off-graph (e.g. parking lot or beach),
  // fall back to a wider 500 m snap toward the same evacuation destination.
  let result = lastRouter.reroute(lastWalkRoute, fix, { mode: "walk" });
  if (result.status !== "ok" && result.reason === "off-graph") {
    result = lastRouter.reroute(lastWalkRoute, fix, { mode: "walk" }, { maxSnapDistanceM: 500 });
  }
  if (result.status !== "ok") return "no-route";
  lastWalkRoute = result;
  return result;
}

export function createCoreAdapter(opts: CoreAdapterOptions): EvacCoreAdapter {
  const store = opts.store ?? browserStore();
  const allowUnsigned = opts.allowUnsigned ?? (opts.verifySignature === undefined && opts.verifyHybrid === undefined);
  const reader = createPackReader(opts.pack, {
    verifySignature: opts.verifySignature,
    verifyHybrid: opts.verifyHybrid,
    allowUnsigned,
    ...(opts.now ? { now: opts.now } : {}),
  });
  const fixtures = testToolsEnabled() && opts.alerts ? {
    warning: parseAlert(opts.alerts.warningXml),
    advisory: parseAlert(opts.alerts.advisoryXml),
    exercise: parseAlert(opts.alerts.exerciseXml),
    flashFlood: opts.alerts.flashFloodXml ? parseAlert(opts.alerts.flashFloodXml) : undefined,
  } : undefined;

  let loaded: Promise<{
    zones: Zone[];
    safePoints: readonly SafePoint[];
    areaNames?: AreaNames;
    graph: Awaited<ReturnType<typeof reader.loadGraph>>;
    packId: string;
    manifest: PackManifest;
    credits: ResolvedPackCredits;
    bounds: PackBounds;
    defaultLocation: LngLat;
    signatureOk: boolean;
    freshness: PackFreshness;
    zoneSemantics?: ZoneSemantics;
    disclaimerSet?: DisclaimerSet;
  }> | null = null;

  function loadPack() {
    loaded ??= (async () => {
      const manifest = await reader.readManifest();
      let signatureOk = false;
      if (opts.verifySignature || opts.verifyHybrid) {
        signatureOk = await reader.verifySignature(manifest);
        if (!signatureOk && !allowUnsigned) throw new Error("Pack manifest signature is invalid");
        const files = await reader.verifyFiles(manifest);
        if (!files.ok && !allowUnsigned) {
          const { path, reason } = files.errors[0];
          throw new Error("Pack file " + path + " failed verification (" + reason + ")");
        }
      }
      // Expired v3 packs stay usable offline. Callers see stale; decisions keep
      // using the installed pack rather than treating expiry as missing data.
      const freshness = await reader.readFreshness();
      const zones = await reader.loadZones();
      // Sean (Dec 21, 2026): official points inside the tsunami danger zone are not added
      // automatically; official points on the safe-zone border are kept. Filtering once here means
      // the Map, Points list, destination chooser, GO NOW and Practice all see the same set.
      // The signed pack file itself is left unchanged.
      const safePoints = autoAddedOfficialPoints(await reader.loadSafePoints(), zones.zones);
      const graph = await reader.loadGraph();
      const areaNames = await reader.loadAreaNames();
      const attribution = await loadPackAttribution(opts.pack, manifest);
      const credits = resolvePackCredits(manifest, attribution);
      const zoneList = [...zones.zones];
      const bounds = packViewBounds(manifest, [
        ...zoneList.map((z) => z.geometry),
        ...safePoints.map((pt) => pt.coordinates),
        ...graph.nodes.map((n) => n.coordinates),
      ]);
      if (!bounds) {
        throw new Error("Pack has no manifest.bounds or geometry to derive a view from");
      }
      const zoneSemantics =
        zoneList.find((z) => z.zoneSemantics)?.zoneSemantics ??
        manifest.sources?.find((s) => s.zoneSemantics)?.zoneSemantics;
      const disclaimerSet = manifest.sources?.find((s) => s.disclaimerSet)?.disclaimerSet;
      return {
        zones: zoneList,
        safePoints,
        graph,
        areaNames,
        packId: manifest.packId,
        manifest,
        credits,
        bounds,
        defaultLocation: centerOfBounds(bounds),
        signatureOk,
        freshness,
        zoneSemantics,
        disclaimerSet,
      };
    })();
    return loaded;
  }

  async function defaultLocation(): Promise<LngLat> {
    return (await loadPack()).defaultLocation;
  }

  async function regionName(): Promise<string> {
    return (await loadPack()).credits.regionName;
  }

  async function zoneStatusAt(point: LngLat): Promise<ZoneStatus> {
    const pack = await loadPack();
    const geometry = zoneGeometryUnion(pack.zones);
    if (!geometry) return "unknown";
    return classifyZoneLocation(point, geometry, 150);
  }

  function situationFor(scenario: ScenarioId, practice: boolean, location: LngLat) {
    const freshness =
      !fixtures || scenario === "no-data"
        ? { alerts: "stale" as const, pack: "fresh" as const }
        : { alerts: "fresh" as const, pack: "fresh" as const };
    const mode = practice ? ("simulation" as const) : ("live" as const);
    if (scenario === "go") {
      return {
        hazard: "tsunami" as const,
        location,
        zoneStatus: "inside" as const,
        officialOrderPresent: false,
        alerts: alertsFor(scenario, practice),
        feltStrongShaking: false,
        dataFreshness: freshness,
        mode,
        tsunamiSource: "distant" as const,
        timeWindowMinutes: 60,
      };
    }
    if (scenario === "go-now") {
      return {
        hazard: "tsunami" as const,
        location,
        zoneStatus: "inside" as const,
        officialOrderPresent: false,
        alerts: alertsFor(scenario, practice),
        feltStrongShaking: false,
        dataFreshness: freshness,
        mode,
        tsunamiSource: "local" as const,
      };
    }
    if (scenario === "stay") {
      return {
        hazard: "tsunami" as const,
        location,
        zoneStatus: "inside" as const,
        officialOrderPresent: false,
        alerts: alertsFor(scenario, practice),
        feltStrongShaking: false,
        dataFreshness: freshness,
        mode,
        tsunamiSource: "distant" as const,
      };
    }
    // safe home and no-data: no active alert. Stale feeds stay NO_DATA.
    return {
      hazard: "tsunami" as const,
      location,
      zoneStatus: "inside" as const,
      officialOrderPresent: false,
      alerts: [],
      feltStrongShaking: false,
      dataFreshness: freshness,
      mode,
    };
  }

  /** Bundled CAP alerts for test scenarios. */
  function alertsFor(scenario: ScenarioId, practice: boolean): CapAlert[] {
    if (!fixtures || scenario === "safe" || scenario === "no-data") return [];
    if (scenario === "flash-flood") return fixtures.flashFlood ? [fixtures.flashFlood] : [];
    if (practice) return [fixtures.exercise];
    if (scenario === "stay") return [fixtures.advisory];
    return [fixtures.warning];
  }

  function officialTextFor(scenario: ScenarioId, practice: boolean): OfficialAlertText | undefined {
    const alert = alertsFor(scenario, practice)[0];
    if (!alert) return undefined;
    const info = alert.info.find((i) => !i.language || i.language.toLowerCase().startsWith("en")) ?? alert.info[0];
    if (!info) return undefined;
    const text: OfficialAlertText = {
      sourceLabel: officialSourceLabel(alert),
      asOfText: `${t("asOf")} ${formatPtAsOf(alert.sent)}`,
      practice: alert.status === "Exercise" || alert.status === "Test",
    };
    if (info.event) text.event = info.event;
    if (info.headline !== undefined) text.headline = info.headline;
    if (info.description !== undefined) text.description = info.description;
    if (info.instruction !== undefined) text.instruction = info.instruction;
    return text;
  }


  function formatMiles(n: number): string {
    return `${n} ${n === 1 ? t("mile") : t("miles")}`;
  }

  function issuedTextFor(alert: CapAlert | undefined): string {
    return alert ? `${t("issuedPrefix")}${formatPtAsOf(alert.sent)}.` : t("lastUpdateUnknown");
  }

  function hazardTextFor(alert: CapAlert | undefined, region: string): string {
    const event = alert?.info.find((i) => !i.language || i.language.toLowerCase().startsWith("en"))?.event ?? alert?.info[0]?.event;
    return event ? `${t("hazardPrefix")}${event} · ${region}.` : "";
  }

  function nearestHighGround(dest: string, walkMiles: number): string {
    return `${t("nearestHighGroundIs")}${dest}, ${formatMiles(walkMiles)}.`;
  }

  function sourceFromAlert(alert: CapAlert | undefined, region: string) {
    const label = alert ? officialSourceLabel(alert) : t("officialAlertGeneric");
    return {
      agency: label.replace(/:$/, "."),
      issuedText: issuedTextFor(alert),
      hazardText: hazardTextFor(alert, region),
      officialUrl: "https://www.tsunami.gov/",
      officialLabel: t("copyViewOfficialAlertOnTsunamiGov"),
    };
  }

  function presentLevel(scenario: ScenarioId, actionLevel: DecisionLevel, freshnessAlerts: string): DecisionLevel {
    // Core has no SAFE action. A fresh feed with no active alert is the home "safe" state.
    // A stale or missing feed must not be shown as all clear.
    if (scenario === "safe" && actionLevel === "no-data" && freshnessAlerts === "fresh") return "safe";
    return actionLevel;
  }

  // The destination list (official + safe custom points) built by the latest defaultWalkRoute call,
  // reused by the Practice drill so both use exactly the same nearest-safe-point rule.
  const practiceDestinationLists = new WeakMap<object, SafePoint[]>();
  async function practiceDestinations(pack: object, _geometry: unknown): Promise<SafePoint[]> {
    return practiceDestinationLists.get(pack) ?? [];
  }

  async function defaultWalkRoute(startAt?: LngLat) {
    const pack = await loadPack();
    const geometry = zoneGeometryUnion(pack.zones);
    // Planned or unbuilt vertical-evacuation structures are excluded (Plan §4.3.4).
    const officialDestinations = pack.safePoints.filter((p) => p.kind !== "ves");
    // Include saved custom evacuation points for this pack that have coordinates
    // and are verified outside the pack's mapped tsunami danger zones (checked
    // live against the tsunami zone polygons, never trusting a stale stored flag).
    // Custom points inside a hazard zone stay manually selectable via "Go here"
    // but are excluded from automatic GO NOW nearest-point routing.
    const customDestinations: SafePoint[] = [];
    if (geometry) {
      const customPoints = await readCustomPoints();
      for (const p of customPoints) {
        if (!p.location) continue;
        // Border custom points (within 10 m of safe ground) count as safe here too (Sean, Dec 21).
        const insideHazard = isDeepInsideDangerZone(p.location!, pack.zones);
        if (!insideHazard) {
          customDestinations.push({
            id: p.id,
            coordinates: p.location,
            kind: "assembly-area",
            sourceId: "custom",
            name: p.name,
          });
        }
      }
    }
    const destinations = [...officialDestinations, ...customDestinations];
    practiceDestinationLists.set(pack, destinations);
    const router = createRouter(pack.graph, destinations, geometry ? { hazardZone: geometry } : {});
    const walk = router.route({ start: startAt ?? pack.defaultLocation, mode: "walk" });
    const target = walk.status === "ok" ? destinations.find((p) => p.id === walk.targetSafePointId) : undefined;
    return { pack, router, walk, target };
  }

  const outside = (pack: Awaited<ReturnType<typeof loadPack>>, start: LngLat) =>
    isOutsidePackBounds(start[1], start[0], pack.bounds);

  function outsideRoute(placeName: string, start: LngLat): RouteView {
    return { destinationName: t("highGround"), placeName, nextStep: { instruction: t("followOfficials") },
      walkMinutes: 0, walkMiles: 0, driveMinutes: 0, driveMiles: 0, usesTrail: false,
      notes: [], start, end: start, geometry: [], outsideArea: true };
  }


  async function readCustomPoints(): Promise<EvacPoint[]> {
    const pack = await loadPack();
    return readStoredCustomPoints(store)
      .filter((p) => p.packId === undefined || p.packId === pack.packId)
      .map(({ packId: _pack, ...p }) => p);
  }

  /** Replace this pack's custom points, leaving other packs' points untouched. */
  async function writeCustomPoints(points: EvacPoint[]): Promise<void> {
    const pack = await loadPack();
    const others = readStoredCustomPoints(store).filter((p) => p.packId !== undefined && p.packId !== pack.packId);
    const mine: StoredCustomPoint[] = points.map((p) => ({ ...p, packId: pack.packId }));
    store.set(POINTS_KEY, JSON.stringify([...others, ...mine]));
  }

  return {
    async getAreaPack() {
      const { manifest, bounds, areaNames } = await loadPack();
      return { packId: manifest.packId, region: manifest.region, bounds, names: areaNames };
    },
    getAreaZoneStatus: zoneStatusAt,
    async getDecision(requestedScenario, callOpts) {
      const scenario = fixtures ? requestedScenario : "safe";
      const practice = Boolean(callOpts?.practice);
      if (scenario === "flash-flood") {
        const hasGps = callOpts?.location !== undefined;
        const location = callOpts?.location;
        const floodPack = hasGps ? (callOpts?.floodPack ?? await reader.loadFloodPack()) : undefined;
        const lowLyingAnswer = callOpts?.lowLyingAnswer;
        const flashFlood = fixtures?.flashFlood;
        const floodAlert = flashFlood
          ? practice
            ? { ...flashFlood, status: "Exercise" as const, isLive: false }
            : flashFlood
          : undefined;
        if (!floodAlert) {
          throw new Error("Flash-flood CAP fixture is not loaded");
        }
        const situation = {
          hazard: "flood" as const,
          ...(hasGps && location !== undefined ? { location } : {}),
          zoneStatus: "unknown" as const,
          officialOrderPresent: false,
          alerts: [floodAlert],
          feltStrongShaking: false,
          dataFreshness: { alerts: "fresh" as const, pack: "fresh" as const },
          mode: practice ? ("simulation" as const) : ("live" as const),
          ...(hasGps && floodPack ? { floodPack } : {}),
          ...(lowLyingAnswer ? { lowLyingAnswer } : {}),
        };
        const coreDecision = evaluateRules(rulesV1, situation);
        return presentFlashFlood(coreDecision, {
          practice,
          hasGps,
          lowLyingAnswer,
          dismissFloodAsk: callOpts?.dismissFloodAsk,
          placeName: await regionName(),
        });
      }
      if (scenario === "distant") {
        const location = callOpts?.location ?? await defaultLocation();
        const situation = {
          hazard: "tsunami" as const,
          location,
          zoneStatus: "inside" as const,
          officialOrderPresent: false,
          alerts: alertsFor(scenario, practice),
          feltStrongShaking: false,
          dataFreshness: { alerts: "fresh" as const, pack: "fresh" as const },
          mode: practice ? ("simulation" as const) : ("live" as const),
          tsunamiSource: "distant" as const,
          timeWindowMinutes: DISTANT_WINDOW_MINUTES,
        };
        const coreDecision = evaluateRules(rulesV1, situation);
        return presentDistantTsunami(coreDecision, { practice, placeName: await regionName() });
      }
      const location = callOpts?.location ?? await defaultLocation();
      const zoneStatus = await zoneStatusAt(location);
      const situation = { ...situationFor(scenario, practice, location), zoneStatus };
      const coreDecision = evaluateRules(rulesV1, situation);
      const actionLevel = levelFromAction(coreDecision.action);
      const level = presentLevel(scenario, actionLevel, situation.dataFreshness.alerts);
      const inZone = zoneStatus === "inside";
      const inZoneText = inZone ? t("inZone") : t("outsideZone");
      const place = await regionName();
      if (scenario === "safe") {
        const pack = await this.getMapPack();
        return {
          level,
          practice,
          coreDecision,
          kicker: "",
          headline: level === "no-data" ? t("copyWeDonTHaveEnoughData") : t("copyYouReSafeRightNow"),
          placeName: place,
          inZone,
          inZoneText,
          rows: [
            {
              tone: "zone",
              icon: "pin",
              label: place,
              sublabel: inZoneText,
              paragraphs: [t("copyYouAreInsideTheTsunamiEvacuation")],
              href: "#/map?from=home",
            },
            {
              tone: "maps",
              icon: "download",
              label: t("downloadMapsForMyArea"),
              sublabel: readBoolean(store, MAPS_SAVED_KEY, false)
                ? `${t("mapsSavedOffline")} · ${pack.sizeLabel}`
                : undefined,
              action: "download-maps",
            },
            { tone: "points", icon: "pin", label: t("pointsTitle"), href: "#/points" },
            { tone: "source", icon: "info", label: t("aboutTitle"), href: "#/about?from=home" },
          ],
          source: {
            agency: level === "no-data" ? t("alertFeedStale") : t("alertDetailSafeSource"),
            issuedText: t("lastUpdateUnknown"),
            hazardText: "",
            officialUrl: "https://www.tsunami.gov/",
            officialLabel: t("copyViewOfficialAlertOnTsunamiGov"),
          },
        };
      }
      const templateKey = level;
      const template = decisionTemplate(templateKey as Exclude<ScenarioId, "flash-flood" | "distant" | "safe">);
      // Decision copy uses the nearest walk for context without changing the navigation session.
      const decisionRoute = callOpts?.location && outside(await loadPack(), callOpts.location)
        ? undefined : await defaultWalkRoute(callOpts?.location);
      const walk = decisionRoute?.walk;
      const target = decisionRoute?.target;
      const alert = alertsFor(scenario, practice)[0];
      const view: DecisionView = {
        ...structuredClone(template),
        level,
        practice: practice || template.practice,
        coreDecision,
        inZone,
        inZoneText,
        placeName: place,
        source: { ...template.source, ...sourceFromAlert(alert, place) },
      };
      if (coreDecision.action === "GO" && coreDecision.timeWindowMinutes) {
        view.windowText = `${t("leaveWithinPrefix")}${Math.round(coreDecision.timeWindowMinutes / 60)} ${t("hr")} · ${place}`;
      }
      if (coreDecision.action === "GO_NOW" && coreDecision.timeWindowMinutes) {
        view.arrivalWindowText = arrivalWindowInfo(coreDecision.timeWindowMinutes);
        view.hazard = "tsunami";
      }
      if (level === "go-now") {
        const walkMinutes = walk?.status === "ok" ? minutes(walk.etaSeconds) : 0;
        const time = decisionRoute ? ` · ${t("about")} ${walkMinutes} ${t("min")}` : "";
        view.subline = `${t("withFamilyFriends")}${time} · ${place}`;
      }
      const destLine = nearestHighGround(target?.name ?? t("highGround"), walk?.status === "ok" ? miles(walk.distanceM) : 0);
      view.rows = view.rows.map((row) => {
        if (row.tone === "people") {
          const lead = level === "go-now" ? t("leaveNowFamily") : t("leaveTogetherFamily");
          const para =
            level === "go-now" ? `${lead} ${destLine} ${t("dontPack")}` : `${lead} ${destLine}`;
          return { ...row, paragraphs: [para] };
        }
        if (row.tone === "why") {
          const sourceLine = `${view.source.agency} ${view.source.issuedText}`.trim();
          const paras: string[] = [];
          const reasons = (coreDecision.reasons ?? []).map((r) => r.trim()).filter(Boolean);
          if (reasons.length) {
            paras.push(...reasons);
          } else if (level === "go" || level === "go-now") {
            paras.push(t("alertDetailGoWhy"));
          }
          if (sourceLine && !paras.some((p) => p.includes(sourceLine))) paras.push(sourceLine);
          return { ...row, paragraphs: paras };
        }
        return row;
      });
      return view;
    },

    async getRoute(_scenario?: ScenarioId, startAt?: LngLat): Promise<RouteView> {
      const loadedPack = await loadPack();
      if (startAt && outside(loadedPack, startAt)) {
        lastRouter = null;
        lastWalkRoute = null;
        return outsideRoute(loadedPack.credits.regionName, startAt);
      }
      const { pack, router, walk, target } = await defaultWalkRoute(startAt);
      const place = pack.credits.regionName;
      const start = startAt ?? pack.defaultLocation;
      const drive = router.route({ start, mode: "drive" });
      lastRouter = router;
      lastWalkRoute = walk.status === "ok" ? walk : null;
      if (walk.status !== "ok") {
        return {
          destinationName: t("highGround"),
          placeName: place,
          nextStep: { instruction: t("followOfficials") },
          walkMinutes: 0,
          walkMiles: 0,
          driveMinutes: 0,
          driveMiles: 0,
          usesTrail: false,
          notes: [t("noRoute")],
          start,
          end: start,
          geometry: [start],
          noRoute: true,
        };
      }
      const destinationStatus = target ? await zoneStatusAt(target.coordinates) : "unknown";
      const next = walk.steps.find((s) => s.maneuver !== "start") ?? walk.steps[0];
      const driveOk = drive.status === "ok" ? drive : null;
      const usesTrail = walk.steps.some((s) => /trail|footpath/i.test(s.edgeName ?? "") || /trail|footpath/i.test(s.instruction));
      return {
        destinationName: target?.name ?? t("highGround"),
        destinationId: target?.id,
        destinationCustom: target?.sourceId === "custom",
        placeName: place,
        nextStep: {
          instruction: next?.instruction ?? t("continueToHighGround"),
          maneuver: next?.maneuver,
          distanceM: next?.distanceM,
          edgeName: next?.edgeName,
          coordinates: next?.coordinates,
        },
        steps: walk.steps.map((s) => ({
          instruction: s.instruction,
          maneuver: s.maneuver,
          distanceM: s.distanceM,
          edgeName: s.name ?? s.edgeName ?? s.ref,
          name: s.name,
          ref: s.ref,
          coordinates: s.coordinates,
        })),
        walkMinutes: minutes(walk.etaSeconds),
        walkMiles: miles(walk.distanceM),
        driveMinutes: driveOk ? minutes(driveOk.etaSeconds) : 0,
        driveMiles: driveOk ? miles(driveOk.distanceM) : 0,
        usesTrail,
        notes: [
          `${formatMiles(miles(walk.distanceM))}. ${t("drivingIs")} ${driveOk ? minutes(driveOk.etaSeconds) : 0} ${t("min")} for ${formatMiles(driveOk ? miles(driveOk.distanceM) : 0)}.`,
          pack.credits.syntheticNote ?? "",
        ],
        start: walk.coordinates[0] ?? pack.defaultLocation,
        end: walk.coordinates[walk.coordinates.length - 1] ?? pack.defaultLocation,
        geometry: [...walk.coordinates],
        noRoute: false,
        destinationInHazardZone: destinationStatus === "inside",
      };
    },

    async getRouteTo(pointId: string, startAt?: LngLat): Promise<RouteView> {
      const pack = await loadPack();
      const place = pack.credits.regionName;
      if (startAt && outside(pack, startAt)) return outsideRoute(place, startAt);
      const official = pack.safePoints.find((p) => p.id === pointId && p.kind !== "ves");
      const custom = official ? undefined : (await readCustomPoints()).find((p) => p.id === pointId && p.location);
      const target: SafePoint | undefined = official
        ? official
        : custom?.location
          ? { id: custom.id, coordinates: custom.location, kind: "assembly-area", sourceId: "custom", name: custom.name }
          : undefined;
      const fail = (): RouteView => ({
        destinationName: target?.name ?? t("highGround"),
        destinationId: pointId,
        destinationCustom: Boolean(custom),
        placeName: place,
        nextStep: { instruction: t("followOfficials") },
        walkMinutes: 0,
        walkMiles: 0,
        driveMinutes: 0,
        driveMiles: 0,
        usesTrail: false,
        notes: [t("noRoute")],
        start: startAt ?? pack.defaultLocation,
        end: startAt ?? pack.defaultLocation,
        geometry: [startAt ?? pack.defaultLocation],
        noRoute: true,
      });
      if (!target) return fail();
      const geometry = zoneGeometryUnion(pack.zones);
      // Core `createRouter` takes any list of destinations: one point here. Core is unchanged.
      const router = createRouter(pack.graph, [target], geometry ? { hazardZone: geometry } : {});
      const start = startAt ?? pack.defaultLocation;
      const walk = router.route({ start, mode: "walk" });
      if (walk.status !== "ok") return fail();
      const drive = router.route({ start, mode: "drive" });
      // Only a successful route replaces the active router and walk route (reroute keeps the session).
      lastRouter = router;
      lastWalkRoute = walk;
      const status = await zoneStatusAt(target.coordinates);
      const next = walk.steps.find((s) => s.maneuver !== "start") ?? walk.steps[0];
      const driveOk = drive.status === "ok" ? drive : null;
      return {
        destinationName: target.name ?? t("highGround"),
        destinationId: target.id,
        destinationCustom: Boolean(custom),
        placeName: place,
        nextStep: {
          instruction: next?.instruction ?? t("continueToHighGround"),
          maneuver: next?.maneuver,
          distanceM: next?.distanceM,
          edgeName: next?.edgeName,
          coordinates: next?.coordinates,
        },
        steps: walk.steps.map((s) => ({
          instruction: s.instruction,
          maneuver: s.maneuver,
          distanceM: s.distanceM,
          edgeName: s.name ?? s.edgeName ?? s.ref,
          name: s.name,
          ref: s.ref,
          coordinates: s.coordinates,
        })),
        walkMinutes: minutes(walk.etaSeconds),
        walkMiles: miles(walk.distanceM),
        driveMinutes: driveOk ? minutes(driveOk.etaSeconds) : 0,
        driveMiles: driveOk ? miles(driveOk.distanceM) : 0,
        usesTrail: walk.steps.some((s) => /trail|footpath/i.test(s.edgeName ?? "") || /trail|footpath/i.test(s.instruction)),
        notes: [""],
        start: walk.coordinates[0] ?? start,
        end: walk.coordinates[walk.coordinates.length - 1] ?? target.coordinates,
        geometry: [...walk.coordinates],
        noRoute: false,
        destinationInHazardZone: status === "inside",
      };
    },

    // Practice drill routing. It builds its own core router for each request and never stores it
    // as the active navigation router (lastRouter / lastWalkRoute), so practising can never change
    // the route or reroute behaviour of real GO NOW directions.
    async getPracticeRoute(startAt: LngLat, opts: { mode?: "walk" | "drive"; pointId?: string } = {}): Promise<PracticeRouteView> {
      const pack = await loadPack();
      const mode = opts.mode ?? "walk";
      const fail = (extra: Partial<PracticeRouteView> = {}): PracticeRouteView => ({
        mode,
        destinationName: t("highGround"),
        ...extra,
        minutes: 0,
        miles: 0,
        distanceM: 0,
        steps: [],
        geometry: [startAt],
        start: startAt,
        end: startAt,
        noRoute: true,
        driveAvailable: false,
      } as PracticeRouteView);
      if (outside(pack, startAt)) return fail({ outsideArea: true });
      const geometry = zoneGeometryUnion(pack.zones);
      let destinations: SafePoint[];
      let customChosen = false;
      if (opts.pointId) {
        // A point the user picked for the drill: official, or any of their saved custom points.
        const official = pack.safePoints.find((p) => p.id === opts.pointId && p.kind !== "ves");
        const custom = official ? undefined : (await readCustomPoints()).find((p) => p.id === opts.pointId && p.location);
        if (!official && !custom?.location) return fail();
        customChosen = Boolean(custom);
        destinations = official
          ? [official]
          : [{ id: custom!.id, coordinates: custom!.location!, kind: "assembly-area", sourceId: "custom", name: custom!.name }];
      } else {
        // Nearest safe point: same rule as GO NOW, so safe custom points count and custom points
        // saved inside a tsunami hazard zone are never picked automatically.
        const { walk } = await defaultWalkRoute(startAt);
        void walk;
        destinations = await practiceDestinations(pack, geometry);
      }
      if (destinations.length === 0) return fail();
      const router = createRouter(pack.graph, destinations, geometry ? { hazardZone: geometry } : {});
      const drive = router.route({ start: startAt, mode: "drive" });
      const chosen = router.route({ start: startAt, mode });
      const startZone = await zoneStatusAt(startAt);
      if (chosen.status !== "ok") return fail({ driveAvailable: drive.status === "ok", startZone });
      const target = destinations.find((p) => p.id === chosen.targetSafePointId);
      const destinationStatus = target ? await zoneStatusAt(target.coordinates) : "unknown";
      return {
        mode,
        destinationName: target?.name ?? t("highGround"),
        destinationId: target?.id,
        destinationCustom: target?.sourceId === "custom" || customChosen,
        destinationInHazardZone: destinationStatus === "inside",
        startZone,
        minutes: minutes(chosen.etaSeconds),
        miles: miles(chosen.distanceM),
        distanceM: chosen.distanceM,
        steps: chosen.steps.map((s) => ({
          instruction: s.instruction,
          maneuver: s.maneuver,
          distanceM: s.distanceM,
          edgeName: s.name ?? s.edgeName ?? s.ref,
          name: s.name,
          ref: s.ref,
          coordinates: s.coordinates,
        })),
        geometry: [...chosen.coordinates],
        start: chosen.coordinates[0] ?? startAt,
        end: chosen.coordinates[chosen.coordinates.length - 1] ?? target?.coordinates ?? startAt,
        noRoute: false,
        driveAvailable: drive.status === "ok",
      };
    },

    async getNearestPoint(start?: LngLat): Promise<EvacPoint | undefined> {
      if (start && outside(await loadPack(), start)) return undefined;
      const { target } = await defaultWalkRoute(start);
      if (!target) return undefined;
      const all = await this.listPoints();
      return all.find((p) => p.id === target.id);
    },

    async listPoints(): Promise<EvacPoint[]> {
      const pack = await loadPack();
      const sourcesById = new Map(pack.manifest.sources.map((s) => [s.id, s]));
      const official: EvacPoint[] = [];
      for (const p of pack.safePoints) {
        if (p.kind === "ves") continue; // plan: no planned or unbuilt vertical-evacuation structures
        const status = await zoneStatusAt(p.coordinates);
        // A kept official point that is inside the hazard but on its border is "fine" (Sean),
        // so it is not shown with the inside-hazard warning.
        const officialInZone = status === "inside" && !isOfficialBorderPoint(p.coordinates, pack.zones);
        const manifestSource = sourcesById.get(p.sourceId);
        const lines = officialPointLinesFor(p, manifestSource);
        official.push({
          id: p.id,
          name: p.name ?? p.id,
          kind: "official",
          inZone: officialInZone,
          detail: officialPointDetail(lines, p.tier, pack.credits),
          location: p.coordinates,
          ...(p.tier !== undefined ? { tier: p.tier } : {}),
          pointKind: p.kind,
          ...(p.attribution !== undefined ? { attribution: p.attribution } : {}),
          ...(p.insideModeledHazard !== undefined ? { insideModeledHazard: p.insideModeledHazard } : {}),
          sourceId: p.sourceId,
          ...(manifestSource?.disclaimerSet ? { sourceDisclaimerSet: manifestSource.disclaimerSet } : {}),
          ...(manifestSource?.zoneSemantics ? { sourceZoneSemantics: manifestSource.zoneSemantics } : {}),
          ...(lines?.sourceLine ? { sourceLine: lines.sourceLine } : {}),
          ...(lines?.approximateLine ? { approximateLine: lines.approximateLine } : {}),
          ...(lines?.agencyLine ? { agencyLine: lines.agencyLine } : {}),
        });
      }
      const storedCustom = await readCustomPoints();
      const custom: EvacPoint[] = [];
      for (const p of storedCustom) {
        if (p.location) {
          const status = await zoneStatusAt(p.location);
          const { inZone: _stale, ...rest } = p;
          // A custom point on the safe-zone border is allowed, so it shows no inside-hazard warning.
          custom.push(status === "unknown" ? rest : { ...rest, inZone: status === "inside" && isDeepInsideDangerZone(p.location, pack.zones) });
        } else {
          const { inZone: _stale, ...rest } = p;
          custom.push(rest);
        }
      }
      return [...official, ...custom];
    },

    async addCustomPoint({ name, location, dangerZoneReason }) {
      const clean = name.trim().slice(0, 80);
      const status = location ? await zoneStatusAt(location) : "unknown";
      const point: EvacPoint = {
        id: `custom-${Date.now().toString(36)}`,
        name: clean,
        kind: "custom",
        // Zone status from the pack for a located point; unknown stays undefined and shows no tag.
        ...(location && status !== "unknown"
          ? { inZone: status === "inside" && isDeepInsideDangerZone(location, (await loadPack()).zones) }
          : {}),
        detail: t("customPointDetail"),
        ...(location ? { location } : {}),
        // Reason picked on the second danger-zone warning, when the point was saved inside it.
        ...(dangerZoneReason ? { dangerZoneReason } : {}),
      };
      const custom = await readCustomPoints();
      custom.push(point);
      await writeCustomPoints(custom);
      return point;
    },

    async renameCustomPoint(id, name) {
      const clean = name.trim().slice(0, 80);
      if (!clean) return;
      const custom = await readCustomPoints();
      await writeCustomPoints(custom.map((p) => (p.id === id && p.kind === "custom" ? { ...p, name: clean } : p)));
    },

    async removeCustomPoint(id) {
      const custom = await readCustomPoints();
      await writeCustomPoints(custom.filter((p) => !(p.id === id && p.kind === "custom")));
    },

    async getMapPack(): Promise<MapPackStatus> {
      const pack = await loadPack();
      const auto = readBoolean(store, AUTO_DL_KEY, true);
      return {
        name: pack.packId,
        regionName: pack.credits.regionName,
        sizeLabel: packSizeLabel(pack.manifest, opts.packSizeBytes) || t("packBundled"),
        statusText: pack.signatureOk ? t("packVerified") : t("packUnsigned"),
        detail: pack.signatureOk ? t("packVerifiedDetail") : "",
        freshness: pack.freshness,
        autoDownloadOnAlert: auto,
        mapsSaved: readBoolean(store, MAPS_SAVED_KEY, false),
        mapAttribution: pack.credits.mapAttribution,
        credits: pack.credits.sections,
        nonAffiliation: pack.credits.nonAffiliation,
        contact: pack.credits.contact,
        syntheticNote: pack.credits.syntheticNote,
        disclaimerSet: detectDisclaimerSet(pack.manifest),
        ...(pack.zoneSemantics ? { zoneSemantics: pack.zoneSemantics } : {}),
      };
    },

    async setAutoDownload(on: boolean) {
      store.set(AUTO_DL_KEY, JSON.stringify(on));
    },

    async getAlertDetail(scenario: ScenarioId = "go-now", callOpts?: { practice?: boolean }): Promise<AlertDetailView> {
      const practice = Boolean(callOpts?.practice);
      const decision = await this.getDecision(scenario, { practice });
      const officialAlert = officialTextFor(scenario, practice);
      const links = {
        officialUrl: decision.source.officialUrl,
        officialLabel: decision.source.officialLabel,
      };
      if (scenario === "no-data" || decision.level === "no-data") {
        return {
          headingLevel: "no-data",
          heading: t("copyWeDonTHaveEnoughData"),
          why: [t("alertFeedStale"), t("followLocalOfficials"), t("alertDetailNoDataWhy")],
          sourceParagraphs: [t("lastUpdateUnknown")],
          ...links,
          feedStale: true,
        };
      }
      if (scenario === "safe" || decision.level === "safe") {
        return {
          headingLevel: "safe",
          heading: decision.headline,
          why: [t("alertDetailSafeWhy")],
          sourceParagraphs: [t("alertDetailSafeSource")],
          ...links,
          feedStale: false,
        };
      }
      const heading =
        decision.level === "go"
          ? t("goToHighGround")
          : decision.level === "stay"
            ? t("stay")
            : t("copyGoNowToHighGround");
      const why =
        decision.rows.find((r) => r.tone === "why")?.paragraphs?.slice() ??
        (decision.level === "go" || decision.level === "go-now" ? [t("alertDetailGoWhy"), decision.source.issuedText] : []);
      const detail: AlertDetailView = {
        headingLevel: decision.level,
        heading,
        why,
        sourceParagraphs: [decision.source.agency, decision.source.issuedText, decision.source.hazardText].filter(Boolean),
        ...links,
        feedStale: false,
      };
      if (officialAlert) detail.officialAlert = officialAlert;
      return detail;
    },

    async getWeather(): Promise<WeatherView> {
      return {
        source: "National Weather Service",
        asOfText: "Sample, not live",
        stale: true,
        stub: true,
        hours: [
          { label: "Now", tempF: 52, wind: "W 12 mph", summary: "Cloudy" },
          { label: "+1 hr", tempF: 52, wind: "W 14 mph", summary: "Cloudy" },
          { label: "+2 hr", tempF: 51, wind: "W 15 mph", summary: "Showers" },
          { label: "+3 hr", tempF: 51, wind: "SW 16 mph", summary: "Showers" },
          { label: "+4 hr", tempF: 50, wind: "SW 14 mph", summary: "Cloudy" },
          { label: "+5 hr", tempF: 50, wind: "W 12 mph", summary: "Cloudy" },
        ],
        alerts: ["Tsunami Warning"],
      };
    },

    async getMapLayers(): Promise<MapLayerData> {
      const pack = await loadPack();
      const zones = featureCollection(
        pack.zones.map((z) => ({
          type: "Feature" as const,
          properties: {
            id: z.id,
            tsunamiSource: z.tsunamiSource ?? "",
            hazard: z.hazard,
            // Drawn as "Outside hazard zone" (green tint), never as hazard.
            outsideHazard: z.outsideHazard === true,
            relevance: "S",
          },
          geometry: z.geometry as GeoJsonFeatureCollection["features"][number]["geometry"],
        })),
      );
      const safePoints = featureCollection(
        pack.safePoints
          .filter((p) => p.kind !== "ves")
          .map((p) => {
            const tier2 = tier2PointPresentation(p);
            return {
              type: "Feature" as const,
              properties: {
                id: p.id,
                name: p.name ?? p.id,
                kind: p.kind,
                tier: p.tier ?? (tier2.distinctMarker ? 2 : 1),
                markerVariant: tier2.markerVariant,
                attribution: p.attribution ?? "",
                relevance: "S",
              },
              geometry: { type: "Point", coordinates: [p.coordinates[0], p.coordinates[1]] },
            };
          }),
      );
      return {
        pmtilesUrl: opts.pmtilesUrl,
        hillshadeUrl: opts.hillshadeUrl,
        hillshadePmtilesUrl: opts.hillshadePmtilesUrl,
        contours: opts.contours,
        topoPmtilesUrl: opts.topoPmtilesUrl,
        zones,
        safePoints,
        bounds: pack.bounds,
        ...(pack.zoneSemantics ? { zoneSemantics: pack.zoneSemantics } : {}),
        ...(pack.disclaimerSet ? { disclaimerSet: pack.disclaimerSet } : {}),
      };
    },

    async getDefaultLocation() {
      return defaultLocation();
    },

    async listOfflineMapUrls() {
      const pack = await loadPack();
      const base = packAssetBase(opts.pmtilesUrl);
      if (!base) return [];
      return packSizePaths(pack.manifest).map((rel) => base + rel);
    },

    async getLicenceTexts(): Promise<LicenceDoc[]> {
      const pack = await loadPack();
      const decoder = new TextDecoder("utf-8");
      const paths = licencePathsFromManifest((pack.manifest.files ?? []).map((f) => f.path));
      const docs: LicenceDoc[] = [];
      for (const path of paths) {
        try {
          const bytes = await opts.pack.getBytes(path);
          docs.push({ path, title: licenceTitle(path), text: decoder.decode(bytes) });
        } catch {
          // A missing optional file is skipped; the page shows what the pack ships.
        }
      }
      return docs;
    },

    async isOfflineMapsSaved() {
      return readBoolean(store, MAPS_SAVED_KEY, false);
    },

    async markOfflineMapsSaved() {
      store.set(MAPS_SAVED_KEY, JSON.stringify(true));
    },
  };
}
