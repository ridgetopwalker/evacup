/**
 * Parsing and lifecycle handling for official alerts.
 *
 * Two inputs are normalized to one `CapAlert` shape:
 * - CAP 1.2 XML (Common Alerting Protocol), used by the National Tsunami
 *   Warning Center (NTWC) feed;
 * - NWS (National Weather Service) API GeoJSON alerts.
 *
 * Terms: an alert has a `status` (Actual, Exercise, Test, ...), a `msgType`
 * (Alert = new, Update/Cancel = replaces earlier messages listed in
 * `references`), and zero or more `info` blocks (event, urgency, severity,
 * certainty, expiry, areas; Cancel, Ack, and Error messages may have none). A UGC code (Universal Geographic Code, e.g.
 * ORZ001 or ORC007) names an NWS forecast zone or county.
 *
 * Validation is strict: an unknown enum value or malformed field rejects the
 * whole message, because guessing at an official alert's meaning is worse than
 * reporting it as unreadable. See docs/ARCHITECTURE.md "Core and alerts".
 */
import type {
  CapAlert, CapArea, CapGeocode, CapInfo, CapParseResult, CapReference, CapXmlParseOptions,
  DeduplicateAlerts, GetActiveAlerts, LngLat, NwsAlertCollectionParseOptions, ParseCapXml,
  ParseNwsAlert, ParseNwsAlertCollection,
} from "../types.js";
import { isAreaGeometry, isLinearRing, isLngLat, isRecord, isTimestamp } from "../validation.js";
import { children, elementText, field, hasName, parseXml } from "./xml.js";

// Allowed values from the CAP 1.2 specification.
const statuses = ["Actual", "Exercise", "System", "Test", "Draft"] as const;
const messageTypes = ["Alert", "Update", "Cancel", "Ack", "Error"] as const;
const scopes = ["Public", "Restricted", "Private"] as const;
const urgencies = ["Immediate", "Expected", "Future", "Past", "Unknown"] as const;
const severities = ["Extreme", "Severe", "Moderate", "Minor", "Unknown"] as const;
const certainties = ["Observed", "Likely", "Possible", "Unlikely", "Unknown"] as const;
const categories = [
  "Geo", "Met", "Safety", "Security", "Rescue", "Fire", "Health",
  "Env", "Transport", "Infra", "CBRNE", "Other",
] as const;
const decimal = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/;

/** Validation error carrying the field path, so parse results say which field was wrong. */
class InvalidField extends Error {
  constructor(readonly path: string, message: string) {
    super(message);
  }
}

function requiredText(value: unknown, path: string): string {
  if (typeof value !== "string" || !value.trim()) throw new InvalidField(path, "Expected nonempty text");
  return value.trim();
}

/** Missing or empty means absent; anything else must be non-blank text. */
function optionalText(value: unknown, path: string): string | undefined {
  return value == null || value === "" ? undefined : requiredText(value, path);
}

function timestamp(value: unknown, path: string): string {
  if (!isTimestamp(value)) throw new InvalidField(path, "Expected an ISO 8601 timestamp with an offset");
  return value;
}

function choice<T extends string>(value: unknown, values: readonly T[], path: string): T {
  const match = values.find((candidate) => candidate === value);
  if (match === undefined) throw new InvalidField(path, "Expected one of " + values.join(", "));
  return match;
}

// The agency's own words. With `preserveOfficialText` they are kept exactly as
// sent (no trimming) so the app can show them verbatim.
const officialTextFields = ["headline", "description", "instruction"] as const;

/** Validates one info block and returns it with only the fields EvacUp uses. */
function normalizeInfo(
  fields: Record<string, unknown>, areas: readonly CapArea[], preserveOfficialText = false,
): CapInfo {
  if (!Array.isArray(fields.category) || fields.category.length === 0) {
    throw new InvalidField("info.category", "Expected one or more categories");
  }
  const times = ["effective", "onset", "expires"] as const;
  const textFields = ["language", ...officialTextFields, "web"] as const;
  const info = {
    event: requiredText(fields.event, "info.event"),
    category: fields.category.map((value) => choice(value, categories, "info.category")),
    urgency: choice(fields.urgency, urgencies, "info.urgency"),
    severity: choice(fields.severity, severities, "info.severity"),
    certainty: choice(fields.certainty, certainties, "info.certainty"),
    areas,
  };
  const optional: Partial<Record<typeof times[number] | typeof textFields[number], string>> = {};
  for (const key of textFields) {
    const original = fields[key];
    const value = preserveOfficialText && key !== "language" && key !== "web" && typeof original === "string"
      ? original : optionalText(original, "info." + key);
    if (value !== undefined) optional[key] = value;
  }
  for (const key of times) {
    if (fields[key] != null && fields[key] !== "") optional[key] = timestamp(fields[key], "info." + key);
  }
  return { ...info, ...optional };
}

