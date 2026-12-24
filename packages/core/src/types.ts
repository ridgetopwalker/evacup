/**
 * Shared data shapes for the core library: geometry, official alerts, the
 * stay-or-go rules, offline packs, and routing. The web app, pack builder and
 * Worker all import these, so a change here is an API change for all three.
 *
 * Conventions: coordinates are [longitude, latitude] (GeoJSON order);
 * distances are meters; times are ISO 8601 strings with an offset; every
 * field is readonly because parsed data is treated as immutable.
 */
import type { AreaNames } from "./area-names.js";
import type { DisclaimerSet } from "./source-profiles.js";

// Geometry

/** WGS 84 coordinates in GeoJSON order, in decimal degrees. */
export type LngLat = readonly [lng: number, lat: number];

/** Bounding box in degrees: [west, south, east, north]. */
export type BBox = readonly [west: number, south: number, east: number, north: number];

/** A closed ring. Its first and last positions are equal. */
export type LinearRing = readonly LngLat[];

export interface Polygon {
  readonly type: "Polygon";
  /** Exterior ring first, followed by any interior rings. */
  readonly coordinates: readonly LinearRing[];
}

export interface MultiPolygon {
  readonly type: "MultiPolygon";
  readonly coordinates: readonly Polygon["coordinates"][];
}

export type AreaGeometry = Polygon | MultiPolygon;
/** Where a point is relative to a hazard zone; "unknown" means the data cannot tell. */
export type ZoneStatus = "inside" | "outside" | "near" | "unknown";

export type PointInPolygon = (point: LngLat, geometry: AreaGeometry) => boolean;

/** Great-circle distance in meters. */
export type HaversineDistance = (from: LngLat, to: LngLat) => number;

/** Returns null for an empty geometry. */
export type BoundingBox = (geometry: AreaGeometry) => BBox | null;

/** Distance in meters to the closest exterior or interior ring, or null for empty geometry. */
export type DistanceToPolygonBoundary = (point: LngLat, geometry: AreaGeometry) => number | null;

/** A point outside the zone is near when it is at most nearDistanceM from the boundary. */
export type ClassifyZoneLocation = (
  point: LngLat | null,
  geometry: AreaGeometry | null,
  nearDistanceM: number,
) => ZoneStatus;

// CAP 1.2 and normalized NWS alerts

export type CapStatus = "Actual" | "Exercise" | "System" | "Test" | "Draft";
export type CapMsgType = "Alert" | "Update" | "Cancel" | "Ack" | "Error";
export type CapScope = "Public" | "Restricted" | "Private";
export type CapUrgency = "Immediate" | "Expected" | "Future" | "Past" | "Unknown";
export type CapSeverity = "Extreme" | "Severe" | "Moderate" | "Minor" | "Unknown";
export type CapCertainty = "Observed" | "Likely" | "Possible" | "Unlikely" | "Unknown";
export type CapCategory =
  | "Geo" | "Met" | "Safety" | "Security" | "Rescue" | "Fire" | "Health"
  | "Env" | "Transport" | "Infra" | "CBRNE" | "Other";

/** An earlier message that an Update or Cancel replaces. */
export interface CapReference {
  readonly sender: string;
  readonly identifier: string;
  /** ISO 8601 timestamp with an offset or Z. */
  readonly sent: string;
}

export interface CapCircle {
  readonly center: LngLat;
  readonly radiusKm: number;
}

export interface CapGeocode {
  readonly valueName: string;
  readonly value: string;
}

/** One CAP area: free-text description plus optional shapes and codes (for example UGC zone codes). */
export interface CapArea {
  readonly areaDesc: string;
  readonly polygons: readonly AreaGeometry[];
  readonly circles: readonly CapCircle[];
  readonly geocodes: readonly CapGeocode[];
}

/**
 * One CAP info block: what is happening (event), how urgent, severe and
 * certain it is, when it applies, the agency's own text, and where. A message
 * can carry several, for example one per language.
 */
