/**
 * Pack reader: loads an offline area pack and refuses anything that has been
 * altered, corrupted, or replaced with an older build.
 *
 * A pack is a folder of JSON files for one area: hazard zones, evacuation
 * points, the routing graph, and optional extras. Its `manifest.json` lists
 * every file with a SHA-256 hash and byte size. Legacy signatures use
 * Ed25519. Schema v3 authenticates the release with the publisher's
 * authorized algorithm set, including ML-DSA-65 for hybrid keys. See docs/ARCHITECTURE.md "Packs" and docs/PACK-BUILDER.md.
 *
 * Wrong evacuation data is worse than none, so every check fails closed: a bad
 * file throws instead of being partly used.
 */
import { AREA_NAMES_PATH, parseAreaNames } from "../area-names.js";
import type {
  PackBuildProvenance, PackDatasetSource, PackFile, PackFileError, PackFreshness, PackLicenseMetadata, PackManifest,
  PackMultiSignature, PackReader, PackReaderOptions, PackSignature, PackSignatureVerifier, PackSource, RoutingGraph,
  SafePoint, WaterwayCollection, ZoneSet,
} from "../types.js";
import {
  isAreaGeometry, isBounds, isDisclaimerSet, isFiniteNumber, isLineGeometry, isLngLat, isNonemptyString as nonempty,
  isPointMetadata, isRecord, isSafePointKind, isTimestamp, isZoneSemantics,
} from "../validation.js";
import { PACK_ID_PATTERN } from "../regions.js";
import { FileNamespace } from "./paths.js";
import { isMultiSignature, verifyV3WithLegacyEd25519 } from "./hybrid.js";

const digestPattern = /^[a-f0-9]{64}$/i;
// Allowed values for zone hazards, edge travel modes, and edge flags. Anything
// else makes the whole file invalid rather than being silently ignored.
const hazards = new Set(["tsunami", "earthquake", "tornado", "flood", "hurricane", "volcano"]);
const edgeModes = new Set(["walk", "drive"]);
const edgeFlags = new Set(["bridge", "closed", "unpaved", "water"]);

/** True when no two items share a key (duplicate IDs would make lookups ambiguous). */
function unique<T>(items: readonly T[], key: (item: T) => string): boolean {
  return new Set(items.map(key)).size === items.length;
}

/**
 * Path guard for file names inside a pack. Each "/"-separated part must start
 * with a letter, digit or underscore and use only a small character set, so
 * "..", empty parts, leading slashes and backslashes are all rejected. This
 * stops a manifest from pointing the reader outside the pack folder.
 */
function safePath(path: unknown): path is string {
  return typeof path === "string" && path.split("/").every((part) =>
    /^[a-zA-Z\d_](?:[a-zA-Z\d._@ -]*[a-zA-Z\d._@-])?$/.test(part));
}

/** A manifest file entry: guarded path (never the manifest itself), 64-hex SHA-256, whole-number byte size. */
function isPackFile(value: unknown): value is PackFile {
  return isRecord(value) && safePath(value.path) && value.path.toLowerCase() !== "manifest.json"
    && typeof value.sha256 === "string" && digestPattern.test(value.sha256)
    && isFiniteNumber(value.bytes) && Number.isSafeInteger(value.bytes) && value.bytes >= 0;
}

/** A data-source credit entry: every identifying and licensing field must be a non-empty string. */
function isDataset(value: unknown): value is PackDatasetSource {
  return isRecord(value) && [value.id, value.dataset, value.version, value.license, value.attribution].every(nonempty);
}

/** Shape check only; the value may be empty (an unsigned sample pack). Cryptographic checking is elsewhere. */
function isSignature(value: unknown): value is PackSignature {
  return isRecord(value) && value.algorithm === "Ed25519" && nonempty(value.keyId)
    && typeof value.value === "string";
}

/** Sequence values are positive integers that every platform can compare exactly. */
export const MAX_PACK_SEQUENCE = Number.MAX_SAFE_INTEGER;

function isPositiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1 && value <= MAX_PACK_SEQUENCE;
}

function isBuildProvenance(value: unknown): value is PackBuildProvenance {
  return isRecord(value) && nonempty(value.builderVersion) && typeof value.reproducible === "boolean"
    && (value.transparencyLogIndex === undefined
      || (typeof value.transparencyLogIndex === "number" && Number.isSafeInteger(value.transparencyLogIndex)
        && value.transparencyLogIndex >= 0));
}

function synthesizedSignature(signatures: readonly PackMultiSignature[]): PackSignature {
  const ed25519 = signatures.find((entry) => entry.alg === "Ed25519");
  if (ed25519) return { algorithm: "Ed25519", keyId: ed25519.keyId, value: ed25519.value };
  const first = signatures[0];
  return { algorithm: "Ed25519", keyId: first?.keyId ?? "unsigned", value: "" };
}

/**
 * Optional license and notice fields: each one, when present, must be a
 * non-empty string. `assemblyLimitsKeys` (copy keys for notices about the
 * limits of assembly-area data) must be a non-empty list without duplicates.
 */
function validLicenseFields(value: Partial<PackLicenseMetadata>): boolean {
  const { assemblyLimitsKeys } = value;
  return [value.license, value.attribution, value.licenseUrl, value.offer, value.disclaimer,
    value.disclaimerKey, value.assemblyLimitsKey]
    .every((field) => field === undefined || nonempty(field))
    && (assemblyLimitsKeys === undefined || (Array.isArray(assemblyLimitsKeys) && assemblyLimitsKeys.length > 0
      && assemblyLimitsKeys.every(nonempty) && unique(assemblyLimitsKeys, (key) => key)))
    && (value.databaseType === undefined || value.databaseType === "Derivative Database");
}

/**
 * Optional record of the upstream download a source came from (pinned URL,
 * archive path, and hashes), so a build can be traced back to exact inputs.
 * The archive hash and size must be given together or not at all.
 */
function validInput(value: unknown): boolean {
  return value === undefined || (isRecord(value) && safePath(value.inputPath)
    && nonempty(value.pinnedUrl) && nonempty(value.archivePath)
    && typeof value.sha256 === "string" && digestPattern.test(value.sha256)
    && isFiniteNumber(value.bytes) && Number.isSafeInteger(value.bytes) && value.bytes >= 0
    && ((value.archiveSha256 === undefined && value.archiveBytes === undefined)
      || (typeof value.archiveSha256 === "string" && digestPattern.test(value.archiveSha256)
        && isFiniteNumber(value.archiveBytes) && Number.isSafeInteger(value.archiveBytes) && value.archiveBytes >= 0)));
}

/** Optional tri-state flag: true, false, or null (not checked). */
function validLandcover(value: unknown): boolean {
  return value === undefined || value === null || typeof value === "boolean";
}

/**
 * Structural validation for schemas 1–3. Schema 3 requires signed domain,
 * release, inventory and provenance fields. A v1 manifest must not carry
 * the v2 `assemblyLimitsKeys` lists because the v1 signature would not
 * cover them. Cross-references are checked too: the
 * declared evacuation-point inventory must be a listed class "S" file, and the
 * area-names file must be the fixed path listed as class "H".
 */
