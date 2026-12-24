/**
 * Public API of @evacup/core, the shared library used by the web app, the pack
 * builder and the Worker. Main parts:
 * - geo/: point-in-zone and distance math;
 * - cap/: official alert parsing (CAP XML and NWS GeoJSON) and alert lifecycle;
 * - rules/: the stay-or-go decision table;
 * - pack/: verified loading of signed offline area packs;
 * - router/: on-device evacuation routing and live progress;
 * - area-names / areas-index: place labels and the downloadable area catalog.
 * Everything here runs offline and never sends location anywhere.
 */
export type * from "./types.js";
export type { AreaIndexAlerts, AreaIndexEntry, AreaIndexPlace, AreasIndex } from "./areas-index.js";
export { parseAreasIndex } from "./areas-index.js";
export type {
  AreaNameCounty, AreaNamePlace, AreaNameResult, AreaNames, AreaNameSource, NameAreaOptions,
} from "./area-names.js";
export {
  AREA_HYSTERESIS_M, AREA_NAMES_PATH, AREA_RADIUS_M, isAreaNameGeometry, nameArea, nameAreaStable, packFipsCodes,
  parseAreaNames,
} from "./area-names.js";

export { deduplicateAlerts, getActiveAlerts, parseCapXml, parseNwsAlert, parseNwsAlertCollection } from "./cap/index.js";
export {
  boundingBox,
  classifyTsunamiZoneLocation,
  classifyZoneLocation,
  distanceToPolygonBoundary,
  haversineDistance,
  pointInPolygon,
} from "./geo/index.js";
export { FileNamespace } from "./pack/paths.js";
export {
  createEd25519Verifier, createPackReader, isZoneSet, MAX_PACK_SEQUENCE, PackSignatureError, packSignaturePayload,
  parsePackManifest,
} from "./pack/index.js";
export { loadTrustedPackKeys } from "./pack/keys.js";
export type { HybridVerifyOptions, SignatureAlgorithm, TrustedAlgorithmKey, TrustedHybridKey } from "./pack/hybrid.js";
export {
  createHybridPackVerifier, validHybridKeyIds, verifyHybridSignatures, verifyV3WithLegacyEd25519,
} from "./pack/hybrid.js";
export type { MlDsa65Verifier } from "./pack/mldsa.js";
export {
  decodeBase64Exact, defaultMlDsa65Verifier, encodeBase64, generateMlDsa65KeyPair, ML_DSA_65_PUBLIC_KEY_BYTES,
  ML_DSA_65_SECRET_KEY_BYTES, ML_DSA_65_SEED_BYTES, ML_DSA_65_SIGNATURE_BYTES, nativeMlDsa65Available, signMlDsa65,
} from "./pack/mldsa.js";
export type { RegionConfig } from "./regions.js";
export { bundledRegions, PACK_ID_PATTERN, parseRegionRegistry, regionFromArea } from "./regions.js";
export type { PointSourceProfile, PointSourceProfileId, SourceProfile } from "./source-profiles.js";
export {
  getSourceProfile, isSourceProfileId, POINT_SOURCE_PROFILES, resolvePointSourceProfile, SOURCE_PROFILES,
  sourceProfileByOrigin, sourceProfileForCreditSource,
} from "./source-profiles.js";
export type { UsJurisdiction } from "./us-states.js";
export { US_JURISDICTIONS, US_STATES_BY_FIPS, US_STATES_BY_USPS, usStateByFips, usStateName } from "./us-states.js";
export { checkSafetyInvariants, SAFETY_GEOMETRY_TOLERANCE_M, PACK_BUDGET_BYTES } from "./pack/safety.js";
export {
  classifyOfficialPoint, OFFICIAL_POINT_BORDER_TOLERANCE_M,
} from "./pack/official-point-hazard.js";
export type { OfficialPointPlacement } from "./pack/official-point-hazard.js";
export { createRouter } from "./router/index.js";
export { createRouteProgressTracker } from "./router/progress.js";
export { evaluateRules, rulesV1 } from "./rules/index.js";
export {
  isAreaFlags, isAreaGeometry, isDisclaimerSet, isLngLat, isPointMetadata, isRecord, isSafePointKind, isTimestamp,
  isZoneSemantics,
} from "./validation.js";