export interface CapInfo {
  readonly language?: string;
  readonly event: string;
  readonly category: readonly CapCategory[];
  readonly urgency: CapUrgency;
  readonly severity: CapSeverity;
  readonly certainty: CapCertainty;
  /** Effective, onset, and expiry times are ISO 8601 timestamps with an offset or Z. */
  readonly effective?: string;
  readonly onset?: string;
  readonly expires?: string;
  readonly headline?: string;
  readonly description?: string;
  readonly instruction?: string;
  readonly web?: string;
  readonly areas: readonly CapArea[];
}

/** A normalized alert message from either CAP XML or the NWS API, after validation. */
export interface CapAlert {
  /** The CAP identifier, or equivalent identifier from NWS. */
  readonly id: string;
  readonly sender: string;
  /** ISO 8601 timestamp with an offset or Z. */
  readonly sent: string;
  readonly status: CapStatus;
  readonly msgType: CapMsgType;
  readonly scope: CapScope;
  readonly references: readonly CapReference[];
  readonly info: readonly CapInfo[];
  /** Only Actual alerts are eligible for live decisions. */
  readonly isLive: boolean;
  readonly contentHash: string;
}

export interface CapParseError {
  readonly message: string;
  readonly path?: string;
}

export type CapParseResult =
  | { readonly ok: true; readonly alert: CapAlert }
  | { readonly ok: false; readonly errors: readonly CapParseError[] };

export interface CapXmlParseOptions {
  /** Keep the decoded headline, description and instruction, including surrounding whitespace. */
  readonly preserveOfficialText?: boolean;
  /** Maximum UTF-16 code units before XML normalization. Defaults to 1,048,576. */
  readonly maxInputChars?: number;
  /** Maximum total elements, including the root and self-closing elements. Defaults to 50,000. */
  readonly maxElements?: number;
  /** Maximum element depth, with the root at depth 1. Defaults to 64. */
  readonly maxDepth?: number;
}

export interface NwsAlertCollectionParseOptions {
  /** Keep headline, description and instruction exactly as supplied. */
  readonly preserveOfficialText?: boolean;
  /** Maximum features accepted in a single collection. Defaults to 1,000. */
  readonly maxFeatures?: number;
}

/** Malformed input is reported in the result. */
export type ParseCapXml = {
  (xml: string): CapParseResult;
  (xml: string, options?: CapXmlParseOptions): CapParseResult;
};

/** Parses one NWS GeoJSON alert feature. Invalid input is reported in the result. */
export type ParseNwsAlert = (feature: unknown) => CapParseResult;

/** Parses an NWS FeatureCollection and retains individual feature errors. */
export type ParseNwsAlertCollection = {
  (collection: unknown): readonly CapParseResult[];
  (collection: unknown, options?: NwsAlertCollectionParseOptions): readonly CapParseResult[];
};

export type DeduplicateAlerts = (alerts: readonly CapAlert[]) => readonly CapAlert[];

/** Folds updates and cancellations and checks expiry at the supplied ISO 8601 time. */
export type GetActiveAlerts = (alerts: readonly CapAlert[], now: string) => readonly CapAlert[];

// Stay-or-go rules

/**
 * Inputs to the rules. A local tsunami source is a nearby earthquake (waves can
 * arrive in minutes); a distant source is far across the ocean (hours).
 */
export type HazardType = "tsunami" | "earthquake" | "tornado" | "flood" | "hurricane" | "volcano";
export type TsunamiSource = "local" | "distant" | "unknown";
export type FreshnessStatus = "fresh" | "stale" | "missing";
export type EvaluationMode = "live" | "simulation";

/** Whether the alert feed and the offline pack are current; anything but "fresh" pushes decisions toward NO_DATA. */
export interface DataFreshness {
  readonly alerts: FreshnessStatus;
  readonly pack: FreshnessStatus;
}

/** Pack layers used by the flash-flood low-lying assessment. */
export interface FloodPackData {
  readonly bounds?: BBox;
  /** Supply flood-zone coverage for these bounds, which may contain zero mapped hazard polygons. */
  readonly zones?: ZoneSet;
  readonly graph?: Pick<RoutingGraph, "nodes">;
  readonly waterways?: WaterwayCollection;
}

