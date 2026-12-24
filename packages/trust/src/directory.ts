import type { TrustedHybridKey } from "@evacup/core";
import { catalogPayload, directoryPayload, mirrorsPayload, revocationsPayload } from "./canonical.js";
import { parseCatalog, parseDirectory, parseMirrors, parseRevocations, trustedKeysFromRoot } from "./parse.js";
import type {
  CatalogSnapshot, MirrorsReport, PublisherKeyRecord, PublisherRecord, RevokedKeys, RootMetadata,
  TrustDirectory, TrustVerifyOptions,
} from "./types.js";
import { assertThreshold, isExpired, sha256Hex, TrustError } from "./verify.js";

function keysForRole(root: RootMetadata, role: "directory" | "snapshot" | "timestamp"): TrustedHybridKey[] {
  const ids = new Set(root.roles[role].keyIds);
  return trustedKeysFromRoot(root).filter((key) => ids.has(key.keyId));
}

export async function verifyDirectory(
  value: unknown, root: RootMetadata, options: TrustVerifyOptions = {},
): Promise<TrustDirectory> {
  const directory = parseDirectory(value);
  if (!directory) throw new TrustError("directory-invalid", "Trust directory is invalid");
  const now = options.now ?? new Date().toISOString();
  if (isExpired(directory.expires, now)) throw new TrustError("directory-expired", "Trust directory is expired");
  await assertThreshold(
    directoryPayload(directory), directory.signatures, keysForRole(root, "directory"), root.roles.directory, options,
  );
  return directory;
}

export async function verifyRevocations(
  value: unknown, root: RootMetadata, options: TrustVerifyOptions = {},
): Promise<RevokedKeys> {
  const revocations = parseRevocations(value);
  if (!revocations) throw new TrustError("revocations-invalid", "Revocations file is invalid");
  await assertThreshold(
    revocationsPayload(revocations), revocations.signatures, keysForRole(root, "directory"),
    root.roles.directory, options,
  );
  return revocations;
}

export async function verifyCatalog(
  value: unknown, root: RootMetadata, options: TrustVerifyOptions & { minimumVersion?: number } = {},
): Promise<CatalogSnapshot> {
  const catalog = parseCatalog(value);
  if (!catalog) throw new TrustError("catalog-invalid", "Catalog is invalid");
  const now = options.now ?? new Date().toISOString();
  if (isExpired(catalog.expires, now)) throw new TrustError("catalog-expired", "Catalog is expired");
  if (options.minimumVersion !== undefined && catalog.version < options.minimumVersion) {
    throw new TrustError("catalog-rollback", "Catalog version is older than the trusted minimum");
  }
  await assertThreshold(
    catalogPayload(catalog), catalog.signatures, keysForRole(root, "snapshot"), root.roles.snapshot, options,
  );
  return catalog;
}

export async function verifyMirrorsReport(
  value: unknown, root: RootMetadata, options: TrustVerifyOptions = {},
): Promise<MirrorsReport> {
  const report = parseMirrors(value);
  if (!report) throw new TrustError("mirrors-invalid", "Mirrors report is invalid");
  const now = options.now ?? new Date().toISOString();
  if (isExpired(report.expires, now)) throw new TrustError("mirrors-expired", "Mirrors report is expired");
  await assertThreshold(
    mirrorsPayload(report), report.signatures, keysForRole(root, "timestamp"), root.roles.timestamp, options,
  );
  return report;
}

export async function assertCatalogBindings(
  catalog: CatalogSnapshot, directoryBytes: Uint8Array, revocationBytes: Uint8Array, mirrorsBytes: Uint8Array,
): Promise<void> {
  if (await sha256Hex(directoryBytes) !== catalog.directory.sha256.toLowerCase()
    || directoryBytes.byteLength !== catalog.directory.bytes) {
    throw new TrustError("catalog-directory", "Catalog directory hash does not match");
  }
  if (await sha256Hex(revocationBytes) !== catalog.revocations.sha256.toLowerCase()
    || revocationBytes.byteLength !== catalog.revocations.bytes) {
    throw new TrustError("catalog-revocations", "Catalog revocations hash does not match");
  }
  if (await sha256Hex(mirrorsBytes) !== catalog.mirrors.sha256.toLowerCase()
    || mirrorsBytes.byteLength !== catalog.mirrors.bytes) {
    throw new TrustError("catalog-mirrors", "Catalog mirrors hash does not match");
  }
}

export function findPublisher(directory: TrustDirectory, publisherId: string): PublisherRecord | null {
  return directory.publishers.find((publisher) => publisher.publisherId === publisherId) ?? null;
}

export function findPublisherKey(publisher: PublisherRecord, keyId: string): PublisherKeyRecord | null {
  return publisher.keys.find((key) => key.keyId === keyId) ?? null;
}

export function keyIsRevoked(
  revocations: RevokedKeys, keyId: string, signedAt: string,
): boolean {
  const entry = revocations.revoked.find((item) => item.keyId === keyId);
  if (!entry) return false;
  if (entry.invalidatesSignedAfter) return Date.parse(signedAt) >= Date.parse(entry.invalidatesSignedAfter);
  return true;
}

export function keyIsInWindow(key: PublisherKeyRecord, signedAt: string): boolean {
  const time = Date.parse(signedAt);
  return time >= Date.parse(key.notBefore) && time <= Date.parse(key.notAfter);
}
