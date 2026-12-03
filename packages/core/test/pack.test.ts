import { describe, expect, it, vi } from "vitest";
import type { PackManifest, PackSource } from "../src/index.js";
import { createEd25519Verifier, createPackReader, PackSignatureError, packSignaturePayload } from "../src/index.js";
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

describe("pack reader", () => {
  it("verifies and loads every artifact in the synthetic pack", async () => {
    const pack = samplePack();
    const manifest = await pack.readManifest();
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
      { ...manifest, schemaVersion: 2 },
      { ...manifest, files: [manifest.files[0], manifest.files[0]] },
      { ...manifest, files: [{ ...manifest.files[0], path: "../zones.json" }] },
    ];
    for (const variant of variants) {
      const pack = createPackReader(memorySource({ "manifest.json": encode(variant) }));
      await expect(pack.readManifest()).rejects.toThrow("Invalid or unsupported pack manifest");
    }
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