/** Everything the rules engine knows when making one decision. Built by the app on-device. */
export interface Situation {
  readonly hazard: HazardType;
  readonly location?: LngLat;
  readonly zoneStatus: ZoneStatus;
  /** True when an official evacuation order applies to this location. */
  readonly officialOrderPresent: boolean;
  /** Active alerts relevant to the situation's location and hazard. */
  readonly alerts: readonly CapAlert[];
  readonly feltStrongShaking: boolean;
  readonly minutesSinceFeltShaking?: number;
  readonly dataFreshness: DataFreshness;
  /** Defaults to live. */
  readonly mode?: EvaluationMode;
  readonly tsunamiSource?: TsunamiSource;
  readonly timeWindowMinutes?: number;
  /** Evidence from an offline pack for evaluating a flash-flood warning with GPS. */
  readonly floodPack?: FloodPackData;
  /** Answer to "Are you in a low-lying area or near a creek or river?" when GPS is unavailable. */
  readonly lowLyingAnswer?: "yes" | "no";
}

export type DecisionAction = "GO" | "GO_NOW" | "STAY" | "NO_DATA";
export type DecisionMode = "foot" | "drive" | "shelter";

/** Output of the rules engine: what to do, how to travel, why, and which guidance rows support it. */
export interface Decision {
  readonly action: DecisionAction;
  /** Null when there is no travel or shelter recommendation. */
  readonly mode: DecisionMode | null;
  /** Reported window for a matching timed evacuation rule, including a GO_NOW warning. */
  readonly timeWindowMinutes?: number;
  readonly reasons: readonly string[];
  readonly firstActions?: readonly string[];
  /** Forward this flag to RouteRequest when requesting a route. */
  readonly avoidWater?: boolean;
  readonly citationIds: readonly string[];
  /** Null when no row matched. */
  readonly matchedRuleId: string | null;
}

/** Alert fields a rule can require; omitted fields match anything. */
export interface RuleAlertConditions {
  readonly event?: string;
  readonly urgency?: CapUrgency;
  readonly severity?: CapSeverity;
  readonly certainty?: CapCertainty;
}

/** All supplied conditions must match. An empty object matches any situation. */
export interface RuleConditions {
  readonly hazard?: HazardType;
  readonly zoneStatus?: ZoneStatus;
  readonly officialOrderPresent?: boolean;
  readonly feltStrongShaking?: boolean;
  readonly maxMinutesSinceFeltShaking?: number;
  readonly dataFreshness?: Partial<DataFreshness>;
  /** Matches when either source of data is stale or missing. */
  readonly dataUnavailable?: boolean;
  readonly mode?: EvaluationMode;
  readonly tsunamiSource?: TsunamiSource;
  readonly hasTimeWindow?: boolean;
  /** Matches the pack assessment or the fallback for a flash-flood warning. */
  readonly lowLying?: boolean;
  /** All supplied alert conditions must match the same info block on one eligible alert. */
  readonly alert?: RuleAlertConditions;
}

export type RuleDecision = Omit<Decision, "citationIds" | "matchedRuleId">;

/** One row of the rules table: conditions, the decision it produces, and its citation(s). */
export interface RuleRow {
  readonly id: string;
  readonly conditions: RuleConditions;
  readonly decision: RuleDecision;
  readonly citationId: string;
  /** Additional guidance citations, after the primary citationId. */
  readonly citationIds?: readonly string[];
}

export interface RulesTable {
  readonly version: number;
  /** Rows are ordered by priority. */
  readonly rows: readonly RuleRow[];
}

export type EvaluateRules = (table: RulesTable, situation: Situation) => Decision;

// Offline packs

/** License and notice fields that can be attached to a source, file or credit entry. */
export interface PackLicenseMetadata {
  readonly license: string;
  readonly attribution: string;
  readonly licenseUrl?: string;
  readonly offer?: string;
  readonly databaseType?: "Derivative Database";
  readonly disclaimer?: string;
  readonly disclaimerKey?: string;
  readonly assemblyLimitsKey?: string;
  readonly assemblyLimitsKeys?: readonly string[];
}

export type { DisclaimerSet };
export type ZoneSemantics = "evacuation-zone" | "modeled-inundation";

