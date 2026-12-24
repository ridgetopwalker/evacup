import { FileNamespace, isLngLat, isRecord, isSafePointKind, isTimestamp, PACK_ID_PATTERN } from "@evacup/core";
import type { TrustedHybridKey } from "@evacup/core";
import type {
  CatalogSnapshot, MirrorsReport, OverlayDocument, PublisherCapability, PublisherRecord, PublisherScope,
  RevokedKeys, RootMetadata, TrustDirectory, TrustSignature,
} from "./types.js";

function nonempty(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

/** Catalog and overlay identifiers become filesystem path segments, so they stay inside one safe component. */
export const TRUST_ID_PATTERN = PACK_ID_PATTERN;

export function isTrustId(value: unknown): value is string {
  return typeof value === "string" && TRUST_ID_PATTERN.test(value);
}

const reservedSnapshotNames = new Set([
  "root", "packs", "overlays", "catalog.json", "trust-directory.json", "revoked-keys.json",
  "mirrors.json", "mirror-state.json", "manifest.json",
]);

/**
 * Overlay replacement files are resolved relative to the overlay's own
 * directory. Absolute paths, `..`, empty segments, and names that collide with
 * snapshot metadata are rejected before any fetch or staging write.
 */
export function isOverlayReplacementPath(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0 || value.startsWith("/") || value.includes("\\")
    || value.includes("\0") || value.includes("..")) {
    return false;
  }
  const parts = value.split("/");
  if (parts.some((part) => part.length === 0 || part === "." || part === "..")) return false;
  if (reservedSnapshotNames.has(parts[0].toLowerCase())) return false;
  return parts.every((part) => !part.endsWith(".") && /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(part));
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1;
}

function isSignature(value: unknown): value is TrustSignature {
  return isRecord(value) && (value.alg === "Ed25519" || value.alg === "ML-DSA-65")
    && nonempty(value.keyId) && typeof value.value === "string";
}

function isSignatureList(value: unknown): value is TrustSignature[] {
  return Array.isArray(value) && value.length > 0 && value.every(isSignature);
}

function isAlgorithmKey(value: unknown): value is TrustedHybridKey["keys"][number] {
  return isRecord(value) && (value.alg === "Ed25519" || value.alg === "ML-DSA-65") && nonempty(value.publicKey);
}

function isRole(value: unknown): value is { keyIds: string[]; threshold: number } {
  return isRecord(value) && Array.isArray(value.keyIds) && value.keyIds.every(nonempty)
    && isPositiveInteger(value.threshold) && value.threshold <= value.keyIds.length
    && new Set(value.keyIds).size === value.keyIds.length;
}

export function parseRoot(value: unknown): RootMetadata | null {
  if (!isRecord(value) || value._type !== "evacup-root" || value.specVersion !== 1
    || !isPositiveInteger(value.version) || !isTimestamp(value.publishedAt) || !isTimestamp(value.expires)
    || !isRecord(value.steward) || !nonempty(value.steward.name) || !nonempty(value.steward.contact)
    || !isRecord(value.roles) || Object.keys(value.roles).length !== 4 || !isRole(value.roles.root) || !isRole(value.roles.directory)
    || !isRole(value.roles.snapshot) || !isRole(value.roles.timestamp)
    || !isRecord(value.keys) || !isRecord(value.policy) || !nonempty(value.policy.minClientSignaturePolicy)
    || !(value.policy.hybridRequiredAfter === null || isTimestamp(value.policy.hybridRequiredAfter))
    || !isSignatureList(value.signatures)) {
    return null;
  }
  for (const [keyId, record] of Object.entries(value.keys)) {
    if (!nonempty(keyId) || !isRecord(record) || !Array.isArray(record.keys) || record.keys.length === 0
      || !record.keys.every(isAlgorithmKey)) {
      return null;
    }
  }
  const keyIds = new Set(Object.keys(value.keys));
  for (const role of [value.roles.root, value.roles.directory, value.roles.snapshot, value.roles.timestamp]) {
    if (!role.keyIds.every((id) => keyIds.has(id))) return null;
  }
  return value as unknown as RootMetadata;
}

