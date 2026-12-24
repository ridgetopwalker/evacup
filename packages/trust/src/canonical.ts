/**
 * Canonical signed payloads. Field order is part of the format: reordering,
 * adding, or dropping a field breaks every existing signature. Signature
 * values are excluded; {alg, keyId} pairs are included so a signature cannot
 * be replayed under a different key or algorithm.
 */
import type {
  CatalogSnapshot, MirrorsReport, OverlayDocument, PublisherKeyRecord, RevokedKeys, RootMetadata, TrustDirectory,
} from "./types.js";

function encode(value: unknown): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(value));
}

function signaturePairs(signatures: readonly { alg: string; keyId: string }[]) {
  return signatures.map(({ alg, keyId }) => ({ alg, keyId }));
}

function sortedKeys(keys: RootMetadata["keys"]) {
  const ordered: Record<string, { keys: { alg: string; publicKey: string }[] }> = Object.create(null);
  for (const keyId of Object.keys(keys).sort()) {
    ordered[keyId] = {
      keys: keys[keyId].keys.map(({ alg, publicKey }) => ({ alg, publicKey })),
    };
  }
  return ordered;
}

export function rootPayload(root: RootMetadata): Uint8Array {
  return encode({
    _type: root._type,
    specVersion: root.specVersion,
    version: root.version,
    publishedAt: root.publishedAt,
    expires: root.expires,
    steward: { name: root.steward.name, contact: root.steward.contact },
    roles: {
      root: { keyIds: [...root.roles.root.keyIds], threshold: root.roles.root.threshold },
      directory: { keyIds: [...root.roles.directory.keyIds], threshold: root.roles.directory.threshold },
      snapshot: { keyIds: [...root.roles.snapshot.keyIds], threshold: root.roles.snapshot.threshold },
      timestamp: { keyIds: [...root.roles.timestamp.keyIds], threshold: root.roles.timestamp.threshold },
    },
    keys: sortedKeys(root.keys),
    policy: {
      minClientSignaturePolicy: root.policy.minClientSignaturePolicy,
      hybridRequiredAfter: root.policy.hybridRequiredAfter,
    },
    signatures: signaturePairs(root.signatures),
  });
}

function directoryKey(key: PublisherKeyRecord) {
  return {
    keyId: key.keyId,
    keys: key.keys.map(({ alg, publicKey }) => ({ alg, publicKey })),
    notBefore: key.notBefore,
    notAfter: key.notAfter,
    delegatedBy: key.delegatedBy,
  };
}

export function directoryPayload(directory: TrustDirectory): Uint8Array {
  return encode({
    _type: directory._type,
    specVersion: directory.specVersion,
    version: directory.version,
    publishedAt: directory.publishedAt,
    expires: directory.expires,
    publishers: directory.publishers.map((publisher) => ({
      publisherId: publisher.publisherId,
      displayName: publisher.displayName,
      kind: publisher.kind,
      domains: [...publisher.domains],
      status: publisher.status,
      keys: publisher.keys.map(directoryKey),
      scopes: publisher.scopes.map((scope) => scope.type === "bbox"
        ? { type: "bbox", bounds: [...scope.bounds] }
        : { type: "fips", codes: [...scope.codes] }),
      capabilities: [...publisher.capabilities],
      witnessRequired: publisher.witnessRequired,
    })),
    witnesses: directory.witnesses.map(({ witnessId, displayName, keys }) => ({
      witnessId, displayName, keys: keys.map(directoryKey),
    })),
    mirrors: directory.mirrors.map(({ url, operator }) => ({ url, operator })),
    signatures: signaturePairs(directory.signatures),
  });
}

export function revocationsPayload(revocations: RevokedKeys): Uint8Array {
  return encode({
    _type: revocations._type,
    specVersion: revocations.specVersion,
    version: revocations.version,
    publishedAt: revocations.publishedAt,
    revoked: revocations.revoked.map((entry) => ({
      keyId: entry.keyId,
      revokedAt: entry.revokedAt,
      reason: entry.reason,
      invalidatesSignedAfter: entry.invalidatesSignedAfter,
    })),
    signatures: signaturePairs(revocations.signatures),
  });
}

export function catalogPayload(catalog: CatalogSnapshot): Uint8Array {
  return encode({
    _type: catalog._type,
    specVersion: catalog.specVersion,
    version: catalog.version,
    publishedAt: catalog.publishedAt,
    expires: catalog.expires,
    directory: {
      version: catalog.directory.version, sha256: catalog.directory.sha256, bytes: catalog.directory.bytes,
    },
    revocations: {
      version: catalog.revocations.version, sha256: catalog.revocations.sha256, bytes: catalog.revocations.bytes,
    },
    areasIndex: catalog.areasIndex && { sha256: catalog.areasIndex.sha256, bytes: catalog.areasIndex.bytes },
    areas: catalog.areas.map((area) => ({
      areaId: area.areaId,
      packId: area.packId,
      publisherId: area.publisherId,
      sequence: area.sequence,
      manifest: { sha256: area.manifest.sha256, bytes: area.manifest.bytes },
      overlays: area.overlays.map((overlay) => ({
        overlayId: overlay.overlayId, sequence: overlay.sequence, sha256: overlay.sha256, bytes: overlay.bytes,
      })),
    })),
    mirrors: { sha256: catalog.mirrors.sha256, bytes: catalog.mirrors.bytes },
    signatures: signaturePairs(catalog.signatures),
  });
}

export function mirrorsPayload(report: MirrorsReport): Uint8Array {
  return encode({
    _type: report._type,
    specVersion: report.specVersion,
    version: report.version,
    publishedAt: report.publishedAt,
    expires: report.expires,
    newestCatalogVersion: report.newestCatalogVersion,
    mirrors: report.mirrors.map((entry) => ({
      url: entry.url,
      status: entry.status,
      reason: entry.reason,
      latencyMs: entry.latencyMs,
      catalogVersion: entry.catalogVersion,
      checkedAt: entry.checkedAt,
    })),
    signatures: signaturePairs(report.signatures),
  });
}

export function overlayPayload(overlay: OverlayDocument): Uint8Array {
  return encode({
    _type: overlay._type,
    specVersion: overlay.specVersion,
    overlayId: overlay.overlayId,
    packId: overlay.packId,
    baseSequenceMin: overlay.baseSequenceMin,
    publisherId: overlay.publisherId,
    sequence: overlay.sequence,
    publishedAt: overlay.publishedAt,
    expires: overlay.expires,
    operations: overlay.operations.map((operation) => {
      if (operation.op === "upsert-point") {
        return {
          op: operation.op,
          point: {
            id: operation.point.id,
            name: operation.point.name,
            coordinates: [...operation.point.coordinates],
            kind: operation.point.kind,
            sourceId: operation.point.sourceId,
          },
        };
      }
      if (operation.op === "retire-point") return { op: operation.op, id: operation.id };
      return {
        op: operation.op,
        zoneId: operation.zoneId,
        file: { path: operation.file.path, bytes: operation.file.bytes, sha256: operation.file.sha256 },
      };
    }),
    signatures: signaturePairs(overlay.signatures),
  });
}