/** Where a prepared input came from: path, pinned download URL and hashes. */
export interface PackInputProvenance {
  readonly inputPath: string;
  readonly pinnedUrl: string;
  readonly archivePath: string;
  readonly sha256: string;
  readonly bytes: number;
  /** Digest and size of the upstream archive when distinct from the prepared input. */
  readonly archiveSha256?: string;
  readonly archiveBytes?: number;
}

/** One upstream dataset credited by the pack (for example a state agency's zone layer). */
export interface PackDatasetSource extends PackLicenseMetadata {
  readonly id: string;
  readonly dataset: string;
  readonly version: string;
  /** Schema v2. ISO 8601 timestamp with an offset or Z. */
  readonly retrievedAt?: string;
  readonly input?: PackInputProvenance;
  readonly disclaimerSet?: DisclaimerSet;
  readonly attributionKey?: string;
  readonly zoneSemantics?: ZoneSemantics;
  readonly zoneSemanticsKey?: string;
}

export type PackFileClass = "S" | "H";

/** One file listed in the manifest with its size and hash. */
export interface PackFile extends Partial<PackLicenseMetadata> {
  readonly path: string;
  /** SHA-256 digest encoded as hexadecimal. */
  readonly sha256: string;
  readonly bytes: number;
  /** Schema v2. S is safety-critical, H is helpful. */
  readonly class?: PackFileClass;
  readonly sourceId?: string;
  /** Null means no layer list was available. */
  readonly landcoverDetected?: boolean | null;
}

/** A credit entry that names which pack files derive from one source. */
export interface PackAttributionSource extends PackLicenseMetadata {
  readonly id: string;
  readonly files: readonly string[];
  readonly upstream?: string;
  readonly landcoverDetected?: boolean | null;
}

/** Ed25519 signature over `packSignaturePayload(manifest)`, with the ID of the key that made it. */
export interface PackSignature {
  readonly algorithm: "Ed25519";
  readonly keyId: string;
  /** Signature bytes encoded as base64. An empty value denotes an unsigned pack. */
  readonly value: string;
}

/** One entry in a schemaVersion 3 `signatures` array. */
export interface PackMultiSignature {
  readonly alg: "Ed25519" | "ML-DSA-65";
  readonly keyId: string;
  /** Signature bytes encoded as base64. An empty value denotes an unsigned pack. */
  readonly value: string;
}

/** Build-time provenance bound into the v3 signed payload. */
export interface PackBuildProvenance {
  readonly builderVersion: string;
  readonly reproducible: boolean;
  readonly transparencyLogIndex?: number;
}

/** The signed table of contents of a pack (see pack/index.ts for how it is checked). */
export interface PackManifest {
  /** Signed domain fields required on schema v3 manifests. */
  readonly _type?: "evacup-pack-manifest";
  readonly specVersion?: 1;
  readonly schemaVersion: number;
  readonly packId: string;
  readonly region: string;
  /** ISO 8601 timestamp with an offset or Z. */
  readonly builtAt: string;
  readonly sources: readonly PackDatasetSource[];
  readonly files: readonly PackFile[];
  /** Schema v2. Path of the class-S inventory entry in files. */
  readonly safetyInventory?: string;
  /** Schema v2. Path of the optional class-H area label entry in files. */
  readonly areaNames?: "area-names.json";
  readonly packVersion?: string;
  readonly bounds?: readonly [west: number, south: number, east: number, north: number];
  readonly distribution?: "public" | "local-only";
  readonly license?: string;
  readonly attribution?: readonly PackAttributionSource[];
  /**
   * Schema v1/v2 signature object. Schema v3 readers synthesize this from the
   * Ed25519 entry in `signatures` so existing callers keep working; the v3
   * signed payload covers `signatures` instead.
   */
  readonly signature: PackSignature;
  /** Schema v3. Publisher listed in the Trust Directory. */
  readonly publisherId?: string;
  /** Schema v3. Positive integer, strictly increasing per packId. */
  readonly sequence?: number;
  /** Schema v3. ISO 8601 timestamp with an offset or Z. */
  readonly publishedAt?: string;
  /** Schema v3. ISO 8601 timestamp with an offset or Z. Expired packs stay usable offline. */
  readonly expires?: string;
  readonly buildProvenance?: PackBuildProvenance;
  readonly signatures?: readonly PackMultiSignature[];
}

