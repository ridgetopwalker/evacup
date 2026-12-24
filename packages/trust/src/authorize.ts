/**
 * Pack authorization against a verified Trust Directory. A matching file hash
 * is not enough: the publisher, key window, revocation list, capability,
 * signature policy, and geographic scope all have to pass.
 */
import { createHybridPackVerifier, packSignaturePayload } from "@evacup/core";
import type { PackManifest, SafePoint, ZoneSet } from "@evacup/core";
import {
  findPublisher, findPublisherKey, keyIsInWindow, keyIsRevoked,
} from "./directory.js";
import { assertPackInScope } from "./scope.js";
import type { CatalogArea, RevokedKeys, RootMetadata, TrustDirectory, TrustVerifyOptions } from "./types.js";
import { assertKeyMeetsPolicy, TrustError } from "./verify.js";

export async function authorizePack(
  manifest: PackManifest,
  input: {
    directory: TrustDirectory;
    revocations: RevokedKeys;
    root: RootMetadata;
    catalogArea?: CatalogArea;
    zones: ZoneSet;
    points: readonly SafePoint[];
    fips?: readonly string[];
    options?: TrustVerifyOptions;
  },
): Promise<void> {
  if (manifest.schemaVersion !== 3 || !manifest.publisherId || manifest.sequence === undefined || !manifest.publishedAt) {
    throw new TrustError("pack-legacy", "Directory authorization applies to schemaVersion 3 packs");
  }
  if (input.catalogArea) {
    if (input.catalogArea.packId !== manifest.packId) {
      throw new TrustError("catalog-pack", "Catalog packId does not match the manifest");
    }
    if (input.catalogArea.publisherId !== manifest.publisherId) {
      throw new TrustError("catalog-publisher", "Catalog publisherId does not match the manifest");
    }
    if (input.catalogArea.sequence !== manifest.sequence) {
      throw new TrustError("catalog-sequence", "Catalog sequence does not match the manifest");
    }
  }
  const publisher = findPublisher(input.directory, manifest.publisherId);
  if (!publisher) throw new TrustError("publisher-unknown", "Pack publisher is not in the directory");
  if (publisher.witnessRequired) {
    throw new TrustError("witness-required", "Publisher requires a witness co-signature");
  }
  const now = input.options?.now ?? new Date().toISOString();
  const signatures = manifest.signatures ?? [];
  const keyIds = [...new Set(signatures.map((signature) => signature.keyId))];
  if (keyIds.length === 0) throw new TrustError("pack-unsigned", "Pack is unsigned");
  const trusted = [];
  for (const keyId of keyIds) {
    const key = findPublisherKey(publisher, keyId);
    if (!key) throw new TrustError("pack-key", "Pack key is not listed for the publisher");
    assertKeyMeetsPolicy(key.keys, input.root.policy, now);
    if (!keyIsInWindow(key, manifest.publishedAt)) {
      throw new TrustError("pack-key-window", "Pack key is outside its validity window");
    }
    if (keyIsRevoked(input.revocations, keyId, manifest.publishedAt)) {
      throw new TrustError("pack-revoked", "Pack key is revoked");
    }
    trusted.push({ keyId, keys: key.keys });
  }
  const verifier = createHybridPackVerifier(trusted, { mlDsaVerify: input.options?.mlDsaVerify });
  if (!await verifier(packSignaturePayload(manifest), manifest)) {
    throw new TrustError("pack-signature", "Pack signature is invalid");
  }
  assertPackInScope(publisher, manifest, input.zones, input.points, input.fips);
}