function isManifest(value: unknown): value is PackManifest {
  if (!isRecord(value) || (value.schemaVersion !== 1 && value.schemaVersion !== 2 && value.schemaVersion !== 3)
    || !nonempty(value.packId) || !nonempty(value.region) || !isTimestamp(value.builtAt)
    || !Array.isArray(value.sources) || !value.sources.every(isDataset) || !unique(value.sources, (source) => source.id)
    || !Array.isArray(value.files) || !value.files.every(isPackFile)) {
    return false;
  }
  const paths = new FileNamespace();
  paths.add("manifest.json");
  if (!value.files.every((file) => paths.add(file.path))) return false;
  if (value.schemaVersion === 3) {
    if (value._type !== "evacup-pack-manifest" || value.specVersion !== 1 || !PACK_ID_PATTERN.test(value.packId)
      || value.packId === "index.json" || (value.signature !== undefined && !isSignature(value.signature))
      || !nonempty(value.safetyInventory) || !nonempty(value.packVersion) || !isBounds(value.bounds)
      || (value.distribution !== "public" && value.distribution !== "local-only")
      || value.sources.length === 0 || value.files.length === 0
      || !nonempty(value.publisherId) || !isPositiveInteger(value.sequence) || !isTimestamp(value.publishedAt)
      || !isTimestamp(value.expires) || !isBuildProvenance(value.buildProvenance)
      || !Array.isArray(value.signatures) || value.signatures.length === 0
      || !value.signatures.every(isMultiSignature)
      || !unique(value.signatures, (entry) => entry.alg + "\0" + entry.keyId)) {
      return false;
    }
  } else if (!isSignature(value.signature)) {
    return false;
  }
  const { bounds, distribution, attribution } = value;
  if (value.schemaVersion === 1) {
    // Only v2 signatures cover the notice list.
    return value.sources.every((entry) => entry.assemblyLimitsKeys === undefined)
      && value.files.every((entry) => entry.assemblyLimitsKeys === undefined)
      && (!Array.isArray(attribution) || attribution.every((entry) => !isRecord(entry) || entry.assemblyLimitsKeys === undefined));
  }
  return value.sources.every((entry) => (entry.retrievedAt === undefined || isTimestamp(entry.retrievedAt))
      && (entry.disclaimerSet === undefined || isDisclaimerSet(entry.disclaimerSet))
      && (entry.attributionKey === undefined || nonempty(entry.attributionKey))
      && (entry.zoneSemantics === undefined || isZoneSemantics(entry.zoneSemantics))
      && (entry.zoneSemanticsKey === undefined || nonempty(entry.zoneSemanticsKey))
      && validLicenseFields(entry) && validInput(entry.input))
    && value.files.every((file) => (file.class === undefined || file.class === "S" || file.class === "H")
      && validLicenseFields(file) && (file.sourceId === undefined || nonempty(file.sourceId))
      && validLandcover(file.landcoverDetected))
    && (value.packVersion === undefined || nonempty(value.packVersion))
    && (value.license === undefined || nonempty(value.license))
    && (bounds === undefined || isBounds(bounds))
    && (distribution === undefined || distribution === "public" || distribution === "local-only")
    && (attribution === undefined || (Array.isArray(attribution) && attribution.every((entry) =>
      isRecord(entry) && [entry.id, entry.license, entry.attribution].every(nonempty)
      && Array.isArray(entry.files) && entry.files.every(nonempty) && validLicenseFields(entry)
      && (entry.upstream === undefined || nonempty(entry.upstream)) && validLandcover(entry.landcoverDetected))))
    && (value.safetyInventory === undefined || value.files.some((file) =>
      file.path === value.safetyInventory && file.class === "S"))
    && (value.areaNames === undefined || (value.areaNames === AREA_NAMES_PATH
      && value.files.some((file) => file.path === AREA_NAMES_PATH && file.class === "H")));
}

/** Validate the wire shape and normalize compatibility fields before authentication. */
export function parsePackManifest(value: unknown): PackManifest | null {
  if (!isManifest(value)) return null;
  if (value.schemaVersion === 3) {
    return { ...value, signature: synthesizedSignature(value.signatures!) };
  }
  const { sequence: _unsigned, ...legacy } = value;
  return legacy;
}

