import * as fs from "node:fs/promises";
import { createHash } from "node:crypto";
import { cp, lstat, mkdir, mkdtemp, readdir, readFile, readlink, rename, rm, stat, symlink, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { packSignaturePayload, parseAreasIndex } from "@evacup/core";
import type { PackManifest } from "@evacup/core";
import {
  catalogPayload, directoryPayload, generateTestHybridKey, mirrorsPayload, overlayPayload, revocationsPayload, rootPayload, signaturePlaceholders, signPayload, verifyMirrorsReport,
} from "@evacup/trust";
import type { CatalogArea, CatalogSnapshot, MirrorsReport, OverlayDocument, RevokedKeys, RootMetadata, TrustDirectory } from "@evacup/trust";
import { monitorMirrors, syncMirror } from "../src/index.js";
import { exportSnapshot } from "../src/publication.js";
import { historyPath } from "../src/publication-history.js";
import { parseOptions } from "../src/cli-options.js";

vi.mock("node:fs/promises", async (original) => ({ ...await original<typeof fs>() }));

const NOW = "2027-03-01T00:00:00Z";

async function buildUpstream() {
  const keys = await Promise.all(["root-a", "root-b", "root-c"].map((id) => generateTestHybridKey(id, false)));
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
    keys: Object.fromEntries(keys.map((key) => [key.material.keyId, key.record])),
    policy: { minClientSignaturePolicy: "ed25519", hybridRequiredAfter: null },
    signatures: keys.map((key) => ({ alg: "Ed25519" as const, keyId: key.material.keyId, value: "" })),
  };
  const root: RootMetadata = { ...rootUnsigned, signatures: await signPayload(rootPayload(rootUnsigned), keys.map((k) => k.material)) };
  const publisher = await generateTestHybridKey("publisher", true);
  const directoryUnsigned: TrustDirectory = {
    _type: "evacup-trust-directory", specVersion: 1, version: 1,
    publishedAt: NOW, expires: "2027-05-01T00:00:00Z",
    publishers: [{
      publisherId: "pub", kind: "test", displayName: "Test", status: "active", domains: [],
      keys: [{ ...publisher.record, keyId: publisher.material.keyId, notBefore: NOW, notAfter: root.expires }],
      capabilities: ["pack", "overlay:zones"], scopes: [{ type: "bbox", bounds: [-125, 45, -123, 47] }],
      witnessRequired: false,
    }], witnesses: [],
    mirrors: [{ url: "https://mirror.test/", operator: "Test" }],
    signatures: [{ alg: "Ed25519", keyId: "root-a", value: "" }],
  };
  const directory: TrustDirectory = {
    ...directoryUnsigned, signatures: await signPayload(directoryPayload(directoryUnsigned), [keys[0].material]),
  };
  const revocationsUnsigned: RevokedKeys = {
    _type: "evacup-revocations", specVersion: 1, version: 1, publishedAt: NOW, revoked: [],
    signatures: [{ alg: "Ed25519", keyId: "root-a", value: "" }],
  };
  const revocations: RevokedKeys = {
    ...revocationsUnsigned, signatures: await signPayload(revocationsPayload(revocationsUnsigned), [keys[0].material]),
  };
  const mirrorsUnsigned: MirrorsReport = {
    _type: "evacup-mirrors", specVersion: 1, version: 1, publishedAt: NOW, expires: "2027-03-02T00:00:00Z",
    mirrors: [], signatures: [{ alg: "Ed25519", keyId: "root-a", value: "" }],
  };
  const mirrors: MirrorsReport = {
    ...mirrorsUnsigned, signatures: await signPayload(mirrorsPayload(mirrorsUnsigned), [keys[0].material]),
  };
  const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
  const directoryBytes = encode(directory);
  const revocationBytes = encode(revocations);
  const mirrorsBytes = encode(mirrors);
  const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
  const catalogUnsigned: CatalogSnapshot = {
    _type: "evacup-catalog", specVersion: 1, version: 4, publishedAt: NOW, expires: "2027-03-08T00:00:00Z",
    directory: { version: 1, sha256: sha(directoryBytes), bytes: directoryBytes.byteLength },
    revocations: { version: 1, sha256: sha(revocationBytes), bytes: revocationBytes.byteLength },
    areas: [],
    mirrors: { sha256: sha(mirrorsBytes), bytes: mirrorsBytes.byteLength },
    signatures: [{ alg: "Ed25519", keyId: "root-a", value: "" }],
  };
  const catalog: CatalogSnapshot = {
    ...catalogUnsigned, signatures: await signPayload(catalogPayload(catalogUnsigned), [keys[0].material]),
  };
  const rootBytes = encode(root);
  const files = new Map<string, Uint8Array>([
    ["https://upstream.test/root/1.json", rootBytes],
    ["https://upstream.test/trust-directory.json", directoryBytes],
    ["https://upstream.test/revoked-keys.json", revocationBytes],
    ["https://upstream.test/catalog.json", encode(catalog)],
    ["https://upstream.test/mirrors.json", mirrorsBytes],
  ]);
  const fetchImpl: typeof fetch = async (input) => {
    const url = String(input);
    const bytes = files.get(url);
    if (!bytes) return new Response("missing", { status: 404 });
    return new Response(Uint8Array.from(bytes), { status: 200 });
  };
  return { root, rootPin: sha(rootBytes), fetchImpl, keys, files, publisher, catalog };
}