/** A source feature deliberately left out of the pack, with the reason. */
export interface SafetyInventoryExclusion {
  readonly featureId: string;
  readonly reason: string;
}

/** Links an official evacuation point to its source feature, with a reason if it cannot be reached. */
export interface SafetyInventorySafePoint {
  readonly featureId: string;
  readonly safePointId: string;
  /** True only with an official source record confirming that the VES is built. */
  readonly builtVes?: boolean;
  readonly unreachableReason?: string;
}

/** Conservation record for one evacuation-critical source layer (see pack/safety.ts). */
export interface SafetyInventoryLayer {
  /** ID of the class-S layer in the pack's source metadata. */
  readonly sourceId: string;
  readonly dataset: string;
  readonly version: string;
  /** Stable source feature IDs after selecting features intersecting the pack area. */
  readonly inputFeatureIds: readonly string[];
  /** Stable source feature IDs represented in the output, counted once per source feature. */
  readonly outputFeatureIds: readonly string[];
  readonly exclusions: readonly SafetyInventoryExclusion[];
  /** Source IDs of retained polygon and line features that require geometry comparisons. */
  readonly geometryFeatureIds?: readonly string[];
  readonly officialSafePoints?: readonly SafetyInventorySafePoint[];
}

export interface SafetyInventory {
  readonly layers: readonly SafetyInventoryLayer[];
}

export type LineGeometry = { readonly type: "LineString"; readonly coordinates: readonly LngLat[] }
  | { readonly type: "MultiLineString"; readonly coordinates: readonly (readonly LngLat[])[] };

export type SafetyGeometry = AreaGeometry | LineGeometry;

/** A before/after geometry pair for one retained feature, checked for fidelity. */
export interface SafetyGeometryCheck {
  readonly sourceId: string;
  readonly featureId: string;
  /** Source geometry clipped to the pack area before simplification. */
  readonly source: SafetyGeometry;
  /** Final geometry for the same source feature, or null when missing. */
  readonly output: SafetyGeometry | null;
}

/** File list and manifest size used for the download budget check. */
export interface SafetyPackSize {
  readonly files: readonly (PackFile & { readonly class: PackFileClass })[];
  readonly manifestBytes: number;
}

/** Everything the build-time invariant checks need. */
export interface SafetyInvariantInput {
  readonly inventory: SafetyInventory;
  /** One comparison for each retained class-S polygon or line. */
  readonly geometryChecks: readonly SafetyGeometryCheck[];
  readonly zoneTestPoints: readonly LngLat[];
  readonly safePoints: readonly SafePoint[];
  readonly graph: RoutingGraph;
  /** Nodes inside the evacuation area from which connectivity is checked. */
  readonly evacuationStartNodeIds: readonly string[];
  readonly pack: SafetyPackSize;
  readonly trimmedPack?: SafetyPackSize;
}

export type SafetyInvariantFailureCode =
  | "conservation" | "geometry-fidelity" | "zone-classification"
  | "safe-point-reachability" | "unbuilt-ves"
  | "budget-input" | "budget-exceeded" | "safety-file-changed";

/** One failed build-time check, with enough context to find the feature or file. */
export interface SafetyInvariantFailure {
  readonly code: SafetyInvariantFailureCode;
  readonly message: string;
  readonly sourceId?: string;
  readonly featureId?: string;
  readonly path?: string;
}

export type SafetyInvariantResult =
  | { readonly ok: true; readonly failures: readonly [] }
  | { readonly ok: false; readonly failures: readonly SafetyInvariantFailure[] };

/** One hazard polygon from an official source, with its hazard type and meaning. */
export interface Zone {
  readonly id: string;
  readonly hazard: HazardType;
  readonly geometry: AreaGeometry;
  readonly sourceId: string;
  readonly tsunamiSource?: Exclude<TsunamiSource, "unknown">;
  /** The official source identified this area as outside its hazard area. */
  readonly outsideHazard?: boolean;
  readonly zoneSemantics?: ZoneSemantics;
}

export interface ZoneSet {
  readonly zones: readonly Zone[];
  readonly _license?: PackLicenseMetadata;
}