/** Validates zones.json: known hazard types, unique zone IDs, valid polygon geometry. */
export function isZoneSet(value: unknown): value is ZoneSet {
  return isRecord(value) && Array.isArray(value.zones) && value.zones.every((zone) =>
    isRecord(zone) && nonempty(zone.id) && nonempty(zone.sourceId)
    && typeof zone.hazard === "string" && hazards.has(zone.hazard)
    && (zone.tsunamiSource === undefined || zone.tsunamiSource === "local" || zone.tsunamiSource === "distant")
    && (zone.outsideHazard === undefined || typeof zone.outsideHazard === "boolean")
    && (zone.zoneSemantics === undefined || isZoneSemantics(zone.zoneSemantics))
    && isAreaGeometry(zone.geometry)) && unique(value.zones, (zone) => zone.id);
}

/** Validates the optional waterways GeoJSON (line features), used for flood display and routing context. */
function isWaterways(value: unknown): value is WaterwayCollection {
  return isRecord(value) && value.type === "FeatureCollection" && Array.isArray(value.features)
    && value.features.every((feature) => isRecord(feature) && feature.type === "Feature"
      && (feature.id === undefined || nonempty(feature.id) || Number.isSafeInteger(feature.id))
      && isLineGeometry(feature.geometry) && (feature.properties === null || isRecord(feature.properties)));
}

/**
 * Returns the evacuation-point list, or null if invalid. Schema 1 stores a bare
 * array; schema 2 wraps it in an object so other metadata can sit beside it.
 */
function parseSafePoints(value: unknown, schemaVersion: number): readonly SafePoint[] | null {
  const points = schemaVersion >= 2 && isRecord(value) ? value.safePoints : value;
  return Array.isArray(points) && points.every((point) =>
    isRecord(point) && nonempty(point.id) && nonempty(point.sourceId) && isLngLat(point.coordinates)
    && isSafePointKind(point.kind) && isPointMetadata(point)
    && (point.name === undefined || typeof point.name === "string")
    && (point.nodeId === undefined || nonempty(point.nodeId))) && unique(points, (point) => point.id)
    ? points : null;
}

/**
 * Validates the routing graph. Every node needs coordinates and an elevation
 * (the router's slope model uses it), and every edge must connect known nodes,
 * have a positive length, and use only known modes and flags.
 */
function isGraph(value: unknown): value is RoutingGraph {
  if (!isRecord(value) || !Array.isArray(value.nodes) || !Array.isArray(value.edges)) return false;
  if (!value.nodes.every((node) => isRecord(node) && nonempty(node.id)
    && isLngLat(node.coordinates) && isFiniteNumber(node.elevationM)) || !unique(value.nodes, (node) => node.id)) {
    return false;
  }
  const nodeIds = new Set(value.nodes.map((node) => node.id));
  return value.edges.every((edge) => isRecord(edge) && nonempty(edge.id)
    && nodeIds.has(edge.from) && nodeIds.has(edge.to) && isFiniteNumber(edge.lengthM) && edge.lengthM > 0
    && Array.isArray(edge.modes) && edge.modes.length > 0 && edge.modes.every((mode) => edgeModes.has(mode))
    && Array.isArray(edge.flags) && edge.flags.every((flag) => edgeFlags.has(flag))
    && (edge.name === undefined || typeof edge.name === "string")
    && (edge.ref === undefined || typeof edge.ref === "string")
    && (edge.coordinates === undefined || (Array.isArray(edge.coordinates)
      && edge.coordinates.length >= 2 && edge.coordinates.every(isLngLat))))
    && unique(value.edges, (edge) => edge.id);
}

/** Strict UTF-8 decode (invalid bytes throw instead of becoming replacement characters), then JSON.parse. */
function parseJson(bytes: Uint8Array): unknown {
  return JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes));
}

/** Picks the license fields that the v2 signature covers, in a fixed order. */
function licensePayload({
  licenseUrl, offer, databaseType, disclaimer, disclaimerKey, assemblyLimitsKey, assemblyLimitsKeys,
}: Partial<PackLicenseMetadata>) {
  return { licenseUrl, offer, databaseType, disclaimer, disclaimerKey, assemblyLimitsKey, assemblyLimitsKeys };
}