function isScope(value: unknown): value is PublisherScope {
  if (!isRecord(value)) return false;
  if (value.type === "bbox") {
    return Array.isArray(value.bounds) && value.bounds.length === 4
      && value.bounds.every((n) => typeof n === "number" && Number.isFinite(n));
  }
  return value.type === "fips" && Array.isArray(value.codes) && value.codes.length > 0
    && value.codes.every((code) => typeof code === "string" && /^\d{5}$/.test(code));
}

const capabilities = new Set<PublisherCapability>(["pack", "overlay:points", "overlay:zones"]);

function isDirectoryKey(key: unknown): boolean {
  return isRecord(key) && nonempty(key.keyId) && Array.isArray(key.keys) && key.keys.length > 0
    && key.keys.every(isAlgorithmKey) && isTimestamp(key.notBefore) && isTimestamp(key.notAfter)
    && (key.delegatedBy === undefined || nonempty(key.delegatedBy));
}

function isPublisher(value: unknown): value is PublisherRecord {
  return isRecord(value) && nonempty(value.publisherId) && nonempty(value.displayName) && nonempty(value.kind)
    && Array.isArray(value.domains) && value.domains.every(nonempty)
    && (value.status === "active" || value.status === "suspended" || value.status === "retired")
    && Array.isArray(value.keys) && value.keys.every(isDirectoryKey)
    && Array.isArray(value.scopes) && value.scopes.length > 0 && value.scopes.every(isScope)
    && Array.isArray(value.capabilities) && value.capabilities.every((cap) => capabilities.has(cap as PublisherCapability))
    && typeof value.witnessRequired === "boolean";
}

export function parseDirectory(value: unknown): TrustDirectory | null {
  if (!isRecord(value) || value._type !== "evacup-trust-directory" || value.specVersion !== 1
    || !isPositiveInteger(value.version) || !isTimestamp(value.publishedAt) || !isTimestamp(value.expires)
    || !Array.isArray(value.publishers) || !value.publishers.every(isPublisher)
    || !Array.isArray(value.witnesses) || !value.witnesses.every((witness) =>
      isRecord(witness) && nonempty(witness.witnessId) && nonempty(witness.displayName)
      && Array.isArray(witness.keys) && witness.keys.length > 0 && witness.keys.every(isDirectoryKey))
    || new Set(value.witnesses.map((entry) => entry.witnessId)).size !== value.witnesses.length
    || !Array.isArray(value.mirrors) || !value.mirrors.every((mirror) =>
      isRecord(mirror) && nonempty(mirror.url) && nonempty(mirror.operator))
    || !isSignatureList(value.signatures)) {
    return null;
  }
  return value as unknown as TrustDirectory;
}

export function parseRevocations(value: unknown): RevokedKeys | null {
  if (!isRecord(value) || value._type !== "evacup-revocations" || value.specVersion !== 1
    || !isPositiveInteger(value.version) || !isTimestamp(value.publishedAt)
    || !Array.isArray(value.revoked) || !value.revoked.every((entry) =>
      isRecord(entry) && nonempty(entry.keyId) && isTimestamp(entry.revokedAt) && nonempty(entry.reason)
      && (entry.invalidatesSignedAfter === undefined || isTimestamp(entry.invalidatesSignedAfter)))
    || !isSignatureList(value.signatures)) {
    return null;
  }
  return value as unknown as RevokedKeys;
}

function isFileRef(value: unknown): boolean {
  return isRecord(value) && typeof value.sha256 === "string" && /^[a-f0-9]{64}$/i.test(value.sha256)
    && typeof value.bytes === "number" && Number.isSafeInteger(value.bytes) && value.bytes >= 0;
}

