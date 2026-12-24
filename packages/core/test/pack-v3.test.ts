import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  createEd25519Verifier, createHybridPackVerifier, createPackReader, encodeBase64, generateMlDsa65KeyPair,
  loadTrustedPackKeys, packSignaturePayload, parsePackManifest, signMlDsa65,
} from "../src/index.js";
import type { PackManifest, PackSource } from "../src/index.js";
import { fileSource, samplePack } from "./fixtures.js";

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

async function packFiles(manifest: PackManifest): Promise<Record<string, Uint8Array>> {
  const files: Record<string, Uint8Array> = { "manifest.json": encode(manifest) };
  files["safety-inventory.json"] = encode({});
  const sampleManifest = await samplePack().readManifest();
  for (const file of sampleManifest.files) {
    files[file.path] = await fileSource("seaside-sample").getBytes(file.path);
  }
  return files;
}

async function signedV3(options: { hybrid: boolean; sequence: number; expires: string; keyId: string }): Promise<{
  manifest: PackManifest;
  verifier: ReturnType<typeof createHybridPackVerifier>;
  legacy: ReturnType<typeof createEd25519Verifier>;
}> {
  const original = await samplePack().readManifest();
  const ed = await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"]);
  const ml = options.hybrid ? generateMlDsa65KeyPair() : undefined;
  const unsigned: PackManifest = {
    ...original,
    _type: "evacup-pack-manifest", specVersion: 1, schemaVersion: 3,
    packVersion: "1", bounds: [-125, 44, -123, 47], distribution: "public",
    safetyInventory: "safety-inventory.json",
    files: [...original.files, {
      path: "safety-inventory.json", class: "S", bytes: 2,
      sha256: "44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a",
    }],
    publisherId: "ridgetopwalker",
    sequence: options.sequence,
    publishedAt: original.builtAt,
    expires: options.expires,
    buildProvenance: { builderVersion: "pack-builder@test", reproducible: true },
    signatures: [
      { alg: "Ed25519", keyId: options.keyId, value: "" },
      ...(options.hybrid ? [{ alg: "ML-DSA-65" as const, keyId: options.keyId, value: "" }] : []),
    ],
    signature: { algorithm: "Ed25519", keyId: options.keyId, value: "" },
  };
  const payload = packSignaturePayload(unsigned);
  const edSig = encodeBase64(new Uint8Array(await crypto.subtle.sign("Ed25519", ed.privateKey, Uint8Array.from(payload))));
  const signatures = [
    { alg: "Ed25519" as const, keyId: options.keyId, value: edSig },
    ...(ml ? [{ alg: "ML-DSA-65" as const, keyId: options.keyId, value: encodeBase64(signMlDsa65(ml.secretKey, payload)) }] : []),
  ];
  const manifest: PackManifest = {
    ...unsigned, signatures, signature: { algorithm: "Ed25519", keyId: options.keyId, value: edSig },
  };
  const spki = encodeBase64(new Uint8Array(await crypto.subtle.exportKey("spki", ed.publicKey)));
  const trusted = [{
    keyId: options.keyId,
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
    legacy: createEd25519Verifier(new Map([[options.keyId, imported]])),
  };
}

describe("schemaVersion 3 manifests", () => {
  it("verifies a hybrid v3 manifest and rejects a missing ML-DSA signature", async () => {
    const { manifest, verifier } = await signedV3({
      hybrid: true, sequence: 2, expires: "2099-01-01T00:00:00Z", keyId: "test-hybrid",
    });
    const reader = createPackReader(memorySource({ "manifest.json": encode(manifest) }), { verifyHybrid: verifier });
    await expect(reader.readManifest()).resolves.toMatchObject({ schemaVersion: 3, sequence: 2 });
    const downgraded = {
      ...manifest,
      signatures: manifest.signatures!.filter((entry) => entry.alg === "Ed25519"),
    };
    await expect(createPackReader(memorySource({ "manifest.json": encode(downgraded) }), { verifyHybrid: verifier })
      .readManifest()).rejects.toMatchObject({ reason: "invalid" });
  });

  it("rejects a v3 pack presented to an Ed25519-only verifier", async () => {
    const { manifest, legacy } = await signedV3({
      hybrid: false, sequence: 1, expires: "2099-01-01T00:00:00Z", keyId: "test-ed25519",
    });
    await expect(createPackReader(memorySource({ "manifest.json": encode(manifest) }), { verifySignature: legacy })
      .readManifest()).rejects.toMatchObject({ reason: "invalid" });
  });

  it("keeps v1 sample packs readable and reports stale for an expired v3 pack", async () => {
    const sample = await samplePack().readManifest();
    expect(sample.schemaVersion).toBe(1);
    const { manifest, verifier } = await signedV3({
      hybrid: false, sequence: 1, expires: "2020-01-01T00:00:00Z", keyId: "stale-key",
    });
    const reader = createPackReader(memorySource({ "manifest.json": encode(manifest) }), {
      verifyHybrid: verifier, now: "2026-12-24T00:00:00Z",
    });
    await expect(reader.readManifest()).resolves.toMatchObject({ packId: sample.packId });
    await expect(reader.readFreshness()).resolves.toBe("stale");
  });

  it("rejects a rolled-back sequence after a newer pack was accepted", async () => {
    const newer = await signedV3({
      hybrid: false, sequence: 2, expires: "2099-01-01T00:00:00Z", keyId: "rollback-key",
    });
    const floors = new Map<string, number>();
    const built = new Map<string, string>();
    const store = {
      async getMinimumBuiltAt(packId: string) { return built.get(packId); },
      async acceptBuiltAt(packId: string, builtAt: string) { built.set(packId, builtAt); return true; },
      async getMinimumSequence(packId: string) { return floors.get(packId); },
      async acceptFloors(packId: string, builtAt: string, sequence: number | undefined) {
        const current = floors.get(packId);
        if (current !== undefined && (sequence === undefined || sequence < current)) return false;
        if (built.has(packId) && Date.parse(builtAt) < Date.parse(built.get(packId)!)) return false;
        built.set(packId, builtAt);
        if (sequence !== undefined) floors.set(packId, sequence);
        return true;
      },
    };
    const reader = createPackReader(memorySource(await packFiles(newer.manifest)), {
      verifyHybrid: newer.verifier, rollbackStore: store,
    });
    await expect(reader.readManifest()).resolves.toMatchObject({ sequence: 2 });
    expect(floors.get(newer.manifest.packId)).toBe(2);
    expect(built.get(newer.manifest.packId)).toBe(newer.manifest.builtAt);
    await expect(createPackReader(fileSource("seaside-sample"), { rollbackStore: store }).readManifest())
      .rejects.toThrow(/trusted minimum/);

    const older = await signedV3({
      hybrid: false, sequence: 1, expires: "2099-01-01T00:00:00Z", keyId: "rollback-older",
    });
    // The older pack is independently signed. Rejection must come from the persisted floor.
    await expect(createPackReader(memorySource(await packFiles(older.manifest)), {
      verifyHybrid: older.verifier, rollbackStore: store,
    }).readManifest()).rejects.toThrow(/trusted minimum/);
  });

  it("strips unsigned legacy sequences and blocks Long Beach v2 only after a v3 floor", async () => {
    const bytes = readFileSync(new URL("../../../apps/web/public/packs/long-beach-wa/manifest.json", import.meta.url));
    const manifest = { ...JSON.parse(bytes.toString()), sequence: 999 };
    const source = memorySource({ "manifest.json": encode(manifest) });
    const verifySignature = createEd25519Verifier(await loadTrustedPackKeys());
    const reader = createPackReader(source, { verifySignature });
    expect(await reader.readManifest()).not.toHaveProperty("sequence");
    expect(parsePackManifest({ ...await samplePack().readManifest(), sequence: 12 })).not.toHaveProperty("sequence");
    for (const options of [{ minimumSequence: 9 }, { rollbackStore: {
      async getMinimumBuiltAt() { return undefined; }, async acceptBuiltAt() { return true; },
      async getMinimumSequence() { return 9; }, async acceptFloors() { return false; },
    } }]) {
      const restricted = createPackReader(source, { ...options, verifySignature });
      await expect(restricted.readManifest()).rejects.toThrow(/trusted minimum/);
      await expect(restricted.verifySignature(manifest)).resolves.toBe(false);
    }
  });

  it("requires atomic v3 storage and never separately advances builtAt on decline or failure", async () => {
    const { manifest, verifier } = await signedV3({
      hybrid: true, sequence: 3, expires: "2099-01-01T00:00:00Z", keyId: "atomic",
    });
    const source = memorySource(await packFiles(manifest));
    let builtAt = "2025-01-01T00:00:00Z";
    const legacy = {
      async getMinimumBuiltAt() { return builtAt; },
      async acceptBuiltAt(_id: string, time: string) { builtAt = time; return true; },
    };
    const read = (rollbackStore: import("../src/index.js").PackRollbackStore) =>
      createPackReader(source, { verifyHybrid: verifier, rollbackStore }).readManifest();
    await expect(read(legacy)).rejects.toThrow(/atomic/);
    const partial = { ...legacy, async getMinimumSequence() { return 1; } };
    await expect(read(partial)).rejects.toThrow(/atomic/);
    await expect(read({ ...partial, async acceptFloors() { return false; } })).rejects.toThrow(/trusted minimum/);
    await expect(read({ ...partial, async acceptFloors() { throw new Error("disk full"); } })).rejects.toThrow(/disk full/);
    expect(builtAt).toBe("2025-01-01T00:00:00Z");
  });

  it("requires signed v3 domain and release fields and unique file destinations", async () => {
    const { manifest } = await signedV3({
      hybrid: true, sequence: 3, expires: "2099-01-01T00:00:00Z", keyId: "domain",
    });
    expect(new TextDecoder().decode(packSignaturePayload(manifest)))
      .toMatch(/^\{"_type":"evacup-pack-manifest","specVersion":1,"schemaVersion":3,/);
    for (const field of ["_type", "specVersion", "safetyInventory", "packVersion", "bounds", "distribution"]) {
      expect(parsePackManifest({ ...manifest, [field]: undefined }), field).toBeNull();
    }
    for (const changes of [{ _type: "evacup-root" }, { specVersion: 2 }, { sources: [] }, { files: [] }]) {
      expect(parsePackManifest({ ...manifest, ...changes })).toBeNull();
    }
    for (const path of ["Manifest.json", "ZONES.json", "graph.json/x", "MANIFEST.JSON/x"]) {
      const extra = { ...manifest.files[0], path };
      for (const files of [[...manifest.files, extra], [extra, ...manifest.files]]) {
        expect(parsePackManifest({ ...manifest, files }), path).toBeNull();
      }
    }
  });
});
