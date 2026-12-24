import { isRecord, isTimestamp } from "@evacup/core";
import type { TrustedHybridKey } from "@evacup/core";
import type {
  CatalogSnapshot, MirrorsReport, OverlayDocument, PublisherCapability, PublisherRecord, PublisherScope,
  RevokedKeys, RootMetadata, TrustDirectory, TrustSignature,
} from "./types.js";

function nonempty(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

/** Catalog and overlay identifiers become filesystem path segments, so they stay inside one safe component. */
export const TRUST_ID_PATTERN = /^[a-z0-9][a-z0-9._-]*$/;

export function isTrustId(value: unknown): value is string {
  return typeof value === "string" && TRUST_ID_PATTERN.test(value) && !value.includes("..");
}

const reservedSnapshotNames = new Set([
  "root", "packs", "overlays", "catalog.json", "trust-directory.json", "revoked-keys.json",
  "mirrors.json", "mirror-state.json",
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
  if (reservedSnapshotNames.has(parts[0]) || reservedSnapshotNames.has(value)) return false;
  return parts.every((part) => /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(part));
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1;
}

function isSignature(value: unknown): value is TrustSignature {
  return isRecord(value) && (value.alg === "Ed25519" || value.alg === "ML-DSA-65")
    && nonempty(value.keyId) && typeof value.value === "string";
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
    || !isRecord(value.roles) || !isRole(value.roles.root) || !isRole(value.roles.directory)
    || !isRole(value.roles.snapshot) || !isRole(value.roles.timestamp)
    || !isRecord(value.keys) || !isRecord(value.policy) || !nonempty(value.policy.minClientSignaturePolicy)
    || !(value.policy.hybridRequiredAfter === null || isTimestamp(value.policy.hybridRequiredAfter))
    || !Array.isArray(value.signatures) || !value.signatures.every(isSignature)) {
    return null;
  }
  for (const [keyId, record] of Object.entries(value.keys)) {
    if (!nonempty(keyId) || !isRecord(record) || !Array.isArray(record.keys) || record.keys.length === 0
      || !record.keys.every(isAlgorithmKey)) {
      return null;
    }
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

function isPublisher(value: unknown): value is PublisherRecord {
  return isRecord(value) && nonempty(value.publisherId) && nonempty(value.displayName) && nonempty(value.kind)
    && Array.isArray(value.domains) && value.domains.every(nonempty)
    && (value.status === "active" || value.status === "suspended" || value.status === "retired")
    && Array.isArray(value.keys) && value.keys.every((key) => isRecord(key) && nonempty(key.keyId)
      && Array.isArray(key.keys) && key.keys.every(isAlgorithmKey)
      && isTimestamp(key.notBefore) && isTimestamp(key.notAfter)
      && (key.delegatedBy === undefined || nonempty(key.delegatedBy)))
    && Array.isArray(value.scopes) && value.scopes.length > 0 && value.scopes.every(isScope)
    && Array.isArray(value.capabilities) && value.capabilities.every((cap) => capabilities.has(cap as PublisherCapability))
    && typeof value.witnessRequired === "boolean";
}

export function parseDirectory(value: unknown): TrustDirectory | null {
  if (!isRecord(value) || value._type !== "evacup-trust-directory" || value.specVersion !== 1
    || !isPositiveInteger(value.version) || !isTimestamp(value.publishedAt) || !isTimestamp(value.expires)
    || !Array.isArray(value.publishers) || !value.publishers.every(isPublisher)
    || !Array.isArray(value.witnesses)
    || !Array.isArray(value.mirrors) || !value.mirrors.every((mirror) =>
      isRecord(mirror) && nonempty(mirror.url) && nonempty(mirror.operator))
    || !Array.isArray(value.signatures) || !value.signatures.every(isSignature)) {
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
    || !Array.isArray(value.signatures) || !value.signatures.every(isSignature)) {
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
    || !isFileRef(value.mirrors)
    || !Array.isArray(value.areas) || !value.areas.every((area) =>
      isRecord(area) && isTrustId(area.areaId) && isTrustId(area.packId) && nonempty(area.publisherId)
      && isPositiveInteger(area.sequence) && isFileRef(area.manifest)
      && Array.isArray(area.overlays) && area.overlays.every((overlay) =>
        isRecord(overlay) && isTrustId(overlay.overlayId) && isPositiveInteger(overlay.sequence)
        && typeof overlay.sha256 === "string" && /^[a-f0-9]{64}$/i.test(overlay.sha256)
        && typeof overlay.bytes === "number" && Number.isSafeInteger(overlay.bytes) && overlay.bytes >= 0))
    || !Array.isArray(value.signatures) || !value.signatures.every(isSignature)) {
    return null;
  }
  return value as unknown as CatalogSnapshot;
}

export function parseMirrors(value: unknown): MirrorsReport | null {
  if (!isRecord(value) || value._type !== "evacup-mirrors" || value.specVersion !== 1
    || !isPositiveInteger(value.version) || !isTimestamp(value.publishedAt) || !isTimestamp(value.expires)
    || !Array.isArray(value.mirrors) || !value.mirrors.every((entry) =>
      isRecord(entry) && nonempty(entry.url) && (entry.status === "healthy" || entry.status === "quarantined")
      && isTimestamp(entry.checkedAt)
      && (entry.reason === undefined || nonempty(entry.reason)))
    || !Array.isArray(value.signatures) || !value.signatures.every(isSignature)) {
    return null;
  }
  return value as unknown as MirrorsReport;
}

export function parseOverlay(value: unknown): OverlayDocument | null {
  if (!isRecord(value) || value._type !== "evacup-overlay" || value.specVersion !== 1
    || !isTrustId(value.overlayId) || !isTrustId(value.packId) || !isPositiveInteger(value.baseSequenceMin)
    || !nonempty(value.publisherId) || !isPositiveInteger(value.sequence)
    || !isTimestamp(value.publishedAt) || !isTimestamp(value.expires)
    || !Array.isArray(value.operations) || !Array.isArray(value.signatures)
    || !value.signatures.every(isSignature)) {
    return null;
  }
  for (const operation of value.operations) {
    if (!isRecord(operation)) return null;
    if (operation.op === "upsert-point") {
      if (!isRecord(operation.point) || !nonempty(operation.point.id) || !nonempty(operation.point.kind)
        || !Array.isArray(operation.point.coordinates) || operation.point.coordinates.length !== 2) {
        return null;
      }
    } else if (operation.op === "retire-point") {
      if (!nonempty(operation.id)) return null;
    } else if (operation.op === "replace-zone") {
      if (!nonempty(operation.zoneId) || !isRecord(operation.file) || !isOverlayReplacementPath(operation.file.path)
        || !isFileRef(operation.file)) {
        return null;
      }
    } else {
      return null;
    }
  }
  return value as unknown as OverlayDocument;
}

export function trustedKeysFromRoot(root: RootMetadata): TrustedHybridKey[] {
  return Object.entries(root.keys).map(([keyId, record]) => ({ keyId, keys: record.keys }));
}