/** One earlier message that an Update or Cancel replaces, identified by sender, ID and send time. */
function reference(sender: unknown, identifier: unknown, sent: unknown): CapReference {
  return {
    sender: requiredText(sender, "references.sender"),
    identifier: requiredText(identifier, "references.identifier"),
    sent: timestamp(sent, "references.sent"),
  };
}

/**
 * Validates the alert envelope and adds a content hash over the normalized
 * fields. The hash (64-bit FNV-1a, a fast non-cryptographic hash) only spots
 * repeated copies of the same message; it proves nothing about who sent it.
 */
function normalizeAlert(
  fields: Record<string, unknown>,
  references: readonly CapReference[],
  info: readonly CapInfo[],
): CapAlert {
  const status = choice(fields.status, statuses, "status");
  const alert = {
    id: requiredText(fields.identifier, "identifier"),
    sender: requiredText(fields.sender, "sender"),
    sent: timestamp(fields.sent, "sent"),
    status,
    msgType: choice(fields.msgType, messageTypes, "msgType"),
    scope: choice(fields.scope, scopes, "scope"),
    references,
    info,
    isLive: status === "Actual",
  };
  // FNV-1a over normalized UTF-8. This fingerprint is for deduplication only.
  let hash = 0xcbf29ce484222325n;
  for (const byte of new TextEncoder().encode(JSON.stringify(alert))) {
    hash = BigInt.asUintN(64, (hash ^ BigInt(byte)) * 0x100000001b3n);
  }
  return { ...alert, contentHash: hash.toString(16).padStart(16, "0") };
}

/** CAP writes points as "latitude,longitude"; this returns EvacUp's [longitude, latitude] order. */
function capPosition(value: string): LngLat {
  const pair = value.split(",");
  const point = [Number(pair[1]), Number(pair[0])];
  if (pair.length !== 2 || pair.some((part) => !decimal.test(part)) || !isLngLat(point)) {
    throw new InvalidField("area", "Invalid CAP latitude,longitude pair");
  }
  return point;
}

type XmlElement = ReturnType<typeof parseXml>;

/** Reads one CAP area: description, polygons (closed rings), circles (center and radius in km), and geocodes. */
function parseArea(element: XmlElement): CapArea {
  return {
    areaDesc: requiredText(field(element, "areaDesc"), "area.areaDesc"),
    polygons: children(element, "polygon").map((polygon) => {
      const ring = elementText(polygon).split(/\s+/).map(capPosition);
      if (!isLinearRing(ring)) throw new InvalidField("area.polygon", "Expected a closed ring of at least four positions");
      return { type: "Polygon", coordinates: [ring] };
    }),
    circles: children(element, "circle").map((circle) => {
      const [location, radius, ...extra] = elementText(circle).split(/\s+/);
      const radiusKm = Number(radius);
      if (extra.length || !radius || !decimal.test(radius) || !Number.isFinite(radiusKm) || radiusKm < 0) {
        throw new InvalidField("area.circle", "Expected latitude,longitude and a nonnegative radius in km");
      }
      return { center: capPosition(location), radiusKm };
    }),
    geocodes: children(element, "geocode").map((geocode) => ({
      valueName: requiredText(field(geocode, "valueName"), "area.geocode.valueName"),
      value: requiredText(field(geocode, "value"), "area.geocode.value"),
    })),
  };
}

/** Reads several single-valued fields into a plain object for validation. */
function pickXml(element: XmlElement, names: readonly string[]): Record<string, unknown> {
  return Object.fromEntries(names.map((name) => [name, field(element, name)]));
}

function parseFailure(error: unknown): CapParseResult {
  if (error instanceof InvalidField) {
    return { ok: false, errors: [{ message: error.message, path: error.path }] };
  }
  return { ok: false, errors: [{ message: error instanceof Error ? error.message : "Invalid alert" }] };
}

/**
 * Parses a CAP XML alert. Never throws: all failures come back as
 * `{ ok: false, errors }` so one bad bulletin cannot crash a feed poll.
 */