/** GeoJSON lines for mapped streams and rivers (flash-flood layer). */
export interface WaterwayCollection {
  readonly type: "FeatureCollection";
  readonly features: readonly {
    readonly type: "Feature";
    readonly id?: string | number;
    readonly geometry: LineGeometry;
    readonly properties: Readonly<Record<string, unknown>> | null;
  }[];
  readonly _license?: PackLicenseMetadata;
}

export type SafePointKind =
  | "assembly-area" | "published-local-assembly-area" | "route-high-end" | "ves" | "computed-boundary-node";

export type JsonValue =
  | null | boolean | number | string | readonly JsonValue[] | { readonly [key: string]: JsonValue };

/** A rubric score the generator attached to a point; carried for review, not used in routing. */
export interface PointScore {
  readonly rubricId: string;
  readonly rubricVersion: string | number;
  readonly value: number;
  readonly components: Readonly<Record<string, JsonValue>>;
}

/** The generator's review verdict for a point; carried for review, not used in routing. */
export interface CandidateReview {
  readonly verdict: "accept" | "doubtful" | "reject";
  readonly checks: Readonly<Record<string, JsonValue>>;
  readonly reasons?: readonly string[];
}

/**
 * An evacuation point. `nodeId` pins it to a graph node; without it the router
 * snaps to the nearest node. Tier 1 is official agency data, tier 2 a
 * published local assembly area. `insideModeledHazard` marks points that are
 * themselves inside the modeled flooding area.
 */
export interface SafePoint {
  readonly id: string;
  readonly coordinates: LngLat;
  readonly kind: SafePointKind;
  readonly sourceId: string;
  readonly name?: string;
  readonly nodeId?: string;
  readonly tier?: 1 | 2;
  readonly insideModeledHazard?: boolean;
  readonly attribution?: string;
  readonly attributionKey?: string;
  readonly score?: PointScore | null;
  readonly candidateReview?: CandidateReview;
}

/** Display flags supplied by the area generator for cells and routes. */
export interface AreaFlags {
  readonly farFromAssemblyPoint?: boolean;
  readonly noWalkPath?: boolean;
  readonly bridgeDependent?: boolean;
  readonly tightTiming?: boolean;
}

export type RouteMode = "walk" | "drive";
export type EdgeFlag = "bridge" | "closed" | "unpaved" | "water";

/** A graph vertex with its ground elevation in meters (from the pack's DEM), used for slope. */
export interface RoutingNode {
  readonly id: string;
  readonly coordinates: LngLat;
  readonly elevationM: number;
}

/** A directed edge. The reverse direction requires its own edge. */
export interface RoutingEdge {
  /** Source way identifier for builder-generated graphs. */
  readonly wayId?: string;
  readonly id: string;
  readonly from: string;
  readonly to: string;
  readonly lengthM: number;
  readonly modes: readonly RouteMode[];
  readonly flags: readonly EdgeFlag[];
  readonly name?: string;
  /** Route reference from the source way's OSM ref tag. */
  readonly ref?: string;
  /** Optional edge shape in travel order, including the endpoints. */
  readonly coordinates?: readonly LngLat[];
}

/** The pack's directed road and path network. */
export interface RoutingGraph {
  readonly nodes: readonly RoutingNode[];
  readonly edges: readonly RoutingEdge[];
  readonly _license?: PackLicenseMetadata;
}

/** Byte access to pack files, implemented over disk, browser cache, HTTP, or R2 object storage. */
export interface PackSource {
  getBytes(path: string): Promise<Uint8Array>;
  /** Reads the byte interval [start, endExclusive). */
  getRange(path: string, start: number, endExclusive: number): Promise<Uint8Array>;
}

/** Why one file failed whole-file verification. */
export interface PackFileError {
  readonly path: string;
  readonly reason: "unreadable" | "size-mismatch" | "hash-mismatch";
}

export type PackVerificationResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly errors: readonly PackFileError[] };

/** Verifies the signed manifest payload with the trusted key identified by the signature. */
export type PackSignatureVerifier = (payload: Uint8Array, signature: PackSignature) => Promise<boolean>;

/** A public key entry in the bundled trust list (keys/trusted-pack-keys.json). */
export interface TrustedPackKey {
  readonly keyId: string;
  readonly algorithm: "Ed25519";
  readonly publicKeySpkiBase64: string;
  readonly createdAt: string;
  readonly purpose: string;
}