describe("mirror sync and monitor", () => {
  it("syncs a verified upstream snapshot without a signing key and refuses catalog downgrade", async () => {
    const upstream = await buildUpstream();
    const outDir = await mkdtemp(join(tmpdir(), "evacup-mirror-"));
    const summary = await syncMirror({
      upstream: "https://upstream.test/", outDir, rootPin: upstream.rootPin, fetchImpl: upstream.fetchImpl, now: NOW,
    });
    expect(summary).toMatchObject({ rootVersion: 1, catalogVersion: 4 });
    expect(JSON.parse(await readFile(join(outDir, "catalog.json"), "utf8")).version).toBe(4);

    const olderCatalog = JSON.parse(new TextDecoder().decode(upstream.files.get("https://upstream.test/catalog.json")!)) as CatalogSnapshot;
    const unsigned: CatalogSnapshot = {
      ...olderCatalog,
      version: 3,
      signatures: [{ alg: "Ed25519", keyId: "root-a", value: "" }],
    };
    const resigned: CatalogSnapshot = {
      ...unsigned,
      signatures: await signPayload(catalogPayload(unsigned), [upstream.keys[0].material]),
    };
    upstream.files.set("https://upstream.test/catalog.json", new TextEncoder().encode(JSON.stringify(resigned)));
    await expect(syncMirror({
      upstream: "https://upstream.test/", outDir, rootPin: upstream.rootPin, fetchImpl: upstream.fetchImpl, now: NOW,
    })).rejects.toThrow(/older/);
    expect(JSON.parse(await readFile(join(outDir, "catalog.json"), "utf8")).version).toBe(4);
  });

  it("verifies the served Long Beach v2 pack but refuses its signed local-only distribution", async () => {
    const upstream = await buildUpstream();
    const packDir = fileURLToPath(new URL("../../../apps/web/public/packs/long-beach-wa/", import.meta.url));
    const manifestBytes = new Uint8Array(await readFile(join(packDir, "manifest.json")));
    const manifest = JSON.parse(new TextDecoder().decode(manifestBytes)) as { files: { path: string }[]; packId: string };
    const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
    upstream.files.set("https://upstream.test/packs/long-beach-wa/manifest.json", manifestBytes);
    for (const file of manifest.files) {
      upstream.files.set(
        "https://upstream.test/packs/long-beach-wa/" + file.path,
        new Uint8Array(await readFile(join(packDir, file.path))),
      );
    }
    const catalog = JSON.parse(new TextDecoder().decode(upstream.files.get("https://upstream.test/catalog.json")!)) as CatalogSnapshot;
    const unsigned: CatalogSnapshot = {
      ...catalog,
      areas: [{
        areaId: "long-beach-wa",
        packId: "long-beach-wa",
        publisherId: "ridgetopwalker",
        sequence: 1,
        manifest: { sha256: sha(manifestBytes), bytes: manifestBytes.byteLength },
        overlays: [],
      }],
      signatures: [{ alg: "Ed25519", keyId: "root-a", value: "" }],
    };
    const signed: CatalogSnapshot = {
      ...unsigned,
      signatures: await signPayload(catalogPayload(unsigned), [upstream.keys[0].material]),
    };
    upstream.files.set("https://upstream.test/catalog.json", new TextEncoder().encode(JSON.stringify(signed)));
    const outDir = await mkdtemp(join(tmpdir(), "evacup-mirror-pack-"));
    await expect(syncMirror(syncOptions(upstream, outDir))).rejects.toThrow(/local-only/);
    const report = await monitorMirrors(monitorOptions(upstream));
    expect(report.mirrors[0]).toMatchObject({ status: "quarantined", reason: expect.stringMatching(/local-only/) });
    await expect(stat(join(outDir, "packs"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("quarantines a mirror that fails HTTPS probes", async () => {
    const { root, rootPin, keys, fetchImpl } = await buildUpstream();
    const report = await monitorMirrors({
      mirrors: ["https://upstream.test/", "https://missing.test/"],
      root, rootPin, signingKey: keys[0].material, fetchImpl, now: NOW,
    });
    expect(report.mirrors.find((entry) => entry.url === "https://upstream.test/")?.status).toBe("healthy");
    expect(report.mirrors.find((entry) => entry.url === "https://missing.test/")?.status).toBe("quarantined");
    expect(report.signatures[0].value.length).toBeGreaterThan(0);
  });

  it("quarantines a mirror whose mirrors.json signature does not verify", async () => {
    const upstream = await buildUpstream();
    const mirrors = JSON.parse(new TextDecoder().decode(upstream.files.get("https://upstream.test/mirrors.json")!)) as MirrorsReport;
    upstream.files.set("https://upstream.test/mirrors.json", new TextEncoder().encode(JSON.stringify({
      ...mirrors, signatures: [{ alg: "Ed25519", keyId: "root-a", value: "AAAA" }],
    })));
    const catalog = JSON.parse(new TextDecoder().decode(upstream.files.get("https://upstream.test/catalog.json")!)) as CatalogSnapshot;
    const mirrorsBytes = upstream.files.get("https://upstream.test/mirrors.json")!;
    const rebound: CatalogSnapshot = {
      ...catalog,
      mirrors: { sha256: createHash("sha256").update(mirrorsBytes).digest("hex"), bytes: mirrorsBytes.byteLength },
      signatures: [{ alg: "Ed25519", keyId: "root-a", value: "" }],
    };
    upstream.files.set("https://upstream.test/catalog.json", new TextEncoder().encode(JSON.stringify({
      ...rebound, signatures: await signPayload(catalogPayload(rebound), [upstream.keys[0].material]),
    })));
    const report = await monitorMirrors({
      mirrors: ["https://upstream.test/"],
      root: upstream.root, rootPin: upstream.rootPin, signingKey: upstream.keys[0].material,
      fetchImpl: upstream.fetchImpl, now: NOW,
    });
    expect(report.mirrors[0].status).toBe("quarantined");
  });
});

type Upstream = Awaited<ReturnType<typeof buildUpstream>>;
const url = "https://upstream.test/";
const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
const ref = (bytes: Uint8Array) => ({
  sha256: createHash("sha256").update(bytes).digest("hex"), bytes: bytes.length,
});
const syncOptions = (upstream: Upstream, outDir: string) => ({
  upstream: url, outDir, rootPin: upstream.rootPin, fetchImpl: upstream.fetchImpl, now: NOW,
});
const monitorOptions = (upstream: Upstream) => ({
  mirrors: [url], root: upstream.root, rootPin: upstream.rootPin,
  signingKey: upstream.keys[0].material, fetchImpl: upstream.fetchImpl, now: NOW,
});
const newOutput = async () => join(await mkdtemp(join(tmpdir(), "evacup-test-")), "public");
const stateFile = (outDir: string) => join(outDir, "mirror-state.json");
const state = async (outDir: string) => JSON.parse(await readFile(stateFile(outDir), "utf8"));

async function setCatalog(upstream: Upstream, changes: Partial<CatalogSnapshot>) {
  const unsigned = { ...upstream.catalog, ...changes };
  upstream.files.set(url + "catalog.json", encode({
    ...unsigned, signatures: await signPayload(catalogPayload(unsigned), [upstream.keys[0].material]),
  }));
}

const zone = {
  id: "target", hazard: "tsunami", sourceId: "src",
  geometry: { type: "Polygon", coordinates: [[[-124, 46], [-124, 46.1], [-123.9, 46], [-124, 46]]] },
};

async function v3Area(upstream: Upstream, changes: Partial<PackManifest> = {}): Promise<CatalogArea> {
  const files = Object.entries({
    "zones.json": { zones: [zone] }, "safe-points.json": { safePoints: [] }, "safety-inventory.json": {},
  }).map(([path, data]) => {
    const bytes = encode(data);
    upstream.files.set(url + "packs/p/" + path, bytes);
    return { path, ...ref(bytes), class: "S" as const };
  });
  const keys = [upstream.publisher.material];
  const unsigned: PackManifest = {
    _type: "evacup-pack-manifest", specVersion: 1, schemaVersion: 3, packId: "p", packVersion: "1",
    publisherId: "pub", sequence: 9, region: "Test", bounds: [-125, 45, -123, 47], distribution: "public",
    builtAt: NOW, publishedAt: NOW, expires: "2027-04-01T00:00:00Z",
    buildProvenance: { builderVersion: "test", reproducible: false },
    sources: [{ id: "src", dataset: "Test", version: "1", license: "Apache-2.0", attribution: "Test" }],
    files, safetyInventory: "safety-inventory.json", signatures: signaturePlaceholders(keys),
    signature: { algorithm: "Ed25519", keyId: "publisher", value: "" }, ...changes,
  };
  const signatures = await signPayload(packSignaturePayload(unsigned), keys);
  const bytes = encode({ ...unsigned, signatures, signature: { ...unsigned.signature, value: signatures[0].value } });
  upstream.files.set(url + "packs/p/manifest.json", bytes);
  return {
    areaId: "wa-7f4c2b8a91e0", packId: "p", sequence: unsigned.sequence!, publisherId: "pub",
    manifest: ref(bytes), overlays: [],
  };
}

async function addOverlay(upstream: Upstream, overlayId: string, path: string, sequence = 2) {
  const file = encode({ zones: [zone] });
  const keys = [upstream.publisher.material];
  const unsigned: OverlayDocument = {
    _type: "evacup-overlay", specVersion: 1, overlayId, packId: "p", baseSequenceMin: 9,
    sequence, publisherId: "pub", publishedAt: NOW, expires: "2027-04-01T00:00:00Z",
    operations: [{ op: "replace-zone", zoneId: "target", file: { path, ...ref(file) } }],
    signatures: signaturePlaceholders(keys),
  };
  const bytes = encode({ ...unsigned, signatures: await signPayload(overlayPayload(unsigned), keys) });
  upstream.files.set(url + "overlays/p/" + overlayId + ".json", bytes);
  upstream.files.set(url + "overlays/p/" + path, file);
  return { overlayId, sequence, ...ref(bytes) };
}

describe("public mirror publication", () => {
  afterEach(() => { vi.restoreAllMocks(); });

  // Stop the actual publisher at the live rename and prevent its rollback
  // renames, leaving exactly the on-disk transaction that recovery will see.
  async function interruptPublication(upstream: Upstream, outDir: string): Promise<string> {
    const original = fs.rename;
    let staged = "";
    const fault = vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
      if (to === outDir && String(from).endsWith(".current")) staged = String(from).slice(0, -8);
      if (staged) throw new Error("interrupted publication");
      await original(from, to);
    });
    try {
      await expect(syncMirror(syncOptions(upstream, outDir))).rejects.toThrow("interrupted publication");
    } finally {
      fault.mockRestore();
    }
    expect(await readlink(staged + ".current")).toBe(basename(staged));
    return staged;
  }

  it("retains v3 and overlay sequences across omissions and refuses lower reintroductions", async () => {
    const upstream = await buildUpstream();
    const outDir = await newOutput();
    const options = syncOptions(upstream, outDir);
    const area = await v3Area(upstream);
    const overlay = await addOverlay(upstream, "alert", "data/zone.json");
    await setCatalog(upstream, { areas: [{ ...area, overlays: [overlay] }] });
    await syncMirror(options);
    const first = await readlink(outDir);
    expect(await readFile(join(outDir, "packs/p/zones.json"))).toEqual(Buffer.from(encode({ zones: [zone] })));
    expect(JSON.parse(await readFile(join(outDir, "packs/index.json"), "utf8"))).toEqual({ bundledDir: "packs/p/" });
    await setCatalog(upstream, { version: 5, areas: [] });
    await syncMirror(options);
    expect(await readlink(outDir)).not.toBe(first);
    expect(await state(outDir)).toMatchObject({
      catalogVersion: 5, packs: { p: { schemaVersion: 3, builtAt: NOW, sequence: 9 } }, overlays: { "p/alert": 2 },
    });
    await setCatalog(upstream, { version: 6, areas: [await v3Area(upstream, { sequence: 8 })] });
    await expect(syncMirror(options)).rejects.toThrow(/older sequence/);
    const older = await addOverlay(upstream, "alert", "data/zone.json", 1);
    await setCatalog(upstream, { version: 6, areas: [{ ...await v3Area(upstream), overlays: [older] }] });
    await expect(syncMirror(options)).rejects.toThrow(/Overlay sequence/);
    expect((await state(outDir)).catalogVersion).toBe(5);
  });

  it.each([
    [{ expires: "2027-02-27T00:00:00Z" }, "expired"],
    [{ distribution: "local-only" as const }, "local-only"],
  ] as const)("blocks %j on sync and monitor without advancing state", async (change, reason) => {
    const upstream = await buildUpstream();
    const outDir = await newOutput();
    const options = syncOptions(upstream, outDir);
    await syncMirror(options);
    const live = await readlink(outDir);
    await setCatalog(upstream, { version: 5, areas: [await v3Area(upstream, change)] });
    await expect(syncMirror(options)).rejects.toThrow(reason);
    expect(await readlink(outDir)).toBe(live);
    expect((await state(outDir)).packs).toEqual({});
    const report = await monitorMirrors(monitorOptions(upstream));
    expect(report.mirrors[0]).toMatchObject({ status: "quarantined", reason: expect.stringContaining(reason) });
  });

  it("authenticates and checks the area index against the catalog and serves existing discovery paths", async () => {
    const upstream = await buildUpstream();
    const outDir = await newOutput();
    const areas = [await v3Area(upstream)];
    const index = JSON.parse(await readFile(new URL("../../../apps/web/public/packs/index.json", import.meta.url), "utf8"));
    const options = syncOptions(upstream, outDir);
    upstream.files.set(url + "packs/index.json", encode(index));
    await setCatalog(upstream, { areas, areasIndex: ref(encode(index)) });
    await expect(syncMirror(options)).rejects.toThrow(/directory does not match/);
    index.areas[0].dir = "packs/p/";
    upstream.files.set(url + "packs/index.json", encode(index));
    await expect(syncMirror(options)).rejects.toThrow(/index hash mismatch/);
    const report = await monitorMirrors(monitorOptions(upstream));
    expect(report.mirrors[0]).toMatchObject({ status: "quarantined", reason: expect.stringMatching(/index hash mismatch/) });
    await setCatalog(upstream, { areas, areasIndex: ref(encode(index)) });
    await syncMirror(options);
    const published = JSON.parse(await readFile(join(outDir, "packs/index.json"), "utf8"));
    expect(parseAreasIndex(published)?.areas[0].areaId).toBe(areas[0].areaId);
    expect(published.areas[0].dir).toBe("packs/p/");
  });

  it("prevents replacement collisions across overlays, pack paths and overlay documents", async () => {
    for (const path of ["Data/a.json", "data/a.json/child", "a.JSON", "ZONES.json"]) {
      const upstream = await buildUpstream();
      const overlays = [await addOverlay(upstream, "a", "data/a.json"), await addOverlay(upstream, "b", path)];
      await setCatalog(upstream, { areas: [{ ...await v3Area(upstream), overlays }] });
      await expect(syncMirror(syncOptions(upstream, await newOutput()))).rejects.toThrow(/collision/);
    }
  });

  it("fails closed on malformed state, missing sequences, invalid schemas, dates and overlay keys", async () => {
    const upstream = await buildUpstream();
    const outDir = await newOutput();
    await mkdir(outDir);
    const floor = { schemaVersion: 3, sequence: 9, builtAt: NOW };
    const valid = { rootVersion: 1, catalogVersion: 4, packs: { p: floor }, overlays: {} };
    for (const invalid of [
      "{bad", ...[
        ...[{ schemaVersion: 3, builtAt: NOW }, { ...floor, schemaVersion: 4 }, { ...floor, schemaVersion: 2 },
          { ...floor, builtAt: "2027-02-30T00:00:00Z" }, { ...floor, builtAt: "invalid" }, { ...floor, sequence: 0 }]
          .map((p) => ({ ...valid, packs: { p } })),
        ...["bad", "../overlay", "p/../a", "p/", "p/a/b", "p/A", "nonexistent/id"]
          .map((key) => ({ ...valid, overlays: { [key]: 1 } })),
      ].map((value) => JSON.stringify(value)),
    ]) {
      await writeFile(stateFile(outDir), invalid);
      await expect(syncMirror(syncOptions(upstream, outDir))).rejects.toThrow(/unreadable/);
    }
  });

  it("recovers an interrupted directory swap before reading floors and reuses a stale lock", async () => {
    const upstream = await buildUpstream();
    const outDir = await newOutput();
    const backup = outDir + ".previous-888888";
    await mkdir(backup);
    await writeFile(stateFile(backup), JSON.stringify({ rootVersion: 1, catalogVersion: 5, packs: {}, overlays: {} }));
    await writeFile(outDir + ".lock", "");
    await expect(syncMirror(syncOptions(upstream, outDir))).rejects.toThrow(/older/);
    expect((await state(outDir)).catalogVersion).toBe(5);
    await setCatalog(upstream, { version: 6 });
    await syncMirror(syncOptions(upstream, outDir));
    expect((await state(outDir)).catalogVersion).toBe(6);
  });

  it("excludes a live writer and detects new pack and overlay floors during the final check", async () => {
    const upstream = await buildUpstream();
    const outDir = await newOutput();
    const options = syncOptions(upstream, outDir);
    await setCatalog(upstream, { areas: [await v3Area(upstream)] });
    await syncMirror(options);
    const live = await readlink(outDir);
    for (const kind of ["pack", "overlay"]) {
      const latest = await state(outDir);
      if (kind === "pack") latest.packs.q = latest.packs.p;
      else latest.overlays["p/alert"] = 5;
      const fetchImpl: typeof fetch = async (input) => {
        if (String(input).endsWith("/catalog.json")) {
          await expect(syncMirror(options)).rejects.toThrow(/publication lock/);
          await writeFile(stateFile(outDir), JSON.stringify(latest));
        }
        return upstream.fetchImpl(input);
      };
      await expect(syncMirror({ ...options, fetchImpl })).rejects.toThrow(kind === "pack" ? /pack floor/ : /overlay sequence/);
      expect(await readlink(outDir)).toBe(live);
    }
  });

  it("never restores a stale migration backup after the live symlink is lost", async () => {
    const upstream = await buildUpstream();
    const outDir = await newOutput();
    const options = syncOptions(upstream, outDir);
    // A pre-symlink install published catalog version 4 as a real directory.
    await syncMirror(options);
    await cp(outDir, outDir + ".copy", { recursive: true, dereference: true });
    await rm(outDir, { recursive: true });
    await rename(outDir + ".copy", outDir);
    expect((await lstat(outDir)).isDirectory()).toBe(true);
    // Migration to the symlink layout, with the old tree left behind as .previous.
    await setCatalog(upstream, { version: 5 });
    await syncMirror(options);
    expect((await lstat(outDir)).isSymbolicLink()).toBe(true);
    await cp(outDir, outDir + ".previous", { recursive: true, dereference: true });
    await writeFile(stateFile(outDir + ".previous"), JSON.stringify({ rootVersion: 1, catalogVersion: 4, packs: {}, overlays: {} }));
    // A later publish runs while the stale backup is still present.
    await setCatalog(upstream, { version: 6 });
    await syncMirror(options);
    expect(await readdir(dirname(outDir))).not.toContain("public.previous");
    // The stale backup comes back only if cleanup failed; recreate it and lose the live symlink.
    await cp(outDir, outDir + ".previous", { recursive: true, dereference: true });
    await writeFile(stateFile(outDir + ".previous"), JSON.stringify({ rootVersion: 1, catalogVersion: 4, packs: {}, overlays: {} }));
    const live = await readlink(outDir);
    await rm(outDir);
    await setCatalog(upstream, { version: 5 });
    await expect(syncMirror(options)).rejects.toThrow(/rollback floors/);
    await expect(lstat(outDir)).rejects.toMatchObject({ code: "ENOENT" });
    // Once the lost live snapshot is restored, the newer floors still reject version 5.
    await symlink(live, outDir, "dir");
    expect((await state(outDir)).catalogVersion).toBe(6);
    await expect(syncMirror(options)).rejects.toThrow(/older/);
    expect((await state(outDir)).catalogVersion).toBe(6);
  });

  it("refuses an unrelated staged link beside a backup and a committed snapshot", async () => {
    const upstream = await buildUpstream();
    const outDir = await newOutput();
    await syncMirror(syncOptions(upstream, outDir));
    await cp(outDir, outDir + ".previous", { recursive: true, dereference: true });
    await rm(outDir);
    const staged = outDir + ".snapshot-abc123";
    await mkdir(staged);
    await symlink("public.snapshot-abc123", staged + ".current", "dir");
    await setCatalog(upstream, { version: 5 });
    const before = await readdir(dirname(outDir));
    await expect(syncMirror(syncOptions(upstream, outDir))).rejects.toThrow(/rollback floors/);
    expect(await readdir(dirname(outDir))).toEqual(before);
    await expect(lstat(outDir)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("restores the migration backup only while the migration publish is uncommitted", async () => {
    const upstream = await buildUpstream();
    const outDir = await newOutput();
    const original = await newOutput();
    await syncMirror(syncOptions(upstream, original));
    await cp(original, outDir, { recursive: true, dereference: true });
    const predecessor = await lstat(outDir);
    await setCatalog(upstream, { version: 5 });
    const staged = await interruptPublication(upstream, outDir);
    expect((await state(staged)).catalogVersion).toBe(5);
    expect((await lstat(outDir + ".previous")).ino).toBe(predecessor.ino);
    await setCatalog(upstream, { version: 3 });
    await expect(syncMirror(syncOptions(upstream, outDir))).rejects.toThrow(/older/);
    expect((await lstat(outDir)).ino).toBe(predecessor.ino);
    expect((await state(outDir)).catalogVersion).toBe(4);
    await setCatalog(upstream, { version: 5 });
    await syncMirror(syncOptions(upstream, outDir));
    expect((await state(outDir)).catalogVersion).toBe(5);
    const current = await readlink(outDir);
    expect((await readdir(dirname(outDir))).filter((name) => name.startsWith("public.")).sort()).toEqual(["public.lock", current]);
  });

  it("cleans crash leftovers and fails closed when the live snapshot was deleted", async () => {
    const upstream = await buildUpstream();
    const outDir = await newOutput();
    const options = syncOptions(upstream, outDir);
    await syncMirror(options);
    const live = await readlink(outDir);
    await mkdir(outDir + ".snapshot-zzz999");
    await symlink("public.snapshot-zzz999", outDir + ".snapshot-zzz999.current", "dir");
    await setCatalog(upstream, { version: 5 });
    await syncMirror(options);
    expect(await readlink(outDir)).not.toBe(live);
    const current = await readlink(outDir);
    expect((await readdir(dirname(outDir))).filter((name) => name.startsWith("public.")).sort()).toEqual(["public.lock", current]);
    await rm(join(dirname(outDir), current), { recursive: true });
    await expect(syncMirror(options)).rejects.toThrow(/rollback floors/);
  });

  it.each([false, true])("does not promote stale staged v5 over surviving v6 (stale backup = %s)", async (backup) => {
    const upstream = await buildUpstream();
    const outDir = await newOutput();
    const options = syncOptions(upstream, outDir);
    await syncMirror(options);
    const saved = outDir + ".saved";
    if (backup) await cp(outDir, saved, { recursive: true, dereference: true });
    await setCatalog(upstream, { version: 5 });
    const staged = await interruptPublication(upstream, outDir);
    expect((await state(staged)).catalogVersion).toBe(5);
    const remove = fs.rm;
    const fault = vi.spyOn(fs, "rm").mockImplementation(async (path, flags) => {
      if (path === staged || path === staged + ".current") throw new Error("cleanup failed");
      await remove(path, flags);
    });
    await setCatalog(upstream, { version: 6 });
    await syncMirror(options);
    fault.mockRestore();
    const newest = await fs.realpath(outDir);
    if (backup) await rename(saved, outDir + ".previous");
    await rm(outDir);
    await setCatalog(upstream, { version: 5 });
    const before = await readdir(dirname(outDir));
    await expect(syncMirror(options)).rejects.toThrow(/rollback floors/);
    await expect(lstat(outDir)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readdir(dirname(outDir))).toEqual(before);
    expect((await state(newest)).catalogVersion).toBe(6);
    expect(await readlink(staged + ".current")).toBe(basename(staged));
    if (backup) expect((await state(outDir + ".previous")).catalogVersion).toBe(4);
    await symlink(basename(newest), outDir);
    await expect(syncMirror(options)).rejects.toThrow(/older/);
  });

  it.each(["current", "legacy"])("refuses an older PID backup beside a newer %s snapshot", async (layout) => {
    const upstream = await buildUpstream();
    const outDir = await newOutput();
    const options = syncOptions(upstream, outDir);
    await syncMirror(options);
    await cp(outDir, outDir + ".saved", { recursive: true, dereference: true });
    await setCatalog(upstream, { version: 6 });
    await syncMirror(options);
    const newest = await fs.realpath(outDir);
    await rename(outDir + ".saved", outDir + ".previous-123");
    await rm(outDir);
    if (layout === "legacy") {
      await rm(historyPath(outDir));
      await writeFile(outDir + ".lock", "");
    }
    await setCatalog(upstream, { version: 5 });
    await expect(syncMirror(options)).rejects.toThrow(/rollback floors/);
    await expect(lstat(outDir)).rejects.toMatchObject({ code: "ENOENT" });
    expect((await state(newest)).catalogVersion).toBe(6);
    expect((await state(outDir + ".previous-123")).catalogVersion).toBe(4);
  });

  it.each(["unrelated backup", "extra link", "changed state", "substituted link"])(
    "leaves an interrupted migration untouched with %s", async (problem) => {
      const upstream = await buildUpstream();
      const outDir = await newOutput();
      const source = await newOutput();
      await syncMirror(syncOptions(upstream, source));
      await cp(source, outDir, { recursive: true, dereference: true });
      await setCatalog(upstream, { version: 6 });
      const staged = await interruptPublication(upstream, outDir);
      const backup = outDir + ".previous";
      if (problem === "unrelated backup") {
        await rename(backup, outDir + ".saved");
        await cp(source, backup, { recursive: true, dereference: true });
      } else if (problem === "extra link") {
        await symlink("public.snapshot-alt123", outDir + ".snapshot-alt123.current");
      } else if (problem === "changed state") {
        await writeFile(stateFile(staged), await readFile(stateFile(backup)));
      } else {
        await rename(staged + ".current", outDir + ".saved");
        await symlink(basename(staged), staged + ".current");
      }
      const before = await readdir(dirname(outDir));
      await expect(syncMirror(syncOptions(upstream, outDir))).rejects.toThrow(/rollback floors/);
      expect(await readdir(dirname(outDir))).toEqual(before);
      await expect(lstat(outDir)).rejects.toMatchObject({ code: "ENOENT" });
    },
  );

  it("completes a recorded first publish only with its original staged link and valid floors", async () => {
    const upstream = await buildUpstream();
    const outDir = await newOutput();
    await setCatalog(upstream, { version: 6 });
    const staged = await interruptPublication(upstream, outDir);
    await setCatalog(upstream, { version: 5 });
    await rename(stateFile(staged), outDir + ".saved");
    await expect(syncMirror(syncOptions(upstream, outDir))).rejects.toThrow(/rollback floors/);
    await expect(lstat(outDir)).rejects.toMatchObject({ code: "ENOENT" });
    await rename(outDir + ".saved", stateFile(staged));
    const index = join(staged, "packs/index.json");
    await rename(index, outDir + ".saved");
    await expect(syncMirror(syncOptions(upstream, outDir))).rejects.toThrow(/rollback floors/);
    await expect(lstat(outDir)).rejects.toMatchObject({ code: "ENOENT" });
    await rename(outDir + ".saved", index);
    await expect(syncMirror(syncOptions(upstream, outDir))).rejects.toThrow(/older/);
    expect(await readlink(outDir)).toBe(basename(staged));
    expect((await state(outDir)).catalogVersion).toBe(6);
  });

  it.each(["./", "absolute"])("retains the live snapshot through a %s symlink", async (form) => {
    const upstream = await buildUpstream();
    const outDir = await newOutput();
    const options = syncOptions(upstream, outDir);
    await setCatalog(upstream, { version: 6 });
    await syncMirror(options);
    const live = await fs.realpath(outDir);
    await rm(outDir);
    await symlink(form === "./" ? "./" + basename(live) : live, outDir);
    await mkdir(outDir + ".snapshot-old123");
    await setCatalog(upstream, { version: 5 });
    await expect(syncMirror(options)).rejects.toThrow(/older/);
    expect(await fs.realpath(outDir)).toBe(live);
    expect((await state(live)).catalogVersion).toBe(6);
    await expect(lstat(outDir + ".snapshot-old123")).rejects.toMatchObject({ code: "ENOENT" });
    await exportSnapshot(outDir, outDir + ".upload");
    expect((await state(live)).catalogVersion).toBe(6);
  });

  it("rejects a chained live symlink without removing any siblings", async () => {
    const upstream = await buildUpstream();
    const outDir = await newOutput();
    await syncMirror(syncOptions(upstream, outDir));
    await rename(outDir, outDir + ".alias");
    await symlink("public.alias", outDir);
    await mkdir(outDir + ".snapshot-old123");
    const before = await readdir(dirname(outDir));
    await expect(syncMirror(syncOptions(upstream, outDir))).rejects.toThrow(/rollback floors/);
    expect(await readdir(dirname(outDir))).toEqual(before);
    expect((await state(outDir)).catalogVersion).toBe(4);
  });

  it.each(["empty directory", "missing live and snapshots", "only lock", "only history", "missing state"])(
    "refuses signed v5 after v6 with %s", async (loss) => {
      const upstream = await buildUpstream();
      const outDir = await newOutput();
      const options = syncOptions(upstream, outDir);
      await setCatalog(upstream, { version: 6 });
      await syncMirror(options);
      const snapshot = await fs.realpath(outDir);
      if (loss === "missing state") {
        await rm(stateFile(outDir));
      } else {
        await rm(outDir);
        if (loss === "empty directory") await mkdir(outDir);
        else await rm(snapshot, { recursive: true });
        if (loss === "only lock") await rm(historyPath(outDir));
        if (loss === "only history") await rm(outDir + ".lock");
      }
      await setCatalog(upstream, { version: 5 });
      await expect(syncMirror(options)).rejects.toThrow(/rollback floors/);
      if (loss === "empty directory") {
        expect(await readdir(outDir)).toEqual([]);
        expect((await state(snapshot)).catalogVersion).toBe(6);
      } else if (loss === "missing state") {
        expect(JSON.parse(await readFile(join(snapshot, "catalog.json"), "utf8")).version).toBe(6);
      } else await expect(lstat(outDir)).rejects.toMatchObject({ code: "ENOENT" });
    },
  );

  it("does not treat a managed lock and stale PID backup as a legacy installation after journal loss", async () => {
    const upstream = await buildUpstream();
    const outDir = await newOutput();
    const options = syncOptions(upstream, outDir);
    await syncMirror(options);
    await cp(outDir, outDir + ".saved", { recursive: true, dereference: true });
    await setCatalog(upstream, { version: 6 });
    await syncMirror(options);
    await rm(await fs.realpath(outDir), { recursive: true });
    await rm(outDir);
    await rm(historyPath(outDir));
    await rename(outDir + ".saved", outDir + ".previous-123");
    await setCatalog(upstream, { version: 5 });
    await expect(syncMirror(options)).rejects.toThrow(/rollback floors/);
    await expect(lstat(outDir)).rejects.toMatchObject({ code: "ENOENT" });
    expect((await state(outDir + ".previous-123")).catalogVersion).toBe(4);
  });

  it("retains the committed floor when an older snapshot is installed as the live directory", async () => {
    const upstream = await buildUpstream();
    const outDir = await newOutput();
    const options = syncOptions(upstream, outDir);
    await syncMirror(options);
    await cp(outDir, outDir + ".saved", { recursive: true, dereference: true });
    await setCatalog(upstream, { version: 6 });
    await syncMirror(options);
    const newest = await fs.realpath(outDir);
    await rm(outDir);
    await rename(outDir + ".saved", outDir);
    await setCatalog(upstream, { version: 5 });
    await expect(syncMirror(options)).rejects.toThrow(/newer local snapshot/);
    expect((await state(newest)).catalogVersion).toBe(6);
    await rm(newest, { recursive: true });
    await expect(syncMirror(options)).rejects.toThrow(/newer local snapshot/);
    expect((await state(outDir)).catalogVersion).toBe(4);
  });

  it("checks competing pack and overlay floors before deleting any siblings", async () => {
    const upstream = await buildUpstream();
    const outDir = await newOutput();
    await setCatalog(upstream, { areas: [await v3Area(upstream)] });
    await syncMirror(syncOptions(upstream, outDir));
    const other = outDir + ".snapshot-new123";
    await mkdir(other);
    await mkdir(outDir + ".previous");
    const floors = await state(outDir);
    for (const change of [{ packs: { p: { ...floors.packs.p, sequence: 10 } } }, { overlays: { "p/alert": 3 } }]) {
      await writeFile(stateFile(other), JSON.stringify({ ...floors, ...change }));
      await expect(syncMirror(syncOptions(upstream, outDir))).rejects.toThrow(/sequence/);
      expect(await state(other)).toMatchObject(change);
      expect((await lstat(outDir + ".previous")).isDirectory()).toBe(true);
    }
  });

  it("keeps the committed snapshot on an EIO looking up the backup after commit", async () => {
    const upstream = await buildUpstream();
    const outDir = await newOutput();
    const options = syncOptions(upstream, outDir);
    await syncMirror(options);
    await setCatalog(upstream, { version: 6 });
    const previous = await readlink(outDir);
    const original = fs.lstat;
    let injected = false;
    const fault = vi.spyOn(fs, "lstat").mockImplementation(async (path, ...args) => {
      if (path === outDir + ".previous" && await readlink(outDir) !== previous) {
        injected = true;
        throw Object.assign(new Error("lookup failed"), { code: "EIO" });
      }
      return original(path, ...args);
    });
    await syncMirror(options);
    fault.mockRestore();
    expect(injected).toBe(true);
    expect((await state(outDir)).catalogVersion).toBe(6);
    await setCatalog(upstream, { version: 5 });
    await expect(syncMirror(options)).rejects.toThrow(/older/);
  });

  it("preserves a new live snapshot even if finalizing its journal throws", async () => {
    const upstream = await buildUpstream();
    const outDir = await newOutput();
    const options = syncOptions(upstream, outDir);
    await syncMirror(options);
    await setCatalog(upstream, { version: 6 });
    const original = fs.rename;
    let installed = false;
    const fault = vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
      if (installed && to === historyPath(outDir)) throw new Error("journal I/O failure");
      await original(from, to);
      if (to === outDir) installed = true;
    });
    await expect(syncMirror(options)).rejects.toThrow("journal I/O failure");
    fault.mockRestore();
    expect((await state(outDir)).catalogVersion).toBe(6);
    await setCatalog(upstream, { version: 5 });
    await expect(syncMirror(options)).rejects.toThrow(/older/);
    expect((await state(outDir)).catalogVersion).toBe(6);
  });

  it("exports the resolved snapshot without symlinks or local rollback state", async () => {
    const upstream = await buildUpstream();
    const outDir = await newOutput();
    await syncMirror(syncOptions(upstream, outDir));
    const toDir = join(dirname(outDir), "upload");
    await exportSnapshot(outDir, toDir);
    expect((await lstat(toDir)).isDirectory()).toBe(true);
    expect(await readFile(join(toDir, "catalog.json"))).toEqual(await readFile(join(outDir, "catalog.json")));
    const names = await readdir(toDir);
    expect(names).toContain("packs");
    expect(names).not.toContain("mirror-state.json");
    await expect(exportSnapshot(outDir, toDir)).rejects.toThrow(/already exists/);
  });
  it("excludes state before writing and rejects nested links, including aliases of state", async () => {
    const upstream = await buildUpstream();
    const outDir = await newOutput();
    await syncMirror(syncOptions(upstream, outDir));
    const parent = dirname(outDir);
    const outside = join(parent, "private");
    const destination = join(parent, "upload");
    await mkdir(outside);
    await writeFile(join(outside, "secret"), "private");
    const alias = join(outDir, "packs", "alias");
    for (const target of [outside, join(outside, "secret"), stateFile(outDir)]) {
      await symlink(target, alias);
      await expect(exportSnapshot(outDir, destination)).rejects.toThrow(/unsupported file/);
      await expect(lstat(destination)).rejects.toMatchObject({ code: "ENOENT" });
      expect((await readdir(parent)).some((item) => item.startsWith(".upload.export-"))).toBe(false);
      await rm(alias);
    }
    await fs.link(stateFile(outDir), alias);
    await expect(exportSnapshot(outDir, destination)).rejects.toThrow(/unsupported file/);
    await rm(alias);
    const writes = vi.spyOn(fs, "writeFile");
    await exportSnapshot(outDir, destination);
    expect(writes.mock.calls.map(([path]) => basename(String(path)))).not.toContain("mirror-state.json");
    expect(await readdir(join(destination, "packs"))).toEqual(["index.json"]);
    expect(await readFile(join(outside, "secret"), "utf8")).toBe("private");
  });

  it("rejects overlapping and reserved destinations before cleanup or export staging", async () => {
    const upstream = await buildUpstream();
    const outDir = await newOutput();
    await syncMirror(syncOptions(upstream, outDir));
    const parent = dirname(outDir);
    const snapshot = await fs.realpath(outDir);
    const alias = join(parent, "alias");
    await symlink(join(snapshot, "packs"), alias);
    await symlink(parent, join(parent, "work"));
    await mkdir(outDir + ".previous-123");
    await mkdir(outDir + ".snapshot-old123");
    const before = await readdir(parent);
    const staging = vi.spyOn(fs, "mkdtemp");
    for (const destination of [
      outDir, parent, join(outDir, "upload"), snapshot, join(snapshot, "upload"), join(alias, "upload"),
      join(parent, "work", "public", "upload"), join(parent, "work", "public.previous-981"),
      outDir + ".previous", outDir + ".previous-123", outDir + ".previous.retired-test",
      outDir + ".snapshot-abc123", outDir + ".snapshot-abc123.current", outDir + ".snapshot-extended",
      outDir + ".lock", historyPath(outDir), outDir + ".export-abc123", join(parent, ".upload.export-abc123"),
    ]) {
      await expect(exportSnapshot(outDir, destination)).rejects.toThrow(/overlap|reserved/);
      expect(await readdir(parent)).toEqual(before);
    }
    expect(staging).not.toHaveBeenCalled();
  });

  it("does not replace a dangling link or an empty destination created during copying", async () => {
    const upstream = await buildUpstream();
    const outDir = await newOutput();
    await syncMirror(syncOptions(upstream, outDir));
    const toDir = join(dirname(outDir), "upload");
    await symlink("missing", toDir);
    await expect(exportSnapshot(outDir, toDir)).rejects.toThrow(/already exists/);
    expect(await readlink(toDir)).toBe("missing");
    await rm(toDir);
    const write = fs.writeFile;
    let created: number | undefined;
    vi.spyOn(fs, "writeFile").mockImplementation(async (file, data, options) => {
      await write(file, data, options);
      if (basename(String(file)) === "catalog.json") {
        await mkdir(toDir);
        created = (await lstat(toDir)).ino;
      }
    });
    await expect(exportSnapshot(outDir, toDir)).rejects.toThrow(/already exists/);
    expect(created).toBeDefined();
    expect((await lstat(toDir)).ino).toBe(created);
    expect(await readdir(toDir)).toEqual([]);
    expect((await readdir(dirname(toDir))).some((name) => name.startsWith(".upload.export-"))).toBe(false);
  });

  it("rejects missing, flag-like and duplicate CLI values before recovery and preserves repeated signing keys", () => {
    for (const args of [
      ["--to", "--out", "public"], ["--out", "public", "--to"], ["--out", "", "--to", "upload"],
      ["--out", "one", "--out", "two", "--to", "upload"], ["--out", "public", "--to", "one", "--to", "two"],
    ]) expect(() => parseOptions("export", args)).toThrow(/Missing value|Duplicate option/);
    expect(() => parseOptions("sync", ["--upstream", "a", "--upstream", "b"])).toThrow(/Duplicate option/);
    expect(() => parseOptions("monitor", ["--key-file", "--key-id", "a"])).toThrow(/Missing value/);
    const options = parseOptions("monitor", ["--key-id", "a,b", "--key-id", "c", "--key-file", "1,2,3"]);
    expect(options.args("--key-id")).toEqual(["a", "b", "c"]);
    expect(options.args("--key-file")).toEqual(["1", "2", "3"]);
  });

  it("documents a usable checkout command and removal of state from manual copies", async () => {
    const manifest = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
    const command = "node " + join("packages/mirror", manifest.bin["evacup-mirror"]);
    const spec = await readFile(new URL("../../../docs/TRUST-MIRROR-SPEC.md", import.meta.url), "utf8");
    const guide = await readFile(new URL("../../../docs/project-hub/mirror.html", import.meta.url), "utf8");
    for (const doc of [spec, guide]) {
      expect(doc).toContain(command + " sync --upstream");
      expect(doc).toContain(command + " export --out ./public --to ./upload");
    }
    expect(spec).toMatch(/cp -RL [^\n]+[Rr]emove `STAGING\/mirror-state\.json`/);
  });
});

describe("monitor continuity and signing", () => {
  it("deduplicates threshold keys and verifies the finished report before replacing the file", async () => {
    const upstream = await buildUpstream();
    const options = monitorOptions(upstream);
    const root = { ...options.root, roles: { ...options.root.roles, timestamp: { keyIds: ["root-a", "root-b"], threshold: 2 } } };
    const [a, b] = upstream.keys.map((key) => key.material);
    const outFile = await newOutput();
    const run = (key: typeof a) => monitorMirrors({ ...options, root, outFile, signingKeys: [key] });
    await expect(run(a)).rejects.toThrow(/distinct timestamp/);
    await expect(run({ ...a, keyId: b.keyId })).rejects.toMatchObject({ code: "threshold" });
    await expect(stat(outFile)).rejects.toMatchObject({ code: "ENOENT" });
    const report = await run(b);
    await expect(verifyMirrorsReport(report, root, { now: NOW })).resolves.toMatchObject({ version: 1 });
    await expect(run({ ...a, keyId: b.keyId })).rejects.toMatchObject({ code: "threshold" });
    expect(JSON.parse(await readFile(outFile, "utf8"))).toEqual(report);
  });

  it("increments reports atomically and remembers the newest authenticated catalog through outages", async () => {
    const upstream = await buildUpstream();
    const outFile = await newOutput();
    const options = { ...monitorOptions(upstream), outFile };
    await monitorMirrors(options);
    const first = await stat(outFile);
    const second = await monitorMirrors({ ...options, mirrors: ["https://missing.test/"], now: "2027-03-03T00:00:00Z" });
    expect(second).toMatchObject({ version: 2, newestCatalogVersion: 4 });
    expect((await stat(outFile)).ino).not.toBe(first.ino);
    await setCatalog(upstream, { version: 3 });
    for (const version of [3, 4]) {
      const report = await monitorMirrors(options);
      expect(report).toMatchObject({ version, newestCatalogVersion: 4 });
      expect(report.mirrors[0]).toMatchObject({ status: "quarantined", reason: "stale catalog" });
    }
    const forged = { ...second, version: 22 };
    await writeFile(outFile, JSON.stringify(forged));
    await expect(monitorMirrors(options)).rejects.toMatchObject({ code: "threshold" });
  });

  it("fails discovery explicitly if root 100 exists, on sync and on probe", async () => {
    const upstream = await buildUpstream();
    for (let n = 2; n <= 100; n++) upstream.files.set(url + "root/" + n + ".json", encode({ version: n }));
    await expect(syncMirror(syncOptions(upstream, await newOutput()))).rejects.toThrow(/discovery limit/);
    const report = await monitorMirrors(monitorOptions(upstream));
    expect(report.mirrors[0].reason).toMatch(/discovery limit/);
  });
});