export function parseCatalog(value: unknown): CatalogSnapshot | null {
  if (!isRecord(value) || value._type !== "evacup-catalog" || value.specVersion !== 1
    || !isPositiveInteger(value.version) || !isTimestamp(value.publishedAt) || !isTimestamp(value.expires)
    || !isRecord(value.directory) || !isPositiveInteger(value.directory.version) || !isFileRef(value.directory)
    || !isRecord(value.revocations) || !isPositiveInteger(value.revocations.version) || !isFileRef(value.revocations)
    || !isFileRef(value.mirrors) || (value.areasIndex !== undefined && !isFileRef(value.areasIndex))
    || !Array.isArray(value.areas) || !value.areas.every((area) =>
      isRecord(area) && isTrustId(area.areaId) && isTrustId(area.packId) && nonempty(area.publisherId)
      && isPositiveInteger(area.sequence) && isFileRef(area.manifest)
      && Array.isArray(area.overlays) && area.overlays.every((overlay) =>
        isRecord(overlay) && isTrustId(overlay.overlayId) && isPositiveInteger(overlay.sequence)
        && typeof overlay.sha256 === "string" && /^[a-f0-9]{64}$/i.test(overlay.sha256)
        && typeof overlay.bytes === "number" && Number.isSafeInteger(overlay.bytes) && overlay.bytes >= 0))
    || !isSignatureList(value.signatures)) {
    return null;
  }
  const catalog = value as unknown as CatalogSnapshot;
  if (new Set(catalog.areas.map((area) => area.packId)).size !== catalog.areas.length
    || new Set(catalog.areas.map((area) => area.areaId)).size !== catalog.areas.length) return null;
  for (const area of catalog.areas) {
    if (area.packId === "index.json"
      || new Set(area.overlays.map((ref) => ref.overlayId)).size !== area.overlays.length) return null;
  }
  return catalog;
}

export function parseMirrors(value: unknown): MirrorsReport | null {
  if (!isRecord(value) || value._type !== "evacup-mirrors" || value.specVersion !== 1
    || !isPositiveInteger(value.version) || !isTimestamp(value.publishedAt) || !isTimestamp(value.expires)
    || (value.newestCatalogVersion !== undefined && !isPositiveInteger(value.newestCatalogVersion))
    || !Array.isArray(value.mirrors) || !value.mirrors.every((entry) =>
      isRecord(entry) && nonempty(entry.url) && (entry.status === "healthy" || entry.status === "quarantined")
      && isTimestamp(entry.checkedAt) && (entry.catalogVersion === undefined || isPositiveInteger(entry.catalogVersion))
      && (entry.reason === undefined || nonempty(entry.reason)))
    || !isSignatureList(value.signatures)) {
    return null;
  }
  return value as unknown as MirrorsReport;
}

export function parseOverlay(value: unknown): OverlayDocument | null {
  if (!isRecord(value) || value._type !== "evacup-overlay" || value.specVersion !== 1
    || !isTrustId(value.overlayId) || !isTrustId(value.packId) || !isPositiveInteger(value.baseSequenceMin)
    || !nonempty(value.publisherId) || !isPositiveInteger(value.sequence)
    || !isTimestamp(value.publishedAt) || !isTimestamp(value.expires)
    || !Array.isArray(value.operations) || !isSignatureList(value.signatures)) {
    return null;
  }
  const zoneIds = new Set<string>();
  const paths = new FileNamespace();
  paths.add(value.overlayId + ".json");
  for (const operation of value.operations) {
    if (!isRecord(operation)) return null;
    if (operation.op === "upsert-point") {
      if (!isRecord(operation.point) || !nonempty(operation.point.id) || !isSafePointKind(operation.point.kind)
        || !isLngLat(operation.point.coordinates)
        || (operation.point.sourceId !== undefined && !nonempty(operation.point.sourceId))
        || (operation.point.name !== undefined && typeof operation.point.name !== "string")) {
        return null;
      }
    } else if (operation.op === "retire-point") {
      if (!nonempty(operation.id)) return null;
    } else if (operation.op === "replace-zone") {
      if (!nonempty(operation.zoneId) || !isRecord(operation.file) || !isOverlayReplacementPath(operation.file.path)
        || !isFileRef(operation.file) || zoneIds.has(operation.zoneId) || !paths.add(operation.file.path)) {
        return null;
      }
      zoneIds.add(operation.zoneId);
    } else {
      return null;
    }
  }
  return value as unknown as OverlayDocument;
}

export function trustedKeysFromRoot(root: RootMetadata): TrustedHybridKey[] {
  return Object.entries(root.keys).map(([keyId, record]) => ({ keyId, keys: record.keys }));
}
