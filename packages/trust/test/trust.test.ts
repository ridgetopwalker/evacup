import type { ZoneSet } from "@evacup/core";
import { describe, expect, it } from "vitest";
import {
  assertGeometryInScope, authorizationZones, catalogPayload, directoryPayload, generateTestHybridKey, mergeOverlay,
  revocationsPayload, rootPayload, signaturePlaceholders, signPayload, verifyCatalog, verifyDirectory, verifyOverlay,
  verifyRevocations, verifyRoot, verifyRootRotation, walkRootChain,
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
      directory, revocations, packId: "long-beach-wa", baseSequence: 1, root, basePoints: [],
      zones: { zones: [] }, options: { now: NOW },
    });
    const hazard: ZoneSet = {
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
      directory, revocations, packId: "long-beach-wa", baseSequence: 1, root, basePoints: [],
      options: { now: NOW },
    })).rejects.toMatchObject({ code: "out-of-scope" });
    await expect(verifyOverlay(overlay, {
      directory, revocations, packId: "long-beach-wa", baseSequence: 1, root, options: { now: NOW },
    })).rejects.toMatchObject({ code: "overlay-base-points" });
  });

  it("accepts an expired intermediate only when followed by a valid current root", async () => {
    const keys = await Promise.all(["root-a", "root-b", "root-c"].map((id) => generateTestHybridKey(id, true)));
    const root1 = await signedRoot(1, keys);
    const expiredUnsigned: RootMetadata = { ...root1, expires: "2027-02-01T00:00:00Z", signatures: signaturePlaceholders(keys.map((key) => key.material)) };
    const expiredRoot1: RootMetadata = {
      ...expiredUnsigned,
      signatures: await signPayload(rootPayload(expiredUnsigned), keys.map((key) => key.material)),
    };
    const nextKeys = await Promise.all(["root-d", "root-e", "root-f"].map((id) => generateTestHybridKey(id, true)));
    const root2Unsigned: RootMetadata = {
      ...root1,
      version: 2,
      expires: "2028-01-15T00:00:00Z",
      roles: {
        root: { keyIds: nextKeys.map((key) => key.material.keyId), threshold: 2 },
        directory: { keyIds: [nextKeys[0].material.keyId], threshold: 1 },
        snapshot: { keyIds: [nextKeys[0].material.keyId], threshold: 1 },
        timestamp: { keyIds: [nextKeys[0].material.keyId], threshold: 1 },
      },
      keys: Object.fromEntries(nextKeys.map((key) => [key.material.keyId, key.record])),
      signatures: signaturePlaceholders([...keys, ...nextKeys].map((key) => key.material)),
    };
    const root2: RootMetadata = {
      ...root2Unsigned,
      signatures: await signPayload(rootPayload(root2Unsigned), [...keys, ...nextKeys].map((key) => key.material)),
    };
    await expect(walkRootChain(expiredRoot1, [root2], { now: NOW })).resolves.toMatchObject({ version: 2 });
    const middle = { ...root2Unsigned, expires: expiredRoot1.expires };
    const expiredRoot2 = {
      ...middle, signatures: await signPayload(rootPayload(middle), [...keys, ...nextKeys].map((key) => key.material)),
    };
    const root3 = await signedRoot(3, nextKeys);
    await expect(walkRootChain(root1, [expiredRoot2], { now: NOW })).rejects.toMatchObject({ code: "root-expired" });
    await expect(walkRootChain(root1, [expiredRoot2, root3], { now: NOW })).resolves.toMatchObject({ version: 3 });
  });

  it("rejects moving an out-of-scope point", async () => {
    const keys = await Promise.all(["root-a", "root-b"].map((id) => generateTestHybridKey(id, false)));
    const root1 = await signedRoot(1, keys);
    const publisherKey = await generateTestHybridKey("pcem-2027-a", true);
    const directoryUnsigned: TrustDirectory = {
      _type: "evacup-trust-directory", specVersion: 1, version: 1,
      publishedAt: "2027-02-01T00:00:00Z", expires: "2027-05-01T00:00:00Z",
      publishers: [{
        publisherId: "pacific-county-em", displayName: "Pacific County Emergency Management",
        kind: "government", domains: ["example.invalid"], status: "active",
        keys: [{
          keyId: publisherKey.material.keyId, keys: publisherKey.record.keys,
          notBefore: "2027-02-01T00:00:00Z", notAfter: "2027-08-01T00:00:00Z",
        }],
        scopes: [{ type: "bbox", bounds: [-124.2, 46.2, -123.4, 46.8] }],
        capabilities: ["pack", "overlay:points", "overlay:zones"],
        witnessRequired: false,
      }],
      witnesses: [], mirrors: [{ url: "https://app.evacup.app/", operator: "RidgetopWalker LLC" }],
      signatures: signaturePlaceholders([keys[0].material]),
    };
    const directory: TrustDirectory = {
      ...directoryUnsigned,
      signatures: await signPayload(directoryPayload(directoryUnsigned), [keys[0].material]),
    };
    const revocationsUnsigned: RevokedKeys = {
      _type: "evacup-revocations", specVersion: 1, version: 1, publishedAt: NOW, revoked: [],
      signatures: signaturePlaceholders([keys[0].material]),
    };
    const revocations: RevokedKeys = {
      ...revocationsUnsigned,
      signatures: await signPayload(revocationsPayload(revocationsUnsigned), [keys[0].material]),
    };
    const overlayUnsigned: OverlayDocument = {
      _type: "evacup-overlay", specVersion: 1, overlayId: "move-1", packId: "long-beach-wa",
      baseSequenceMin: 1, publisherId: "pacific-county-em", sequence: 1,
      publishedAt: NOW, expires: "2027-06-01T00:00:00Z",
      operations: [{
        op: "upsert-point",
        point: { id: "moved", coordinates: [-124.03, 46.45], kind: "assembly-area" },
      }],
      signatures: signaturePlaceholders([publisherKey.material]),
    };
    const overlay: OverlayDocument = {
      ...overlayUnsigned,
      signatures: await signPayload(
        (await import("../src/canonical.js")).overlayPayload(overlayUnsigned), [publisherKey.material],
      ),
    };
    await expect(verifyOverlay(overlay, {
      directory, revocations, packId: "long-beach-wa", baseSequence: 1, root: root1,
      basePoints: [{ id: "moved", coordinates: [-123.0, 45.0], kind: "assembly-area", sourceId: "src" }],
      options: { now: NOW },
    })).rejects.toMatchObject({ code: "out-of-scope" });
  });

  it("requires matching FIPS identity and includes flood-zone geometry in scope checks", () => {
    const publisher = {
      publisherId: "pacific-county-em",
      displayName: "Pacific County Emergency Management",
      kind: "government",
      domains: ["example.invalid"],
      status: "active" as const,
      keys: [],
      scopes: [
        { type: "bbox" as const, bounds: [-124.2, 46.2, -123.4, 46.8] as const },
        { type: "fips" as const, codes: ["53049"] },
      ],
      capabilities: ["pack" as const],
      witnessRequired: false,
    };
    const zones: ZoneSet = {
      zones: [{
        id: "hz", hazard: "tsunami" as const, sourceId: "src",
        geometry: {
          type: "Polygon" as const,
          coordinates: [[[-124.05, 46.44], [-124.01, 46.44], [-124.01, 46.46], [-124.05, 46.46], [-124.05, 46.44]]],
        },
      }],
    };
    const flood: ZoneSet = {
      zones: [{
        id: "flood", hazard: "flood" as const, sourceId: "src",
        geometry: {
          type: "Polygon" as const,
          coordinates: [[[-123.0, 45.0], [-122.9, 45.0], [-122.9, 45.1], [-123.0, 45.1], [-123.0, 45.0]]],
        },
      }],
    };
    expect(() => assertGeometryInScope(publisher, {
      bounds: [-124.1, 46.3, -123.9, 46.5], zones, fips: ["53049"],
    })).not.toThrow();
    expect(() => assertGeometryInScope(publisher, {
      bounds: [-124.1, 46.3, -123.9, 46.5], zones, fips: ["41007"],
    })).toThrow(/FIPS/);
    expect(() => assertGeometryInScope(publisher, {
      bounds: [-124.1, 46.3, -123.9, 46.5], zones,
    })).toThrow(/FIPS/);
    expect(() => assertGeometryInScope(publisher, {
      bounds: [-124.1, 46.3, -123.9, 46.5], zones: authorizationZones(zones, flood), fips: ["53049"],
    })).toThrow(/outside the publisher scope/);
  });
});
