import { describe, expect, it, vi } from "vitest";
import type { PackLicenseMetadata, PackManifest, PackSource } from "../src/index.js";
import { createEd25519Verifier, createPackReader, evaluateRules, PackSignatureError, packSignaturePayload, rulesV1 } from "../src/index.js";
import { fileSource, fixtureAlert, fixtureText, samplePack } from "./fixtures.js";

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

async function sha256(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

describe("pack reader", () => {
  it("uses only signed bounds as flood coverage and manifest extent", async () => {
    const entries = {
      "zones.json": encode({ zones: [] }),
      "flood-zones.json": encode({ zones: [] }),
      "waterways.geojson": encode({ type: "FeatureCollection", features: [] }),
      "graph.json": encode({ nodes: [
        { id: "a", coordinates: [0, 0], elevationM: 20 },
        { id: "b", coordinates: [0.001, 0], elevationM: 20 },
      ], edges: [] }),
    };
    const files = await Promise.all(Object.entries(entries).map(async ([path, bytes]) => ({
      path, bytes: bytes.length, sha256: await sha256(bytes),
    })));
    const key = await crypto.subtle.generateKey("Ed25519", false, ["sign", "verify"]);
    const verifySignature = createEd25519Verifier(new Map([["ephemeral-test", key.publicKey]]));
    const warning = fixtureAlert("warning");
    const floodWarning = { ...warning, info: [{ ...warning.info[0], event: "Flash Flood Warning" }] };
    const bounds = [-1, -1, 1, 1] as const;
    for (const schemaVersion of [1, 2] as const) {
      const original: PackManifest = {
        schemaVersion, packId: "flood-test", region: "Flood test", files, sources: [],
        builtAt: "2026-01-01T00:00:00Z", signature: { algorithm: "Ed25519", keyId: "ephemeral-test", value: "" },
        bounds: schemaVersion === 1 ? [2, 2, 3, 3] : bounds,
      };
      const raw = await crypto.subtle.sign("Ed25519", key.privateKey, Uint8Array.from(packSignaturePayload(original)));
      const manifest = { ...original, bounds, signature: { ...original.signature, value: btoa(String.fromCharCode(...new Uint8Array(raw))) } };
      const reader = createPackReader(memorySource({ ...entries, "manifest.json": encode(manifest) }), { verifySignature });
      expect(await reader.verifySignature(manifest)).toBe(true);
      if (schemaVersion === 2) {
        expect(await reader.verifySignature({ ...manifest, bounds: [2, 2, 3, 3] })).toBe(false);
      }
      const floodPack = await reader.loadFloodPack();
      const result = evaluateRules(rulesV1, {
        hazard: "flood", location: [0, 0], floodPack, zoneStatus: "unknown", officialOrderPresent: false,
        feltStrongShaking: false, alerts: [floodWarning],
        dataFreshness: { alerts: "fresh", pack: "fresh" },
      });
      expect(result.action).toBe(schemaVersion === 1 ? "GO_NOW" : "STAY");
      expect(floodPack.bounds).toEqual(schemaVersion === 1 ? undefined : bounds);
      expect((await reader.readManifest()).bounds).toEqual(schemaVersion === 1 ? undefined : bounds);
    }
  });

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
      { ...manifest, sources: [{ ...manifest.sources[0], disclaimerSet: "other" }] },
      { ...manifest, sources: [{ ...manifest.sources[0], zoneSemantics: "hazard" }] },
      { ...manifest, sources: [{ ...manifest.sources[0], zoneSemanticsKey: true }] },
      { ...manifest, sources: [{ ...manifest.sources[0], attributionKey: "" }] },
    ]) {
      await expect(createReader(invalid).readManifest()).rejects.toThrow("Invalid or unsupported pack manifest");
    }
  });

  it.each(["sources", "files", "attribution"] as const)("rejects malformed notice keys on manifest %s", async (section) => {
    const original = await samplePack().readManifest();
    const { id, license, attribution } = original.sources[0];
    const manifest = { ...original, schemaVersion: 2, attribution: [{ id, license, attribution, files: ["safe-points.json"] }] };
    for (const fields of [
      { disclaimerKey: 1 }, { assemblyLimitsKey: "" }, { assemblyLimitsKeys: "test.limits" },
      { assemblyLimitsKeys: [] }, { assemblyLimitsKeys: ["test.limits", 1] },
      { assemblyLimitsKeys: [" "] }, { assemblyLimitsKeys: ["test.limits", "test.limits"] },
    ]) {
      const invalid = structuredClone(manifest);
      Object.assign(invalid[section][0], fields);
      const pack = createPackReader(memorySource({ "manifest.json": encode(invalid) }));
      await expect(pack.readManifest()).rejects.toThrow("Invalid or unsupported pack manifest");
    }
  });

  it.each([
    ["tier", 3], ["insideModeledHazard", "true"], ["attribution", 7], ["attributionKey", ""],
    ["score", { rubricId: "test", rubricVersion: 1, value: "2", components: {} }],
    ["candidateReview", { verdict: "unknown", checks: {} }],
  ])("rejects malformed point %s after verifying the file digest", async (field, value) => {
    const original = samplePack();
    const points = await original.loadSafePoints();
    const bytes = encode({ safePoints: [{ ...points[0], [field]: value }, ...points.slice(1)] });
    const path = "safe-points.json";
    const manifest = { ...await original.readManifest(), schemaVersion: 2,
      files: [{ path, bytes: bytes.byteLength, sha256: await sha256(bytes) }] };
    const pack = createPackReader(memorySource({ "manifest.json": encode(manifest), [path]: bytes }));
    await expect(pack.loadSafePoints()).rejects.toThrow("Invalid pack file safe-points.json");
  });

  it("rejects malformed zone semantics after verifying the file digest", async () => {
    const original = samplePack();
    const { zones } = await original.loadZones();
    const bytes = encode({ zones: [{ ...zones[0], zoneSemantics: "hazard" }, ...zones.slice(1)] });
    const path = "zones.json";
    const manifest = { ...await original.readManifest(), schemaVersion: 2,
      files: [{ path, bytes: bytes.byteLength, sha256: await sha256(bytes) }] };
    const pack = createPackReader(memorySource({ "manifest.json": encode(manifest), [path]: bytes }));
    await expect(pack.loadZones()).rejects.toThrow("Invalid pack file zones.json");
  });

  it("binds v2 inventory, source metadata and file classes to the signed payload", async () => {
    const source = fileSource("seaside-sample");
    const original = await samplePack().readManifest();
    const inventoryPath = "safety-inventory.json";
    const inventory = encode({ layers: [] });
    const unsigned: PackManifest = {
      ...original, schemaVersion: 2, safetyInventory: inventoryPath,
      sources: original.sources.map((entry) => ({
        ...entry, retrievedAt: original.builtAt, disclaimerSet: "wadnr-wa", zoneSemantics: "modeled-inundation",
        zoneSemanticsKey: "wa.zoneSemantics.modeled-inundation", disclaimerKey: "wa.disclaimer.wadnr",
        attributionKey: "test.attribution",
      })),
      files: [
        ...original.files.map((file) => ({ ...file, class: "S" as const })),
        { path: inventoryPath, bytes: inventory.byteLength, sha256: await sha256(inventory), class: "S" },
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
      { ...manifest, sources: [{ ...manifest.sources[0], attributionKey: "test.changed" }] },
    ]) {
      await expect(pack.verifySignature(changed)).resolves.toBe(false);
    }
    inventoryBytes = inventory.slice();
    inventoryBytes[0] ^= 1;
    await expect(pack.verifyFiles(manifest)).resolves.toEqual({
      ok: false, errors: [{ path: inventoryPath, reason: "hash-mismatch" }],
    });
  });

  it("keeps legacy v2 signed bytes and authenticates all assembly limits keys", async () => {
    const original = await samplePack().readManifest();
    const makeManifest = (notices: Partial<PackLicenseMetadata>): PackManifest => ({
      ...original, schemaVersion: 2,
      sources: original.sources.map((entry) => ({ ...entry, ...notices })),
      files: original.files.map((entry) => ({ ...entry, ...notices })),
      attribution: original.sources.map(({ id, license, attribution }) => ({
        id, license, attribution, files: ["safe-points.json"], ...notices,
      })),
      signature: { algorithm: "Ed25519", keyId: "ephemeral-test-limits", value: "" },
    });
    const disclaimerKey = "test.disclaimer";
    const legacyUnsigned = makeManifest({ disclaimerKey, assemblyLimitsKey: "test.assemblyLimits" });
    // Pre-change schema-v2 payload hash, including the singular limits key in each section.
    expect(await sha256(Uint8Array.from(packSignaturePayload(legacyUnsigned))))
      .toBe("3522dc86dbbe517342cfb158d6c27d23bcba6001a3835888cb4cea6b399bc845");
    const keys = await crypto.subtle.generateKey("Ed25519", false, ["sign", "verify"]);
    const verifySignature = createEd25519Verifier(new Map([[legacyUnsigned.signature.keyId, keys.publicKey]]));
    const read = (manifest: PackManifest) => createPackReader(memorySource({ "manifest.json": encode(manifest) }),
      { verifySignature }).readManifest();
    const sign = async (manifest: PackManifest) => {
      const raw = new Uint8Array(await crypto.subtle.sign("Ed25519", keys.privateKey,
        Uint8Array.from(packSignaturePayload(manifest))));
      return { ...manifest, signature: { ...manifest.signature, value: btoa(String.fromCharCode(...raw)) } };
    };
    const legacy = await sign(legacyUnsigned);
    await expect(read(legacy)).resolves.toEqual(legacy);

    const limits = ["test.assemblyLimits.first", "test.assemblyLimits.second"];
    const plural = await sign(makeManifest({ disclaimerKey, assemblyLimitsKeys: limits }));
    await expect(read(plural)).resolves.toEqual(plural);
    for (const section of ["sources", "files", "attribution"] as const) {
      for (const [signed, update] of [
        [legacy, { assemblyLimitsKeys: limits }],
        [legacy, { disclaimerKey: "test.changed" }],
        [legacy, { assemblyLimitsKey: "test.changed" }],
        [plural, { assemblyLimitsKeys: undefined }],
        [plural, { assemblyLimitsKeys: [limits[0], "test.changed"] }],
        [plural, { assemblyLimitsKeys: [limits[1], limits[0]] }],
      ] as const) {
        const changed = structuredClone(signed);
        Object.assign(changed[section]![0], update);
        await expect(read(changed)).rejects.toMatchObject({ reason: "invalid" });
      }
    }
    await expect(read({ ...legacy, sources: legacy.sources.map((entry) => ({ ...entry, disclaimerSet: "wadnr-wa" })) }))
      .rejects.toMatchObject({ reason: "invalid" });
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
    const assemblyLimitsKeys = ["test.assemblyLimits.first", "test.assemblyLimits.second"];
    const { id, license, attribution } = manifest.sources[0];
    for (const injected of [
      { ...manifest, sources: [{ ...manifest.sources[0], assemblyLimitsKeys }, ...manifest.sources.slice(1)] },
      { ...manifest, files: [{ ...manifest.files[0], assemblyLimitsKeys }, ...manifest.files.slice(1)] },
      { ...manifest, attribution: [{ id, license, attribution, files: ["safe-points.json"], assemblyLimitsKeys }] },
    ]) {
      const injectedReader = createPackReader(memorySource({ "manifest.json": encode(injected) }), { verifySignature });
      await expect(injectedReader.readManifest()).rejects.toThrow("Invalid or unsupported pack manifest");
      await expect(reader.verifySignature(injected)).resolves.toBe(false);
    }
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
