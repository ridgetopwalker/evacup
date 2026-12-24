import { describe, expect, it } from "vitest";
import {
  catalogPayload, directoryPayload,   generateTestHybridKey, mergeOverlay, revocationsPayload, rootPayload, signaturePlaceholders,
  signPayload, verifyCatalog, verifyDirectory, verifyOverlay, verifyRevocations, verifyRoot, verifyRootRotation,
} from "../src/index.js";
import type { CatalogSnapshot, OverlayDocument, RevokedKeys, RootMetadata, TrustDirectory } from "../src/index.js";

const NOW = "2027-03-01T00:00:00Z";

async function signedRoot(version: number, keys: Awaited<ReturnType<typeof generateTestHybridKey>>[]): Promise<RootMetadata> {
  const unsigned: RootMetadata = {
    _type: "evacup-root",
    specVersion: 1,
    version,
    publishedAt: "2027-01-15T00:00:00Z",
    expires: "2028-01-15T00:00:00Z",
    steward: { name: "RidgetopWalker LLC", contact: "dev@ridgetopwalker.com" },
    roles: {
      root: { keyIds: keys.map((key) => key.material.keyId), threshold: 2 },
      directory: { keyIds: [keys[0].material.keyId], threshold: 1 },
      snapshot: { keyIds: [keys[0].material.keyId], threshold: 1 },
      timestamp: { keyIds: [keys[0].material.keyId], threshold: 1 },
    },
    keys: Object.fromEntries(keys.map((key) => [key.material.keyId, key.record])),
    policy: { minClientSignaturePolicy: "ed25519", hybridRequiredAfter: null },
    signatures: signaturePlaceholders(keys.map((key) => key.material)),
  };
  const signatures = await signPayload(rootPayload(unsigned), keys.map((key) => key.material));
  return { ...unsigned, signatures };
}

