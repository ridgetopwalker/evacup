/**
 * Writes committed golden vectors from freshly generated TEST keys.
 * Private keys are discarded after signing; only public keys and signatures remain.
 */
import { writeFileSync } from "node:fs";
import { encodeBase64, generateMlDsa65KeyPair, packSignaturePayload, signMlDsa65 } from "@evacup/core";
import type { PackManifest } from "@evacup/core";
import {
  catalogPayload, directoryPayload, generateTestHybridKey, overlayPayload, revocationsPayload, rootPayload,
  signaturePlaceholders, signPayload,
} from "../src/index.js";
import type { CatalogSnapshot, OverlayDocument, RevokedKeys, RootMetadata, TrustDirectory } from "../src/index.js";

const NOW = "2027-03-01T00:00:00Z";

async function main() {
  const rootKeys = await Promise.all(["root-a", "root-b", "root-c"].map((id) => generateTestHybridKey(id, true)));
  const rootUnsigned: RootMetadata = {
    _type: "evacup-root", specVersion: 1, version: 1,
    publishedAt: "2027-01-15T00:00:00Z", expires: "2028-01-15T00:00:00Z",
    steward: { name: "RidgetopWalker LLC", contact: "dev@ridgetopwalker.com" },
    roles: {
      root: { keyIds: ["root-a", "root-b", "root-c"], threshold: 2 },
      directory: { keyIds: ["root-a"], threshold: 1 },
      snapshot: { keyIds: ["root-a"], threshold: 1 },
      timestamp: { keyIds: ["root-a"], threshold: 1 },
    },
    keys: Object.fromEntries(rootKeys.map((key) => [key.material.keyId, key.record])),
    policy: { minClientSignaturePolicy: "ed25519", hybridRequiredAfter: null },
    signatures: signaturePlaceholders(rootKeys.map((key) => key.material)),
  };
  const root: RootMetadata = {
    ...rootUnsigned,
    signatures: await signPayload(rootPayload(rootUnsigned), rootKeys.map((key) => key.material)),
  };

  const publisher = await generateTestHybridKey("pcem-2027-a", true);
  const directoryUnsigned: TrustDirectory = {
    _type: "evacup-trust-directory", specVersion: 1, version: 1,
    publishedAt: "2027-02-01T00:00:00Z", expires: "2027-05-01T00:00:00Z",
    publishers: [{
      publisherId: "pacific-county-em",
      displayName: "Pacific County Emergency Management",
      kind: "government",
      domains: ["example.invalid"],
      status: "active",
      keys: [{
        keyId: publisher.material.keyId, keys: publisher.record.keys,
        notBefore: "2027-02-01T00:00:00Z", notAfter: "2027-08-01T00:00:00Z",
      }],
      scopes: [{ type: "bbox", bounds: [-124.2, 46.2, -123.4, 46.8] }],
      capabilities: ["pack", "overlay:points", "overlay:zones"],
      witnessRequired: false,
    }],
    witnesses: [{
      witnessId: "test-witness", displayName: "Test witness",
      keys: [{ keyId: "root-b", keys: rootKeys[1].record.keys,
        notBefore: "2027-02-01T00:00:00Z", notAfter: "2027-08-01T00:00:00Z" }],
    }],
    mirrors: [{ url: "https://app.evacup.app/", operator: "RidgetopWalker LLC" }],
    signatures: signaturePlaceholders([rootKeys[0].material]),
  };
  const directory: TrustDirectory = {
    ...directoryUnsigned,
    signatures: await signPayload(directoryPayload(directoryUnsigned), [rootKeys[0].material]),
  };

  const revocationsUnsigned: RevokedKeys = {
    _type: "evacup-revocations", specVersion: 1, version: 1, publishedAt: NOW,
    revoked: [{
      keyId: "revoked-demo", revokedAt: NOW, reason: "test revocation",
      invalidatesSignedAfter: "2027-02-20T00:00:00Z",
    }],
    signatures: signaturePlaceholders([rootKeys[0].material]),
  };
  const revocations: RevokedKeys = {
    ...revocationsUnsigned,
    signatures: await signPayload(revocationsPayload(revocationsUnsigned), [rootKeys[0].material]),
  };

  const catalogUnsigned: CatalogSnapshot = {
    _type: "evacup-catalog", specVersion: 1, version: 2,
    publishedAt: NOW, expires: "2027-03-08T00:00:00Z",
    directory: { version: 1, sha256: "a".repeat(64), bytes: 10 },
    revocations: { version: 1, sha256: "b".repeat(64), bytes: 10 },
    areas: [],
    mirrors: { sha256: "c".repeat(64), bytes: 10 },
    signatures: signaturePlaceholders([rootKeys[0].material]),
  };
  const catalog: CatalogSnapshot = {
    ...catalogUnsigned,
    signatures: await signPayload(catalogPayload(catalogUnsigned), [rootKeys[0].material]),
  };
  const expiredCatalogUnsigned: CatalogSnapshot = { ...catalog, expires: "2027-01-01T00:00:00Z", signatures: signaturePlaceholders([rootKeys[0].material]) };
  const expiredCatalog: CatalogSnapshot = {
    ...expiredCatalogUnsigned,
    signatures: await signPayload(catalogPayload(expiredCatalogUnsigned), [rootKeys[0].material]),
  };

  const overlayUnsigned: OverlayDocument = {
    _type: "evacup-overlay", specVersion: 1, overlayId: "points-1", packId: "long-beach-wa",
    baseSequenceMin: 7, publisherId: "pacific-county-em", sequence: 1,
    publishedAt: NOW, expires: "2027-06-01T00:00:00Z",
    operations: [{
      op: "upsert-point",
      point: { id: "safe-1", name: "Safe point", coordinates: [-124.05, 46.35], kind: "assembly-area" },
    }],
    signatures: signaturePlaceholders([publisher.material]),
  };
  const overlay: OverlayDocument = {
    ...overlayUnsigned,
    signatures: await signPayload(overlayPayload(overlayUnsigned), [publisher.material]),
  };

  const tamperedRoot = { ...root, steward: { ...root.steward, name: "Someone Else" } };
  const skippedKeys = await Promise.all(["root-d", "root-e", "root-f"].map((id) => generateTestHybridKey(id, true)));
  const skippedUnsigned: RootMetadata = {
    ...root,
    version: 3,
    roles: {
      root: { keyIds: ["root-d", "root-e", "root-f"], threshold: 2 },
      directory: { keyIds: ["root-d"], threshold: 1 },
      snapshot: { keyIds: ["root-d"], threshold: 1 },
      timestamp: { keyIds: ["root-d"], threshold: 1 },
    },
    keys: Object.fromEntries(skippedKeys.map((key) => [key.material.keyId, key.record])),
    signatures: signaturePlaceholders([...rootKeys, ...skippedKeys].map((key) => key.material)),
  };
  const skippedRoot: RootMetadata = {
    ...skippedUnsigned,
    signatures: await signPayload(
      rootPayload(skippedUnsigned), [...rootKeys, ...skippedKeys].map((key) => key.material),
    ),
  };

  const outOfScopeUnsigned: OverlayDocument = {
    ...overlayUnsigned,
    operations: [{
      op: "upsert-point",
      point: { id: "far", name: "Far point", coordinates: [-123.0, 45.0], kind: "assembly-area" },
    }],
  };
  const outOfScopeOverlay: OverlayDocument = {
    ...outOfScopeUnsigned,
    signatures: await signPayload(overlayPayload(outOfScopeUnsigned), [publisher.material]),
  };
  const revokedUnsigned: RevokedKeys = {
    ...revocationsUnsigned,
    revoked: [{ keyId: "pcem-2027-a", revokedAt: NOW, reason: "compromise" }],
  };
  const revokedKeys: RevokedKeys = {
    ...revokedUnsigned,
    signatures: await signPayload(revocationsPayload(revokedUnsigned), [rootKeys[0].material]),
  };
  const hazardZones = {
    zones: [{
      id: "hazard-1",
      hazard: "tsunami",
      sourceId: "src",
      geometry: {
        type: "Polygon",
        coordinates: [[
          [-124.06, 46.34], [-124.04, 46.34], [-124.04, 46.36], [-124.06, 46.36], [-124.06, 46.34],
        ]],
      },
    }],
  };
  const hazardOverlayUnsigned: OverlayDocument = {
    ...overlayUnsigned,
    overlayId: "hazard-1",
    operations: [{
      op: "upsert-point",
      point: { id: "deep-1", name: "Deep point", coordinates: [-124.05, 46.35], kind: "assembly-area" },
    }],
  };
  const hazardOverlay: OverlayDocument = {
    ...hazardOverlayUnsigned,
    signatures: await signPayload(overlayPayload(hazardOverlayUnsigned), [publisher.material]),
  };

  const ed = await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"]);
  const ml = generateMlDsa65KeyPair();
  const spki = encodeBase64(new Uint8Array(await crypto.subtle.exportKey("spki", ed.publicKey)));
  const unsignedManifest: PackManifest = {
    _type: "evacup-pack-manifest", specVersion: 1,
    schemaVersion: 3, packId: "vector-pack", region: "Vector Region", builtAt: "2027-03-01T00:00:00Z",
    publisherId: "ridgetopwalker", sequence: 4, publishedAt: NOW, expires: "2027-09-01T00:00:00Z",
    buildProvenance: { builderVersion: "pack-builder@vectors", reproducible: true },
    sources: [{ id: "src", dataset: "Synthetic", version: "1", license: "Apache-2.0", attribution: "Test" }],
    packVersion: "1", distribution: "public", bounds: [-124.2, 46.2, -123.4, 46.8],
    safetyInventory: "safety-inventory.json",
    files: [{
      path: "safety-inventory.json", class: "S", bytes: 2,
      sha256: "44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a",
    }],
    signatures: [
      { alg: "Ed25519", keyId: "vector-hybrid", value: "" },
      { alg: "ML-DSA-65", keyId: "vector-hybrid", value: "" },
    ],
    signature: { algorithm: "Ed25519", keyId: "vector-hybrid", value: "" },
  };
  const payload = packSignaturePayload(unsignedManifest);
  const edValue = encodeBase64(new Uint8Array(await crypto.subtle.sign("Ed25519", ed.privateKey, Uint8Array.from(payload))));
  const mlValue = encodeBase64(signMlDsa65(ml.secretKey, payload));
  const manifest: PackManifest = {
    ...unsignedManifest,
    signatures: [
      { alg: "Ed25519", keyId: "vector-hybrid", value: edValue },
      { alg: "ML-DSA-65", keyId: "vector-hybrid", value: mlValue },
    ],
    signature: { algorithm: "Ed25519", keyId: "vector-hybrid", value: edValue },
  };
  const invalidMl = Buffer.from(mlValue, "base64");
  invalidMl[0] = invalidMl[0] ^ 0xff;
  const invalidMlValue = invalidMl.toString("base64");

  const trust = {
    version: 1,
    area: "trust",
    now: NOW,
    root,
    directory,
    revocations,
    catalog,
    overlay,
    trustedManifestKey: {
      keyId: "vector-hybrid",
      keys: [
        { alg: "Ed25519", publicKey: spki },
        { alg: "ML-DSA-65", publicKey: encodeBase64(ml.publicKey) },
      ],
    },
    cases: [
      { id: "root-valid", input: { kind: "root", document: root }, expected: { ok: true } },
      { id: "root-tampered-steward", input: { kind: "root", document: tamperedRoot }, expected: { ok: false, reason: "threshold" } },
      { id: "root-skipped-version", input: { kind: "root-rotation", current: root, next: skippedRoot }, expected: { ok: false, reason: "root-skip" } },
      { id: "directory-valid", input: { kind: "directory", document: directory, root }, expected: { ok: true } },
      { id: "revocations-valid", input: { kind: "revocations", document: revocations, root }, expected: { ok: true } },
      { id: "catalog-valid", input: { kind: "catalog", document: catalog, root }, expected: { ok: true } },
      { id: "catalog-expired", input: { kind: "catalog", document: expiredCatalog, root }, expected: { ok: false, reason: "catalog-expired" } },
      { id: "overlay-valid", input: { kind: "overlay", document: overlay, directory, revocations, root, packId: "long-beach-wa", baseSequence: 7, basePoints: [] }, expected: { ok: true } },
      { id: "overlay-below-baseSequenceMin", input: { kind: "overlay", document: overlay, directory, revocations, root, packId: "long-beach-wa", baseSequence: 6, basePoints: [] }, expected: { ok: false, reason: "overlay-base" } },
      { id: "overlay-out-of-scope", input: {
        kind: "overlay", document: outOfScopeOverlay, directory, revocations, root, packId: "long-beach-wa", baseSequence: 7, basePoints: [],
      }, expected: { ok: false, reason: "out-of-scope" } },
      { id: "revoked-key", input: {
        kind: "overlay", document: overlay, directory, revocations: revokedKeys, root, packId: "long-beach-wa", baseSequence: 7, basePoints: [],
      }, expected: { ok: false, reason: "overlay-revoked" } },
      { id: "overlay-merge-deep-hazard", input: {
        kind: "overlay-merge", document: hazardOverlay, directory, revocations, root, packId: "long-beach-wa",
        baseSequence: 7, zones: hazardZones, basePoints: [],
      }, expected: { ok: false, reason: "overlay-hazard" } },
    ],
  };

  const packV3 = {
    version: 1,
    area: "pack-manifest-v3",
    trustedKey: trust.trustedManifestKey,
    cases: [
      { id: "v3-hybrid-valid", input: { manifest }, expected: { ok: true } },
      { id: "v3-tampered-region", input: { manifest: { ...manifest, region: "Changed" } }, expected: { ok: false, reason: "invalid" } },
      { id: "v3-wrong-key", input: { manifest, keyId: "other" }, expected: { ok: false, reason: "invalid" } },
      { id: "v3-downgraded-hybrid", input: {
        manifest: { ...manifest, signatures: manifest.signatures!.filter((entry) => entry.alg === "Ed25519") },
      }, expected: { ok: false, reason: "invalid" } },
      { id: "v3-rolled-back-sequence", input: { manifest, minimumSequence: 5 }, expected: { ok: false, reason: "rollback" } },
      { id: "v3-invalid-ml-dsa-value", input: {
        manifest: {
          ...manifest,
          signatures: [
            { alg: "Ed25519", keyId: "vector-hybrid", value: edValue },
            { alg: "ML-DSA-65", keyId: "vector-hybrid", value: invalidMlValue },
          ],
        },
      }, expected: { ok: false, reason: "invalid" } },
    ],
  };

  writeFileSync(new URL("../../../fixtures/vectors/trust.v1.json", import.meta.url), JSON.stringify(trust, null, 2) + "\n");
  writeFileSync(new URL("../../../fixtures/vectors/pack-manifest-v3.v1.json", import.meta.url), JSON.stringify(packV3, null, 2) + "\n");
  writeFileSync(new URL("../../../fixtures/trust/test-root-1.json", import.meta.url), JSON.stringify(root, null, 2) + "\n");
}

await main();