/**
 * Encodes the signed fields for the manifest's schema version in fixed field order.
 *
 * The exact bytes that are signed. Both the pack builder and this reader must
 * produce identical bytes, so the field order here is part of the format:
 * reordering, adding, or dropping a field breaks every existing signature.
 *
 * - Fields are listed explicitly (never "the whole object") so unknown extra
 *   fields cannot change the payload, and every signed field is visible here.
 * - Undefined values disappear in JSON.stringify, which is how v1 omits the
 *   v2-only fields.
 * - The algorithm and key ID are signed too, so a signature cannot be replayed
 *   under a different key entry. The signature value itself is left out.
 */
export function packSignaturePayload(manifest: PackManifest): Uint8Array {
  const { schemaVersion, packId, region, builtAt, sources, files, safetyInventory, areaNames,
    packVersion, bounds, distribution, license, attribution: credits, signature } = manifest;
  const v2 = schemaVersion >= 2;
  const v3 = schemaVersion === 3;
  return new TextEncoder().encode(JSON.stringify({
    ...(v3 && { _type: manifest._type, specVersion: manifest.specVersion }),
    schemaVersion, packId, region, builtAt,
    ...(v3 && {
      publisherId: manifest.publisherId, sequence: manifest.sequence,
      publishedAt: manifest.publishedAt, expires: manifest.expires,
    }),
    sources: sources.map((entry) => {
      const { id, dataset, version, license, attribution, retrievedAt, input,
        disclaimerSet, attributionKey, zoneSemantics, zoneSemanticsKey } = entry;
      return {
        id, dataset, version, license, attribution, retrievedAt: v2 ? retrievedAt : undefined,
        ...(v2 && { ...licensePayload(entry), disclaimerSet, attributionKey, zoneSemantics, zoneSemanticsKey }),
        input: v2 && input ? {
          inputPath: input.inputPath, pinnedUrl: input.pinnedUrl, archivePath: input.archivePath,
          sha256: input.sha256, bytes: input.bytes, archiveSha256: input.archiveSha256, archiveBytes: input.archiveBytes,
        } : undefined,
      };
    }),
    files: files.map((entry) => {
      const { path, sha256, bytes, class: fileClass, sourceId, license, attribution, landcoverDetected } = entry;
      return {
        path, sha256, bytes, class: v2 ? fileClass : undefined,
        ...(v2 && { sourceId, license, attribution, ...licensePayload(entry), landcoverDetected }),
      };
    }),
    safetyInventory: v2 ? safetyInventory : undefined,
    areaNames: v2 ? areaNames : undefined,
    ...(v2 && {
      packVersion, bounds, distribution, license,
      attribution: credits?.map((entry) => ({
        id: entry.id, files: entry.files, license: entry.license, attribution: entry.attribution,
        ...licensePayload(entry), upstream: entry.upstream, landcoverDetected: entry.landcoverDetected,
      })),
    }),
    ...(v3 && {
      buildProvenance: manifest.buildProvenance && {
        builderVersion: manifest.buildProvenance.builderVersion,
        reproducible: manifest.buildProvenance.reproducible,
        transparencyLogIndex: manifest.buildProvenance.transparencyLogIndex,
      },
      signatures: (manifest.signatures ?? []).map(({ alg, keyId }) => ({ alg, keyId })),
    }),
    ...(!v3 && { signature: { algorithm: signature.algorithm, keyId: signature.keyId } }),
  }));
}

/** Creates a verifier whose trusted public keys are supplied independently of the pack. */
export function createEd25519Verifier(trustedKeys: ReadonlyMap<string, CryptoKey>): PackSignatureVerifier {
  const keys = new Map(trustedKeys);
  // Unknown key IDs, other algorithms, and values that are not exactly 64 bytes of
  // base64 (86 characters plus "==") are rejected before any crypto call. Any
  // error from decoding or the platform's crypto is treated as "not valid".
  return async (payload, signature) => {
    const key = keys.get(signature.keyId);
    if (!key || signature.algorithm !== "Ed25519" || !/^[A-Za-z\d+/]{86}==$/.test(signature.value)) return false;
    try {
      const bytes = Uint8Array.from(atob(signature.value), (character) => character.charCodeAt(0));
      return await crypto.subtle.verify("Ed25519", key, bytes, Uint8Array.from(payload));
    } catch {
      return false;
    }
  };
}