export const parseCapXml: ParseCapXml = (xml, options?: CapXmlParseOptions) => {
  try {
    const root = parseXml(xml, options);
    if (!hasName(root, "alert")) throw new InvalidField("alert", "Expected a CAP alert root");
    const fields = pickXml(root, ["identifier", "sender", "sent", "status", "msgType", "scope"]);
    const referenceText = field(root, "references");
    // CAP `references` is a space-separated list of "sender,identifier,sent" triples.
    const references = referenceText ? referenceText.split(/\s+/).map((item) => {
      const triple = item.split(",");
      if (triple.length !== 3) throw new InvalidField("references", "Expected sender,identifier,sent triples");
      return reference(triple[0], triple[1], triple[2]);
    }) : [];
    const info = children(root, "info").map((entry) => normalizeInfo({
      ...pickXml(entry, [
        "language", "event", "urgency", "severity", "certainty", "effective", "onset", "expires",
        "web",
      ]),
      ...Object.fromEntries(officialTextFields.map((name) => [name, field(entry, name, options?.preserveOfficialText)])),
      category: children(entry, "category").map((category) => elementText(category)),
    }, children(entry, "area").map(parseArea), options?.preserveOfficialText));
    return { ok: true, alert: normalizeAlert(fields, references, info) };
  } catch (error) {
    return parseFailure(error);
  }
};

/** Flattens the NWS geocode map ({ UGC: [...], SAME: [...] }), ordered by key name, into a list for hashing. */
function nwsGeocodes(value: unknown): CapGeocode[] {
  if (value == null) return [];
  if (!isRecord(value)) throw new InvalidField("properties.geocode", "Expected a geocode map");
  return Object.keys(value).sort().flatMap((valueName) => {
    const codes = value[valueName];
    if (!Array.isArray(codes)) throw new InvalidField("properties.geocode", "Expected a geocode list");
    return codes.map((code) => ({ valueName, value: requiredText(code, "properties.geocode") }));
  });
}

/**
 * Adds UGC codes taken from `affectedZones` URLs (or bare codes) that the
 * geocode map did not already list, so zone matching works with either field.
 */
function nwsZoneCodes(value: unknown, geocodes: CapGeocode[]): CapGeocode[] {
  if (!Array.isArray(value)) return geocodes;
  const ugc = new Set(geocodes.filter((code) => code.valueName === "UGC").map((code) => code.value));
  const zones = new Set<string>();
  for (const url of value) {
    if (typeof url !== "string") continue;
    const code = /^(?:https:\/\/api\.weather\.gov\/zones\/[a-z]+\/)?([A-Z]{2}[CZ]\d{3})$/.exec(url)?.[1];
    if (code && !ugc.has(code)) zones.add(code);
  }
  return [...geocodes, ...[...zones].sort().map((code) => ({ valueName: "UGC", value: code }))];
}

/**
 * Converts one NWS GeoJSON feature to a CapAlert. The feature's geometry,
 * description and geocodes become a single area. Cancel, Ack, and Error
 * messages without an event have no info block. A missing scope defaults to Public because the public NWS API
 * often omits it (docs/ARCHITECTURE.md).
 */
function normalizeNwsAlert(feature: unknown, preserveOfficialText = false): CapParseResult {
  try {
    if (!isRecord(feature) || feature.type !== "Feature" || !isRecord(feature.properties)) {
      throw new InvalidField("feature", "Expected an NWS GeoJSON alert feature");
    }
    const properties = feature.properties;
    const geometry = feature.geometry;
    if (geometry != null && !isAreaGeometry(geometry)) {
      throw new InvalidField("geometry", "Expected a Polygon, MultiPolygon, or null geometry");
    }
    const refs = properties.references ?? [];
    if (!Array.isArray(refs)) throw new InvalidField("properties.references", "Expected a reference list");
    const references = refs.map((ref) => {
      if (!isRecord(ref)) throw new InvalidField("properties.references", "Expected a reference object");
      return reference(ref.sender, ref.identifier, ref.sent);
    });
    const msgType = properties.messageType;
    const areaDesc = optionalText(properties.areaDesc, "properties.areaDesc");
    const geocodes = nwsZoneCodes(properties.affectedZones, nwsGeocodes(properties.geocode));
    const polygons: CapArea["polygons"] = !geometry ? [] : [
      geometry.type === "Polygon"
        ? { type: "Polygon", coordinates: geometry.coordinates }
        : { type: "MultiPolygon", coordinates: geometry.coordinates },
    ];
    const areas: CapArea[] = areaDesc || geometry || geocodes.length
      ? [{ areaDesc: areaDesc ?? "", polygons, circles: [], geocodes }]
      : [];
    const info = properties.event == null && ["Cancel", "Ack", "Error"].includes(String(msgType)) ? [] : [
      normalizeInfo({ ...properties, category: [properties.category] }, areas, preserveOfficialText),
    ];
    return { ok: true, alert: normalizeAlert({
      ...properties,
      identifier: properties.id ?? feature.id,
      scope: properties.scope ?? "Public",
      msgType,
    }, references, info) };
  } catch (error) {
    return parseFailure(error);
  }
}

