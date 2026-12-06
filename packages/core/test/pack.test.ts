import { describe, expect, it, vi } from "vitest";
import type { PackManifest, PackSource } from "../src/index.js";
import { createEd25519Verifier, createPackReader, PackSignatureError, packSignaturePayload } from "../src/index.js";
import { fileSource, fixtureText, samplePack } from "./fixtures.js";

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

describe("pack reader", () => {
  it("verifies and loads the original schema-v1 Seaside sample", async () => {
    const pack = samplePack();
    const manifest = await pack.readManifest();
    expect(manifest.schemaVersion).toBe(1);
    expect(manifest.region).toMatch(/SYNTHETIC/);
    expect(manifest.signature.value).toBe("");
    await expect(pack.verifyFiles(manifest)).resolves.toEqual({ ok: true });
    await expect(pack.verifySignature(manifest)).resolves.toBe(false);
    await expect(pack.loadZones()).resolves.toMatchObject({ zones: [{ hazard: "tsunami" }, { hazard: "tsunami" }] });
    expect((await pack.loadGraph()).nodes).toHaveLength(38);
    expect((await pack.loadSafePoints()).map(({ kind }) => kind)).toContain("ves");
  });

  it("rejects an unsigned manifest by default when a verifier is configured", async () => {
    const verifySignature = vi.fn(async () => true);
    const reader = createPackReader(fileSource("seaside-sample"), { verifySignature });
    await expect(reader.readManifest()).rejects.toBeInstanceOf(PackSignatureError);
    await expect(reader.readManifest()).rejects.toMatchObject({ reason: "unsigned" });
    expect(verifySignature).not.toHaveBeenCalled();
  });

  it("allows an unsigned manifest with explicit opt-in and still reports it as unverified", async () => {
    const verifySignature = vi.fn(async () => true);
    const reader = createPackReader(fileSource("seaside-sample"), { verifySignature, allowUnsigned: true });
    const manifest = await reader.readManifest();
    expect(manifest.signature.value).toBe("");
    await expect(reader.verifySignature(manifest)).resolves.toBe(false);
    await expect(reader.loadGraph()).resolves.toMatchObject({ nodes: expect.any(Array) });
    expect(verifySignature).not.toHaveBeenCalled();
  });

  it.each(["loadZones", "loadSafePoints", "loadGraph"] as const)("authenticates before %s reads any data", async (load) => {
    const manifest = await samplePack().readManifest();
    const untrusted = { ...manifest, signature: { ...manifest.signature, value: "invalid" } };
    const source = fileSource("seaside-sample");
    const readData = vi.spyOn(source, "getBytes").mockImplementation(async () => encode(untrusted));
    const verifySignature = vi.fn(async () => false);
    const reader = createPackReader(source, { verifySignature, allowUnsigned: true });
    await expect(reader[load]()).rejects.toMatchObject({ reason: "invalid" });
    await expect(reader.readManifest()).rejects.toBeInstanceOf(PackSignatureError);
    expect(verifySignature).toHaveBeenCalledOnce();
    expect(readData.mock.calls).toEqual([["manifest.json"]]);
  });

  it("shares a successful signature check across concurrent manifest and data reads", async () => {
    const source = fileSource("seaside-sample");
    const manifest = await samplePack().readManifest();
    const signed = { ...manifest, signature: { ...manifest.signature, value: "synthetic-signature" } };
    const readData = source.getBytes;
    source.getBytes = (path) => path === "manifest.json" ? Promise.resolve(encode(signed)) : readData(path);
    const verifySignature = vi.fn(async () => true);
    const reader = createPackReader(source, { verifySignature });
    const [accepted] = await Promise.all([
      reader.readManifest(), reader.loadZones(), reader.loadSafePoints(), reader.loadGraph(),
    ]);
    expect(accepted).toEqual(signed);
    expect(verifySignature).toHaveBeenCalledExactlyOnceWith(packSignaturePayload(signed), signed.signature);
  });

  it("reads end-exclusive byte ranges through an abstract source", async () => {
    const source = fileSource("seaside-sample");
    const bytes = await source.getBytes("graph.json");
    expect(Array.from(await source.getRange("graph.json", 5, 13))).toEqual(Array.from(bytes.subarray(5, 13)));
  });

  it("distinguishes missing, resized, and modified content and rejects a tampered load", async () => {
    const original = fileSource("seaside-sample");
    const manifest = await samplePack().readManifest();
    const bytes = Uint8Array.from(await original.getBytes("graph.json"));
    bytes[1] ^= 1;
    const pack = createPackReader(memorySource({
      "manifest.json": encode(manifest), "graph.json": bytes, "safe-points.json": new Uint8Array(1),
    }));
    await expect(pack.verifyFiles(manifest)).resolves.toEqual({
      ok: false,
      errors: [
        { path: "zones.json", reason: "unreadable" },
        { path: "safe-points.json", reason: "size-mismatch" },
        { path: "graph.json", reason: "hash-mismatch" },
      ],
    });
    await expect(pack.loadGraph()).rejects.toThrow("hash-mismatch");
  });

  it("rejects duplicate, unsafe, or unsupported manifest entries without reading them", async () => {
    const manifest = await samplePack().readManifest();
    const variants = [
      { ...manifest, schemaVersion: 3 },
      { ...manifest, files: [manifest.files[0], manifest.files[0]] },
      ...["../zones.json", "glyphs/ Noto Sans Regular/0-255.pbf", "glyphs/Noto Sans Regular /0-255.pbf",
        "glyphs/Noto%20Sans%20Regular/0-255.pbf"].map((path) => ({
        ...manifest, files: [{ ...manifest.files[0], path }],
      })),
    ];
    for (const variant of variants) {
      const pack = createPackReader(memorySource({ "manifest.json": encode(variant) }));
      await expect(pack.readManifest()).rejects.toThrow("Invalid or unsupported pack manifest");
    }
  });

  it("preserves the original v1 payload bytes with or without v2 fields", async () => {
    const manifest = await samplePack().readManifest();
    const fixture = JSON.parse(fixtureText("packs/seaside-sample/manifest.json"));
    delete fixture.signature.value;
    const legacyPayload = encode(fixture);
    expect(packSignaturePayload(manifest)).toEqual(legacyPayload);
    expect(packSignaturePayload({
      ...manifest,
      safetyInventory: "safety-inventory.json",
      sources: manifest.sources.map((source) => ({ ...source, retrievedAt: manifest.builtAt })),
      files: manifest.files.map((file) => ({ ...file, class: "S" })),
    })).toEqual(legacyPayload);
  });

  it("reads v2 manifests with optional metadata and rejects malformed v2 fields", async () => {
    const manifest = { ...await samplePack().readManifest(), schemaVersion: 2 };
    const createReader = (value: unknown) => createPackReader(memorySource({ "manifest.json": encode(value) }));
    await expect(createReader(manifest).readManifest()).resolves.toEqual(manifest);
    for (const invalid of [
      { ...manifest, safetyInventory: "missing.json" },
      { ...manifest, safetyInventory: manifest.files[0].path },
      { ...manifest, files: [{ ...manifest.files[0], class: "X" }] },
      { ...manifest, sources: [{ ...manifest.sources[0], retrievedAt: "yesterday" }] },
    ]) {
      await expect(createReader(invalid).readManifest()).rejects.toThrow("Invalid or unsupported pack manifest");
    }
  });

  it("binds v2 inventory, source metadata and file classes to the signed payload", async () => {
    const source = fileSource("seaside-sample");
    const original = await samplePack().readManifest();
    const inventoryPath = "safety-inventory.json";
    const inventory = encode({ layers: [] });
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", inventory));
    const sha256 = Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
    const unsigned: PackManifest = {
      ...original, schemaVersion: 2, safetyInventory: inventoryPath,
      sources: original.sources.map((entry) => ({
        ...entry, retrievedAt: original.builtAt, disclaimerSet: "wadnr-wa", zoneSemantics: "modeled-inundation",
        zoneSemanticsKey: "wa.zoneSemantics.modeled-inundation", disclaimerKey: "wa.disclaimer.wadnr",
      })),
      files: [
        ...original.files.map((file) => ({ ...file, class: "S" as const })),
        { path: inventoryPath, bytes: inventory.byteLength, sha256, class: "S" },
      ],
      signature: { algorithm: "Ed25519", keyId: "ephemeral-test-v2", value: "" },
    };
    const key = await crypto.subtle.generateKey("Ed25519", false, ["sign", "verify"]);
    const raw = new Uint8Array(await crypto.subtle.sign("Ed25519", key.privateKey, Uint8Array.from(packSignaturePayload(unsigned))));
    const manifest = { ...unsigned, signature: { ...unsigned.signature, value: btoa(String.fromCharCode(...raw)) } };
    const verifySignature = createEd25519Verifier(new Map([[manifest.signature.keyId, key.publicKey]]));
    let inventoryBytes = inventory;
    const pack = createPackReader({
      ...source,
      getBytes(path) {
        if (path === "manifest.json") return Promise.resolve(encode(manifest));
        if (path === inventoryPath) return Promise.resolve(inventoryBytes);
        return source.getBytes(path);
      },
    }, { verifySignature });
    await expect(pack.readManifest()).resolves.toEqual(manifest);
    await expect(pack.loadGraph()).resolves.toMatchObject({ nodes: expect.any(Array) });
    await expect(pack.verifyFiles(manifest)).resolves.toEqual({ ok: true });
    for (const changed of [
      { ...manifest, schemaVersion: 1 },
      { ...manifest, safetyInventory: "zones.json" },
      { ...manifest, safetyInventory: undefined },
      { ...manifest, files: [{ ...manifest.files[0], class: "H" as const }, ...manifest.files.slice(1)] },
      { ...manifest, sources: [{ ...manifest.sources[0], retrievedAt: "2026-01-01T00:00:00Z" }] },
      { ...manifest, sources: [{ ...manifest.sources[0], disclaimerSet: undefined }] },
      { ...manifest, sources: [{ ...manifest.sources[0], zoneSemantics: undefined }] },
      { ...manifest, sources: [{ ...manifest.sources[0], zoneSemanticsKey: undefined }] },
      { ...manifest, sources: [{ ...manifest.sources[0], disclaimerKey: undefined }] },
    ]) {
      await expect(pack.verifySignature(changed)).resolves.toBe(false);
    }
    inventoryBytes = inventory.slice();
    inventoryBytes[0] ^= 1;
    await expect(pack.verifyFiles(manifest)).resolves.toEqual({
      ok: false, errors: [{ path: inventoryPath, reason: "hash-mismatch" }],
    });
  });

  it("rejects packs older than a trusted rollback floor", async () => {
    const source = fileSource("seaside-sample");
    const reader = createPackReader(source, { minimumBuiltAt: "2026-01-02T01:00:00Z" });
    await expect(reader.readManifest()).rejects.toThrow("trusted minimum");
    const verifySignature = vi.fn(async () => true);
    const configured = createPackReader(source, {
      verifySignature, allowUnsigned: true, minimumBuiltAt: "2026-01-02T01:00:00Z",
    });
    await expect(configured.loadZones()).rejects.toThrow("trusted minimum");
    const manifest = await samplePack().readManifest();
    await expect(configured.verifySignature({
      ...manifest, signature: { ...manifest.signature, value: "synthetic-signature" },
    })).resolves.toBe(false);
    expect(verifySignature).not.toHaveBeenCalled();
    const current = createPackReader(source, { minimumBuiltAt: "2026-01-02T00:00:00Z" });
    await expect(current.readManifest()).resolves.toMatchObject({ schemaVersion: 1 });
  });

  it("uses the same manifest snapshot for concurrent loads and lets failed reads retry", async () => {
    const manifest = await samplePack().readManifest();
    let calls = 0;
    const source = memorySource({});
    source.getBytes = async () => {
      calls++;
      if (calls === 1) throw new Error("temporary");
      return encode(manifest);
    };
    const reader = createPackReader(source);
    await expect(reader.readManifest()).rejects.toThrow("temporary");
    const [first, second] = await Promise.all([reader.readManifest(), reader.readManifest()]);
    expect(first).toEqual(second);
    expect(first).not.toBe(second);
    expect(calls).toBe(2);
  });

  it("verifies Ed25519 with an ephemeral key and rejects a changed manifest, wrong key or unknown key ID", async () => {
    const key = await crypto.subtle.generateKey("Ed25519", false, ["sign", "verify"]);
    const otherKey = await crypto.subtle.generateKey("Ed25519", false, ["sign", "verify"]);
    const unsigned: PackManifest = {
      ...await samplePack().readManifest(), signature: { algorithm: "Ed25519", keyId: "ephemeral-test", value: "" },
    };
    const payload = Uint8Array.from(packSignaturePayload(unsigned));
    const raw = new Uint8Array(await crypto.subtle.sign("Ed25519", key.privateKey, payload));
    const manifest: PackManifest = {
      ...unsigned, signature: { ...unsigned.signature, value: btoa(String.fromCharCode(...raw)) },
    };
    const trusted = new Map([[manifest.signature.keyId, key.publicKey]]);
    const verifySignature = createEd25519Verifier(trusted);
    const reader = createPackReader(memorySource({ "manifest.json": encode(manifest) }), { verifySignature });
    await expect(reader.readManifest()).resolves.toEqual(manifest);
    await expect(reader.verifySignature(manifest)).resolves.toBe(true);
    await expect(reader.verifySignature({ ...manifest, region: "Changed" })).resolves.toBe(false);
    const forged = createPackReader(memorySource({
      "manifest.json": encode({ ...manifest, region: "Changed" }),
    }), { verifySignature });
    await expect(forged.readManifest()).rejects.toMatchObject({ reason: "invalid" });
    await expect(reader.verifySignature({
      ...manifest, signature: { ...manifest.signature, keyId: "other" },
    })).resolves.toBe(false);
    const incorrect = new Map([[manifest.signature.keyId, otherKey.publicKey]]);
    const wrong = createPackReader(fileSource("seaside-sample"), { verifySignature: createEd25519Verifier(incorrect) });
    await expect(wrong.verifySignature(manifest)).resolves.toBe(false);
  });
});
