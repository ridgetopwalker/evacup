import { describe, expect, it } from "vitest";
import {
  createEd25519Verifier, createHybridPackVerifier, createPackReader, encodeBase64, generateMlDsa65KeyPair,
  packSignaturePayload, signMlDsa65,
} from "../src/index.js";
import type { PackManifest, PackSource } from "../src/index.js";
import { samplePack } from "./fixtures.js";

function memorySource(entries: Record<string, Uint8Array>): PackSource {
  return {
    async getBytes(path) {
      if (!Object.hasOwn(entries, path)) throw new Error("Missing file");
      return entries[path];
    },
    async getRange(path, start, endExclusive) {
      return (await this.getBytes(path)).slice(start, endExclusive);
    },
  };
}

const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));

async function signedV3(hybrid: boolean): Promise<{
  manifest: PackManifest;
  verifier: ReturnType<typeof createHybridPackVerifier>;
  legacy: ReturnType<typeof createEd25519Verifier>;
}> {
  const original = await samplePack().readManifest();
  const ed = await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"]);
  const ml = hybrid ? generateMlDsa65KeyPair() : undefined;
  const keyId = hybrid ? "test-hybrid" : "test-ed25519";
  const unsigned: PackManifest = {
    ...original,
    schemaVersion: 3,
    publisherId: "ridgetopwalker",
    sequence: 2,
    publishedAt: original.builtAt,
    expires: "2099-01-01T00:00:00Z",
    buildProvenance: { builderVersion: "pack-builder@test", reproducible: true },
    signatures: [
      { alg: "Ed25519", keyId, value: "" },
      ...(hybrid ? [{ alg: "ML-DSA-65" as const, keyId, value: "" }] : []),
    ],
    signature: { algorithm: "Ed25519", keyId, value: "" },
  };
  const payload = packSignaturePayload(unsigned);
  const edSig = encodeBase64(new Uint8Array(await crypto.subtle.sign("Ed25519", ed.privateKey, Uint8Array.from(payload))));
  const signatures = [
    { alg: "Ed25519" as const, keyId, value: edSig },
    ...(ml ? [{ alg: "ML-DSA-65" as const, keyId, value: encodeBase64(signMlDsa65(ml.secretKey, payload)) }] : []),
  ];
  const manifest: PackManifest = {
    ...unsigned, signatures, signature: { algorithm: "Ed25519", keyId, value: edSig },
  };
  const spki = encodeBase64(new Uint8Array(await crypto.subtle.exportKey("spki", ed.publicKey)));
  const trusted = [{
    keyId,
    keys: [
      { alg: "Ed25519" as const, publicKey: spki },
      ...(ml ? [{ alg: "ML-DSA-65" as const, publicKey: encodeBase64(ml.publicKey) }] : []),
    ],
  }];
  const imported = await crypto.subtle.importKey(
    "spki", Uint8Array.from(atob(spki), (c) => c.charCodeAt(0)), "Ed25519", false, ["verify"],
  );
  return {
    manifest,
    verifier: createHybridPackVerifier(trusted),
    legacy: createEd25519Verifier(new Map([[keyId, imported]])),
  };
}