/**
 * Checks one file's bytes against its manifest entry: size first (cheap), then
 * SHA-256. Returns the failure reason, or null when the bytes match.
 */
async function verifyBytes(file: PackFile, bytes: Uint8Array): Promise<PackFileError["reason"] | null> {
  if (bytes.byteLength !== file.bytes) return "size-mismatch";
  const digest = await crypto.subtle.digest("SHA-256", Uint8Array.from(bytes));
  const hex = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
  return hex === file.sha256.toLowerCase() ? null : "hash-mismatch";
}

/** Thrown when a verifier is configured and the manifest is unsigned (and not allowed) or its signature fails. */
export class PackSignatureError extends Error {
  constructor(readonly reason: "unsigned" | "invalid") {
    super(reason === "unsigned" ? "Pack manifest is unsigned" : "Pack manifest signature is invalid");
    this.name = "PackSignatureError";
  }
}

/**
 * Creates a reader over one pack source (files on disk, the browser cache, or
 * HTTP). The manifest is read and checked once and shared by every loader.
 *
 * Checks, in order: manifest structure; rollback floor (`minimumBuiltAt` and any
 * stored floor) so an older, possibly superseded build cannot be swapped back
 * in; the signature when a verifier is configured; and each file's size and
 * hash when that file is loaded. With no verifier, signatures are not checked
 * at all (used for the unsigned sample pack and tests).
 */