/** Persistent per-pack minimum build time, so an older signed pack cannot replace a newer one. */
export interface PackRollbackStore {
  getMinimumBuiltAt(packId: string): Promise<string | undefined>;
  /** Atomically compare timestamps for this pack ID, persist their maximum, and return false if builtAt is older. */
  acceptBuiltAt(packId: string, builtAt: string): Promise<boolean>;
  /** Schema v3. Highest accepted sequence for this pack ID. */
  getMinimumSequence?(packId: string): Promise<number | undefined>;
  /**
   * Required together with getMinimumSequence for v3. In a single transaction
   * compare both floors and commit both or neither. Reject a missing sequence
   * (legacy candidate) once a sequence exists. On false or error leave both
   * floors unchanged. Timestamp-only stores can read legacy packs only.
   */
  acceptFloors?(packId: string, builtAt: string, sequence: number | undefined): Promise<boolean>;
}

/** Trust settings for a pack reader. */
export interface PackReaderOptions {
  /** When supplied, manifest reads and data loaders require a valid signature. */
  readonly verifySignature?: PackSignatureVerifier;
  /**
   * Required to authenticate schema v3. The legacy verifier rejects all v3 packs.
   */
  readonly verifyHybrid?: (payload: Uint8Array, manifest: PackManifest) => Promise<boolean>;
  /** Accept an empty signature even when a verifier is configured. Defaults to false. */
  readonly allowUnsigned?: boolean;
  /** Optional trusted lower bound for this pack's build timestamp. */
  readonly minimumBuiltAt?: string;
  /** Optional trusted lower bound for this pack's v3 sequence. */
  readonly minimumSequence?: number;
  /** Persist the floor after signature and whole-pack file verification. */
  readonly rollbackStore?: PackRollbackStore;
  /** Clock used for expiry/stale reporting. Defaults to the current time. */
  readonly now?: string;
}

/** Offline packs past `expires` stay usable; callers see `stale` instead of a hard failure. */
export type PackFreshness = "fresh" | "stale";

/** Verified access to one pack's manifest and data files. */
export interface PackReader {
  readManifest(): Promise<PackManifest>;
  /** Resolves to false if a trusted signature verifier is unavailable. */
  verifySignature(manifest: PackManifest): Promise<boolean>;
  /** Verifies lengths and SHA-256 hashes using a Web Crypto-compatible digest. */
  verifyFiles(manifest: PackManifest): Promise<PackVerificationResult>;
  loadZones(): Promise<ZoneSet>;
  /** Optional flood-zones.json. Absent files return undefined. */
  loadFloodZones?(): Promise<ZoneSet | undefined>;
  loadSafePoints(): Promise<readonly SafePoint[]>;
  loadGraph(): Promise<RoutingGraph>;
  /** Available on readers returned by createPackReader. */
  loadAreaNames?(): Promise<AreaNames | undefined>;
  /** Available on readers returned by createPackReader. Absent flood layers are omitted. */
  loadFloodPack?(): Promise<FloodPackData>;
  /** Schema v3 expiry. v1/v2 packs have no expires field and report fresh. */
  readFreshness?(): Promise<PackFreshness>;
}

export type CreatePackReader = (source: PackSource, options?: PackReaderOptions) => PackReader;

// Evacuation router

/** One routing request: start position, travel mode, and per-request preferences. */
export interface RouteRequest {
  readonly start: LngLat;
  readonly mode: RouteMode;
  readonly closedEdgeIds?: readonly string[];
  /** Defaults to 1.12 m/s, about 2.5 mph. */
  readonly walkSpeedMps?: number;
  readonly avoidWater?: boolean;
}

export type RouteManeuver = "start" | "continue" | "turn-left" | "turn-right" | "u-turn" | "arrive";