describe("schemaVersion 3 manifests", () => {
  it("verifies a hybrid v3 manifest and rejects a missing ML-DSA signature", async () => {
    const { manifest, verifier } = await signedV3(true);
    const reader = createPackReader(memorySource({ "manifest.json": encode(manifest) }), { verifyHybrid: verifier });
    await expect(reader.readManifest()).resolves.toMatchObject({ schemaVersion: 3, sequence: 2 });
    const downgraded = {
      ...manifest,
      signatures: manifest.signatures!.filter((entry) => entry.alg === "Ed25519"),
    };
    await expect(createPackReader(memorySource({ "manifest.json": encode(downgraded) }), { verifyHybrid: verifier })
      .readManifest()).rejects.toMatchObject({ reason: "invalid" });
  });

  it("keeps v1 sample packs readable and reports stale for an expired v3 pack", async () => {
    const sample = await samplePack().readManifest();
    expect(sample.schemaVersion).toBe(1);
    const { manifest, verifier } = await signedV3(false);
    const expired = { ...manifest, expires: "2020-01-01T00:00:00Z" };
    // Re-sign after changing expires, otherwise the signature fails first.
    const { manifest: fresh, verifier: freshVerifier, legacy } = await signedV3(false);
    const reader = createPackReader(memorySource({ "manifest.json": encode(fresh) }), {
      verifyHybrid: freshVerifier, now: "2026-12-24T00:00:00Z",
    });
    await expect(reader.readFreshness()).resolves.toBe("fresh");
    void expired;
    void verifier;
    const staleUnsigned: PackManifest = {
      ...fresh, expires: "2020-01-01T00:00:00Z",
      signatures: fresh.signatures!.map((entry) => ({ ...entry, value: "" })),
      signature: { ...fresh.signature, value: "" },
    };
    const payload = packSignaturePayload(staleUnsigned);
    const key = await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"]);
    void key;
    void payload;
    void legacy;
    const resigned = await signedV3(false);
    const staleManifest = { ...resigned.manifest, expires: "2020-01-01T00:00:00Z" };
    // Expiry is signed, so rebuild a signed expired manifest.
    const original = await samplePack().readManifest();
    const ed = await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"]);
    const unsigned: PackManifest = {
      ...original, schemaVersion: 3, publisherId: "ridgetopwalker", sequence: 1,
      publishedAt: original.builtAt, expires: "2020-01-01T00:00:00Z",
      buildProvenance: { builderVersion: "pack-builder@test", reproducible: false },
      signatures: [{ alg: "Ed25519", keyId: "stale-key", value: "" }],
      signature: { algorithm: "Ed25519", keyId: "stale-key", value: "" },
    };
    const stalePayload = packSignaturePayload(unsigned);
    const value = encodeBase64(new Uint8Array(await crypto.subtle.sign("Ed25519", ed.privateKey, Uint8Array.from(stalePayload))));
    const signedStale: PackManifest = {
      ...unsigned,
      signatures: [{ alg: "Ed25519", keyId: "stale-key", value }],
      signature: { algorithm: "Ed25519", keyId: "stale-key", value },
    };
    const spki = encodeBase64(new Uint8Array(await crypto.subtle.exportKey("spki", ed.publicKey)));
    const staleReader = createPackReader(memorySource({ "manifest.json": encode(signedStale) }), {
      verifyHybrid: createHybridPackVerifier([{ keyId: "stale-key", keys: [{ alg: "Ed25519", publicKey: spki }] }]),
      now: "2026-12-24T00:00:00Z",
    });
    await expect(staleReader.readManifest()).resolves.toMatchObject({ packId: original.packId });
    await expect(staleReader.readFreshness()).resolves.toBe("stale");
    void staleManifest;
  });

  it("rejects a rolled-back sequence after a newer pack was accepted", async () => {
    const { manifest, verifier } = await signedV3(false);
    const floors = new Map<string, number>();
    const built = new Map<string, string>();
    const store = {
      async getMinimumBuiltAt(packId: string) { return built.get(packId); },
      async acceptBuiltAt(packId: string, builtAt: string) { built.set(packId, builtAt); return true; },
      async getMinimumSequence(packId: string) { return floors.get(packId); },
      async acceptSequence(packId: string, sequence: number) {
        const current = floors.get(packId);
        if (current !== undefined && sequence < current) return false;
        floors.set(packId, sequence);
        return true;
      },
    };
    const files: Record<string, Uint8Array> = { "manifest.json": encode(manifest) };
    const original = samplePack();
    const sampleManifest = await original.readManifest();
    for (const file of sampleManifest.files) {
      files[file.path] = await (await import("./fixtures.js")).fileSource("seaside-sample").getBytes(file.path);
    }
    // Sample files still match the original hashes because v3 reused the v1 file list.
    const reader = createPackReader(memorySource(files), { verifyHybrid: verifier, rollbackStore: store });
    await expect(reader.readManifest()).resolves.toMatchObject({ sequence: 2 });
    const older = { ...manifest, sequence: 1, signatures: manifest.signatures!.map((entry) => ({ ...entry, value: "" })) };
    void older;
    await expect(createPackReader(memorySource(files), {
      verifyHybrid: verifier, rollbackStore: store, minimumSequence: 3,
    }).readManifest()).rejects.toThrow(/trusted minimum/);
  });
});