describe("trust directory and root chain", () => {
  it("verifies a 2-of-3 hybrid root and rejects a skipped rotation", async () => {
    const keys = await Promise.all(["root-a", "root-b", "root-c"].map((id) => generateTestHybridKey(id, true)));
    const root1 = await signedRoot(1, keys);
    await expect(verifyRoot(root1, { now: NOW })).resolves.toMatchObject({ version: 1 });
    const nextKeys = await Promise.all(["root-d", "root-e", "root-f"].map((id) => generateTestHybridKey(id, true)));
    const root3 = await signedRoot(3, nextKeys);
    await expect(verifyRootRotation(root1, root3, { now: NOW })).rejects.toMatchObject({ code: "root-skip" });
  });

  it("verifies directory, revocations, catalog, overlay scope, and the 10 m merge rule", async () => {
    const keys = await Promise.all(["root-a", "root-b", "root-c"].map((id) => generateTestHybridKey(id, true)));
    const root = await signedRoot(1, keys);
    const publisherKey = await generateTestHybridKey("pcem-2027-a", true);
    const directoryUnsigned: TrustDirectory = {
      _type: "evacup-trust-directory",
      specVersion: 1,
      version: 1,
      publishedAt: "2027-02-01T00:00:00Z",
      expires: "2027-05-01T00:00:00Z",
      publishers: [{
        publisherId: "pacific-county-em",
        displayName: "Pacific County Emergency Management",
        kind: "government",
        domains: ["example.invalid"],
        status: "active",
        keys: [{
          keyId: publisherKey.material.keyId,
          keys: publisherKey.record.keys,
          notBefore: "2027-02-01T00:00:00Z",
          notAfter: "2027-08-01T00:00:00Z",
        }],
        scopes: [{ type: "bbox", bounds: [-124.2, 46.2, -123.4, 46.8] }],
        capabilities: ["pack", "overlay:points", "overlay:zones"],
        witnessRequired: false,
      }],
      witnesses: [],
      mirrors: [{ url: "https://app.evacup.app/", operator: "RidgetopWalker LLC" }],
      signatures: signaturePlaceholders([keys[0].material]),
    };
    const directory: TrustDirectory = {
      ...directoryUnsigned,
      signatures: await signPayload(directoryPayload(directoryUnsigned), [keys[0].material]),
    };
    await expect(verifyDirectory(directory, root, { now: NOW })).resolves.toMatchObject({ version: 1 });

    const revocationsUnsigned: RevokedKeys = {
      _type: "evacup-revocations", specVersion: 1, version: 1, publishedAt: NOW, revoked: [],
      signatures: signaturePlaceholders([keys[0].material]),
    };
    const revocations: RevokedKeys = {
      ...revocationsUnsigned,
      signatures: await signPayload(revocationsPayload(revocationsUnsigned), [keys[0].material]),
    };
    await expect(verifyRevocations(revocations, root, { now: NOW })).resolves.toMatchObject({ version: 1 });

    const catalogUnsigned: CatalogSnapshot = {
      _type: "evacup-catalog", specVersion: 1, version: 2,
      publishedAt: NOW, expires: "2027-03-08T00:00:00Z",
      directory: { version: 1, sha256: "a".repeat(64), bytes: 1 },
      revocations: { version: 1, sha256: "b".repeat(64), bytes: 1 },
      areas: [],
      mirrors: { sha256: "c".repeat(64), bytes: 1 },
      signatures: signaturePlaceholders([keys[0].material]),
    };
    const catalog: CatalogSnapshot = {
      ...catalogUnsigned,
      signatures: await signPayload(catalogPayload(catalogUnsigned), [keys[0].material]),
    };
    await expect(verifyCatalog(catalog, root, { now: NOW })).resolves.toMatchObject({ version: 2 });
    await expect(verifyCatalog({ ...catalog, expires: "2027-01-01T00:00:00Z" }, root, { now: NOW }))
      .rejects.toMatchObject({ code: "catalog-expired" });

    const overlayUnsigned: OverlayDocument = {
      _type: "evacup-overlay", specVersion: 1, overlayId: "points-1", packId: "long-beach-wa",
      baseSequenceMin: 1, publisherId: "pacific-county-em", sequence: 1,
      publishedAt: NOW, expires: "2027-06-01T00:00:00Z",
      operations: [{
        op: "upsert-point",
        point: { id: "deep", coordinates: [-124.03, 46.45], kind: "assembly-area" },
      }],
      signatures: [
        { alg: "Ed25519", keyId: publisherKey.material.keyId, value: "" },
        { alg: "ML-DSA-65", keyId: publisherKey.material.keyId, value: "" },
      ],
    };
    const overlay: OverlayDocument = {
      ...overlayUnsigned,
      signatures: await signPayload(
        (await import("../src/canonical.js")).overlayPayload(overlayUnsigned), [publisherKey.material],
      ),
    };
    const verified = await verifyOverlay(overlay, {
      directory, revocations, packId: "long-beach-wa", baseSequence: 1, options: { now: NOW },
    });
    const hazard = {
      zones: [{
        id: "hz", hazard: "tsunami" as const, sourceId: "src",
        geometry: {
          type: "Polygon" as const,
          coordinates: [[[-124.05, 46.44], [-124.01, 46.44], [-124.01, 46.46], [-124.05, 46.46], [-124.05, 46.44]]],
        },
      }],
    };
    expect(() => mergeOverlay({ points: [], zones: hazard }, verified)).toThrow(/10 m/);

    const outOfScope = {
      ...overlayUnsigned,
      operations: [{
        op: "upsert-point" as const,
        point: { id: "or", coordinates: [-123.0, 45.0] as [number, number], kind: "assembly-area" },
      }],
    };
    const signedOut = {
      ...outOfScope,
      signatures: await signPayload(
        (await import("../src/canonical.js")).overlayPayload(outOfScope), [publisherKey.material],
      ),
    };
    await expect(verifyOverlay(signedOut, {
      directory, revocations, packId: "long-beach-wa", baseSequence: 1, options: { now: NOW },
    })).rejects.toMatchObject({ code: "out-of-scope" });
  });
});
