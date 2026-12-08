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
  AREA_HYSTERESIS_M, AREA_NAMES_PATH, AREA_RADIUS_M, isAreaNameGeometry, nameArea, nameAreaStable, parseAreaNames,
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
export { createEd25519Verifier, createPackReader, PackSignatureError, packSignaturePayload } from "./pack/index.js";
export { loadTrustedPackKeys } from "./pack/keys.js";
export { checkSafetyInvariants, SAFETY_GEOMETRY_TOLERANCE_M, PACK_BUDGET_BYTES, SEASIDE_PACK_BUDGET_BYTES } from "./pack/safety.js";
export { createRouter } from "./router/index.js";
export { createRouteProgressTracker } from "./router/progress.js";
export { evaluateRules, rulesV1 } from "./rules/index.js";
export {
  isAreaFlags, isAreaGeometry, isDisclaimerSet, isLngLat, isPointMetadata, isRecord, isSafePointKind, isTimestamp,
  isZoneSemantics,
} from "./validation.js";