/** One instruction in a route. `distanceM` is the length of the leg that follows it. */
export interface RouteStep {
  readonly maneuver: RouteManeuver;
  readonly coordinates: LngLat;
  readonly distanceM: number;
  readonly instruction: string;
  /** Legacy alias for name. */
  readonly edgeName?: string;
  readonly name?: string;
  readonly ref?: string;
  /** Index of the maneuver in the route's coordinates. */
  readonly coordinateIndex?: number;
  /** Direction of travel entering the maneuver, clockwise from true north in [0, 360). */
  readonly bearingBeforeDeg?: number;
  /** Direction of travel leaving the maneuver, clockwise from true north in [0, 360). */
  readonly bearingAfterDeg?: number;
}

export type RouteResult = AreaFlags & (
  | {
    readonly status: "ok";
    readonly pathNodeIds: readonly string[];
    readonly coordinates: readonly LngLat[];
    readonly distanceM: number;
    readonly etaSeconds: number;
    readonly targetSafePointId: string;
    readonly steps: readonly RouteStep[];
    readonly snapDistanceM: number;
  }
  | {
    readonly status: "unreachable";
    /** Present when the start snapped to a node but no eligible route was found. */
    readonly snapDistanceM?: number;
  });

/** Routes to the best evacuation point in the pack. */
export interface Router {
  route(request: RouteRequest): RouteResult;
}

/** One GPS reading from the device. Used only on-device. */
export interface NavigationFix {
  readonly lat: number;
  readonly lon: number;
  /** Nonnegative horizontal accuracy in meters. */
  readonly accuracyM: number;
  readonly headingDeg?: number;
  readonly speedMps?: number;
}

export interface RouteProgressOptions {
  /** Enter when farther than this plus fix accuracy. Defaults to 30 m. */
  readonly offRouteEnterM?: number;
  /** Clear when distance plus accuracy is at most this. Defaults to 20 m. */
  readonly offRouteExitM?: number;
  /** Consecutive fixes outside the entry threshold. Defaults to 3. */
  readonly offRouteEnterFixes?: number;
  /** Consecutive fixes inside the exit threshold. Defaults to 2. */
  readonly offRouteExitFixes?: number;
  /**
   * Defaults to 25 m. Within this remaining route distance, arrival needs a confident fix or
   * three consecutive endpoint fixes within half the radius with accuracy at most twice the radius.
   */
  readonly arrivalRadiusM?: number;
}

/** Result of one progress update, for the live navigation banner. */
export interface RouteProgressSnapshot {
  /** Index of the next maneuver ahead, or the final arrival step. */
  readonly stepIndex: number;
  readonly distanceToNextManeuverM: number;
  readonly distanceRemainingM: number;
  /** Remaining ETA estimated at the computed route's average speed. */
  readonly timeRemainingSeconds: number;
  readonly snappedPosition: LngLat;
  readonly alongRouteDistanceM: number;
  readonly offRouteDistanceM: number;
  readonly offRoute: boolean;
  readonly arrived: boolean;
}

export interface RouteProgressTracker {
  /** Call once per fresh fix. Invalid coordinates or accuracy throw RangeError. Arrival latches for this route. */
  update(fix: NavigationFix): RouteProgressSnapshot;
}

export interface RerouteOptions {
  /** Maximum distance from the fix to the nearest graph node. Defaults to 100 m. */
  readonly maxSnapDistanceM?: number;
}

export type RerouteResult = Extract<RouteResult, { status: "ok" }> | {
  readonly status: "unreachable";
  readonly reason: "invalid-position" | "off-graph" | "no-route";
  readonly snapDistanceM?: number;
};

export interface NavigationRouter extends Router {
  /** Reuse this router's graph and hazard preference while keeping the previously selected target. */
  reroute(
    previousRoute: Extract<RouteResult, { status: "ok" }>,
    fix: NavigationFix,
    request: Omit<RouteRequest, "start">,
    options?: RerouteOptions,
  ): RerouteResult;
}

/** Returns a multiplier for walking speed given signed rise over run in the travel direction. */
export type WalkSpeedFactor = (grade: number) => number;

/** Router configuration: the hazard polygon to avoid going deeper into, and an optional slope model. */
export interface RouterOptions {
  readonly hazardZone?: AreaGeometry;
  readonly walkSpeedFactor?: WalkSpeedFactor;
}

export type CreateRouter = (
  graph: RoutingGraph,
  safePoints: readonly SafePoint[],
  options?: RouterOptions,
) => Router;