export function createPackReader(
  source: PackSource, options: PackReaderOptions = {},
): PackReader & Required<Pick<PackReader, "loadFloodPack" | "loadAreaNames" | "readFreshness">> {
  const { minimumBuiltAt: minimum, minimumSequence, verifySignature: verifier, verifyHybrid, allowUnsigned, rollbackStore } = options;
  if (minimum !== undefined && !isTimestamp(minimum)) throw new Error("Invalid minimum pack build timestamp");
  if (minimumSequence !== undefined && !isPositiveInteger(minimumSequence)) {
    throw new Error("Invalid minimum pack sequence");
  }
  if (options.now !== undefined && !isTimestamp(options.now)) throw new Error("Invalid pack reader clock");
  /** Check both configured and stored floors, including a downgrade to an unsequenced schema. */
  async function tooOld(manifest: PackManifest): Promise<boolean> {
    if (minimum !== undefined && Date.parse(manifest.builtAt) < Date.parse(minimum)) return true;
    const persisted = await rollbackStore?.getMinimumBuiltAt(manifest.packId);
    if (persisted !== undefined) {
      if (!isTimestamp(persisted)) throw new Error("Invalid persisted pack build timestamp");
      if (Date.parse(manifest.builtAt) < Date.parse(persisted)) return true;
    }
    const sequence = manifest.sequence;
    if (minimumSequence !== undefined && (sequence === undefined || sequence < minimumSequence)) return true;
    const persistedSequence = await rollbackStore?.getMinimumSequence?.(manifest.packId);
    if (persistedSequence !== undefined) {
      if (!isPositiveInteger(persistedSequence)) throw new Error("Invalid persisted pack sequence");
      if (sequence === undefined || sequence < persistedSequence) return true;
    }
    if (rollbackStore && (manifest.schemaVersion === 3 || rollbackStore.getMinimumSequence || rollbackStore.acceptFloors)
      && (!rollbackStore.getMinimumSequence || !rollbackStore.acceptFloors)) {
      throw new Error("Rollback store requires sequence reads and atomic floor acceptance");
    }
    return false;
  }
  let manifestRead: Promise<PackManifest> | undefined;

  function manifestIsUnsigned(manifest: PackManifest): boolean {
    if (manifest.schemaVersion === 3) {
      return !manifest.signatures?.some((entry) => entry.value);
    }
    return !manifest.signature.value;
  }

  /** True only for a present signature that the verifier explicitly accepts; any thrown error counts as invalid. */
  async function checkSignature(manifest: PackManifest): Promise<boolean> {
    if (manifestIsUnsigned(manifest)) return false;
    try {
      const payload = packSignaturePayload(manifest);
      if (manifest.schemaVersion === 3) {
        if (verifyHybrid) return (await verifyHybrid(payload, manifest)) === true;
        if (!verifier || !manifest.signatures) return false;
        return await verifyV3WithLegacyEd25519(payload, manifest.signatures, (bytes, signature) =>
          verifier.call(options, bytes, signature));
      }
      if (!verifier) return false;
      return (await verifier.call(options, payload, { ...manifest.signature })) === true;
    } catch {
      return false;
    }
  }

  /**
   * Loads and checks the manifest once, caching the promise. When a rollback store
   * is configured, the floors are advanced only after the signature AND
   * every file hash pass, so a broken download cannot raise the floor and lock
   * out the last good pack. Signature failures stay cached (the same bytes will
   * not become valid); other errors clear the cache so a retry can succeed, for
   * example after a network failure.
   */
  function readManifest(): Promise<PackManifest> {
    manifestRead ??= source.getBytes("manifest.json").then(async (bytes) => {
      const manifest = parsePackManifest(parseJson(bytes));
      if (!manifest) throw new Error("Invalid or unsupported pack manifest");
      if (await tooOld(manifest)) throw new Error("Pack build predates the trusted minimum");
      if (verifier || verifyHybrid) {
        if (manifestIsUnsigned(manifest)) {
          if (allowUnsigned !== true) throw new PackSignatureError("unsigned");
        } else {
          if (!(await checkSignature(manifest))) throw new PackSignatureError("invalid");
          if (rollbackStore) {
            const verified = await verifyFiles(manifest);
            if (!verified.ok) {
              const { path, reason } = verified.errors[0];
              throw new Error("Pack file " + path + " failed verification (" + reason + ")");
            }
            const accepted = rollbackStore.acceptFloors
              ? await rollbackStore.acceptFloors(manifest.packId, manifest.builtAt, manifest.sequence)
              : await rollbackStore.acceptBuiltAt(manifest.packId, manifest.builtAt);
            if (accepted !== true) throw new Error("Pack build predates the trusted minimum");
          }
        }
      }
      return manifest;
    }).catch((error: unknown) => {
      if (!(error instanceof PackSignatureError)) manifestRead = undefined;
      throw error;
    });
    return manifestRead;
  }

  /**
   * Loads one listed file, verifies size and hash, then parses and validates it.
   * Also returns the manifest's source IDs so callers can reject records that
   * credit a source the manifest does not declare.
   */
  async function loadFile<T>(
    path: string,
    parse: (value: unknown, schemaVersion: number) => T | null,
  ): Promise<{ value: T; sourceIds: Set<string> }> {
    const manifest = await readManifest();
    const file = manifest.files.find((entry) => entry.path === path);
    if (!file) throw new Error("Missing pack entry " + path);
    // Snapshot the source bytes so verification and parsing use the same content.
    const bytes = Uint8Array.from(await source.getBytes(path));
    const reason = await verifyBytes(file, bytes);
    if (reason) throw new Error("Pack file " + path + " failed verification (" + reason + ")");
    const value = parse(parseJson(bytes), manifest.schemaVersion);
    if (value === null) throw new Error("Invalid pack file " + path);
    return { value, sourceIds: new Set(manifest.sources.map(({ id }) => id)) };
  }

  /** Checks every listed file and collects all failures instead of stopping at the first. */
  async function verifyFiles(manifest: PackManifest) {
    const errors: PackFileError[] = [];
    for (const file of manifest.files) {
      const { path } = file;
      try {
        if (!isPackFile(file)) throw new Error("Invalid pack entry");
        const reason = await verifyBytes(file, await source.getBytes(path));
        if (reason) errors.push({ path, reason });
      } catch {
        errors.push({ path, reason: "unreadable" });
      }
    }
    return errors.length ? { ok: false as const, errors } : { ok: true as const };
  }

  /** Loads a zones file; `floodOnly` requires every zone to be a flood zone (for flood-zones.json). */
  async function loadZones(path: string, floodOnly = false): Promise<ZoneSet> {
    const { value, sourceIds } = await loadFile(path, (data) => isZoneSet(data)
      && (!floodOnly || data.zones.every(({ hazard }) => hazard === "flood")) ? data : null);
    if (value.zones.some(({ sourceId }) => !sourceIds.has(sourceId))) throw new Error("Unknown zone source");
    return value;
  }

  async function loadGraph(): Promise<RoutingGraph> {
    return (await loadFile("graph.json", (data) => isGraph(data) ? data : null)).value;
  }

  return {
    /** Returns a copy so callers cannot mutate the cached, verified manifest. */
    async readManifest() {
      return structuredClone(await readManifest());
    },
    /** Checks an arbitrary manifest object against this reader's verifier and rollback floor. */
    async verifySignature(manifest) {
      const parsed = parsePackManifest(manifest);
      return parsed !== null && !await tooOld(parsed) && checkSignature(parsed);
    },
    verifyFiles,
    loadZones: () => loadZones("zones.json"),
    /** Loads optional flood-zones.json. Absent files return undefined. */
    async loadFloodZones() {
      const { files } = await readManifest();
      if (!files.some((file) => file.path === "flood-zones.json")) return undefined;
      return loadZones("flood-zones.json", true);
    },
    async loadSafePoints() {
      const { value, sourceIds } = await loadFile("safe-points.json", parseSafePoints);
      if (value.some(({ sourceId }) => !sourceIds.has(sourceId))) throw new Error("Unknown safe point source");
      return value;
    },
    loadGraph,
    /** Optional place-name labels (schema 2 only). A file that is declared but missing returns undefined. */
    async loadAreaNames() {
      const { schemaVersion, areaNames } = await readManifest();
      if (schemaVersion < 2 || areaNames === undefined) return undefined;
      try {
        return (await loadFile(areaNames, parseAreaNames)).value;
      } catch (error) {
        // A missing optional payload has no label data. Whole-pack verification
        // still flags a declared file that is unavailable.
        if (isRecord(error) && (error.code === "ENOENT" || error.status === 404)) return undefined;
        throw error;
      }
    },
    /** Schema v3 expiry. Expired packs stay usable offline and report `stale`. */
    async readFreshness(): Promise<PackFreshness> {
      const manifest = await readManifest();
      if (manifest.schemaVersion !== 3 || !manifest.expires) return "fresh";
      const now = Date.parse(options.now ?? new Date().toISOString());
      return Date.parse(manifest.expires) < now ? "stale" : "fresh";
    },
    /**
     * Loads the flood-related layers: flood zones from zones.json plus the optional
     * flood-zones.json, the graph, and optional waterways. `zones` is undefined
     * when the pack has no flood zones at all.
     */
    async loadFloodPack() {
      const { bounds, files } = await readManifest();
      const listed = (path: string) => files.some((file) => file.path === path);
      const [general, flood, graph, waterways] = await Promise.all([
        loadZones("zones.json"),
        listed("flood-zones.json") ? loadZones("flood-zones.json", true) : undefined,
        loadGraph(),
        listed("waterways.geojson")
          ? loadFile("waterways.geojson", (data) => isWaterways(data) ? data : null).then(({ value }) => value)
          : undefined,
      ]);
      const generalFloodZones = general.zones.filter(({ hazard }) => hazard === "flood");
      return { bounds, graph, waterways, zones: flood || generalFloodZones.length
        ? { zones: [...generalFloodZones, ...(flood?.zones ?? [])] } : undefined };
    },
  };
}