export const parseNwsAlert: ParseNwsAlert = (feature) => normalizeNwsAlert(feature);

/**
 * Parses an NWS FeatureCollection, returning one result per feature so a single
 * bad feature does not hide the others. An oversized collection returns one
 * collection-level error before any feature is parsed.
 */
export const parseNwsAlertCollection: ParseNwsAlertCollection = (collection, options?: NwsAlertCollectionParseOptions) => {
  try {
    const features = isRecord(collection) && collection.type === "FeatureCollection" ? collection.features : undefined;
    if (!Array.isArray(features)) {
      throw new InvalidField("features", "Expected an NWS GeoJSON FeatureCollection");
    }
    const { maxFeatures = 1_000 } = options ?? {};
    if (!Number.isSafeInteger(maxFeatures) || maxFeatures < 0) {
      throw new InvalidField("features", "NWS feature limit must be a nonnegative safe integer");
    }
    const count = features.length;
    if (count > maxFeatures) throw new InvalidField("features", "NWS feature count limit exceeded");
    return Array.from({ length: count }, (_, index) => normalizeNwsAlert(features[index], options?.preserveOfficialText));
  } catch (error) {
    return [parseFailure(error)];
  }
};

/** Drops exact repeats (same ID and same content hash), keeping the first copy. */
export const deduplicateAlerts: DeduplicateAlerts = (alerts) => {
  const seen = new Set<string>();
  return alerts.filter(({ id, contentHash }) => {
    const key = JSON.stringify([id, contentHash]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};

// Processing order for messages sent at the same instant: an Update or Cancel
// must come after the Alert it may replace.
const messageOrder = { Alert: 0, Update: 1, Cancel: 2, Ack: 3, Error: 4 };

/**
 * Identity of a message: status, sender, ID and send instant. Including status
 * keeps Actual, Exercise and Test streams separate, so a test Cancel can never
 * remove a real alert. The send time is compared as an instant, so equivalent
 * timestamps written with different offsets match.
 */
function messageKey(status: CapAlert["status"], sender: string, id: string, sent: string): string {
  return JSON.stringify([status, sender, id, Date.parse(sent)]);
}

/**
 * Folds a batch of messages into the set of alerts active at `now`.
 *
 * Messages are replayed in send order. An Update or Cancel removes every message
 * it references, and remembers them so a referenced message seen out of order
 * is not revived later. Only Alerts and Updates can be active. Info blocks at or
 * past their own expiry are dropped, and an alert whose info blocks have all
 * expired is dropped (one that arrived with no info blocks is kept).
 * Messages "sent" after `now` are ignored.
 */
export const getActiveAlerts: GetActiveAlerts = (alerts, now) => {
  if (!isTimestamp(now)) return [];
  const time = Date.parse(now);
  const ordered = deduplicateAlerts(alerts)
    .filter((alert) => isTimestamp(alert.sent) && Date.parse(alert.sent) <= time)
    .sort((a, b) => Date.parse(a.sent) - Date.parse(b.sent) || messageOrder[a.msgType] - messageOrder[b.msgType]);
  const active = new Map<string, CapAlert>();
  const superseded = new Set<string>();
  for (const alert of ordered) {
    if (alert.msgType === "Update" || alert.msgType === "Cancel") {
      for (const ref of alert.references) {
        const key = messageKey(alert.status, ref.sender, ref.identifier, ref.sent);
        superseded.add(key);
        active.delete(key);
      }
    }
    if (alert.msgType !== "Alert" && alert.msgType !== "Update") continue;
    const key = messageKey(alert.status, alert.sender, alert.id, alert.sent);
    if (!superseded.has(key)) active.set(key, alert);
  }
  return [...active.values()].flatMap((alert) => {
    const info = alert.info.filter((entry) => !entry.expires || Date.parse(entry.expires) > time);
    if (info.length === alert.info.length) return [alert];
    return info.length ? [{ ...alert, info }] : [];
  });
};
