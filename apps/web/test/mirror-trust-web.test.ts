// @vitest-environment-options { "url": "https://evacup.test/" }
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  createEd25519Verifier,
  loadTrustedPackKeys,
  packSignaturePayload,
  type PackManifest,
} from "@evacup/core";
import {
  catalogPayload,
  directoryPayload,
  generateTestHybridKey,
  revocationsPayload,
  rootPayload,
  sha256Hex,
  signaturePlaceholders,
  signPayload,
  type CatalogSnapshot,
  type RevokedKeys,
  type RootMetadata,
  type TrustDirectory,
} from "@evacup/trust";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createAreaPackAdapter } from "../src/adapter/browserPack";
import { loadDownloadedAreasCredits } from "../src/adapter/packCredits";
import { memoryStore } from "../src/adapter/storage";
import { loadDownloadedAssemblyPoints } from "../src/area/farFromBanner";
import { AreaDownloadError, createAreaDownloads } from "../src/offline/areaDownloads";
import { PACK_ROLLBACK_STORAGE_KEY } from "../src/offline/packRollback";
import {
  createTrustSessionCache,
  loadTrustSession,
  PRODUCTION_ROOT_PIN,
  ROOT_DISCOVERY_LIMIT,
} from "../src/offline/trustSession";
import {
  buildSignedTestPack,
  createFakeFetch,
  encodeJson,
  FakeCacheStorage,
  generateTestSigningKey,
  mountPackRoutes,
  sha256Hex as sha256HexWeb,
} from "./offline-helpers";

const BASE_URL = "https://evacup.test/";
const NOW = "2027-03-01T00:00:00Z";
const here = path.dirname(fileURLToPath(import.meta.url));

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
});

afterEach(() => {
  localStorage.clear();
  sessionStorage.clear();
});

async function signedRoot(
  version: number,
  keys: Awaited<ReturnType<typeof generateTestHybridKey>>[],
  expires = "2028-01-15T00:00:00Z",
): Promise<RootMetadata> {
  const unsigned: RootMetadata = {
    _type: "evacup-root",
    specVersion: 1,
    version,
    publishedAt: "2027-01-15T00:00:00Z",
    expires,
    steward: { name: "RidgetopWalker LLC", contact: "dev@ridgetopwalker.com" },
    roles: {
      root: { keyIds: keys.map((key) => key.material.keyId), threshold: 2 },
      directory: { keyIds: [keys[0]!.material.keyId], threshold: 1 },
      snapshot: { keyIds: [keys[0]!.material.keyId], threshold: 1 },
      timestamp: { keyIds: [keys[0]!.material.keyId], threshold: 1 },
    },
    keys: Object.fromEntries(keys.map((key) => [key.material.keyId, key.record])),
    policy: { minClientSignaturePolicy: "hybrid", hybridRequiredAfter: null },
    signatures: signaturePlaceholders(keys.map((key) => key.material)),
  };
  return { ...unsigned, signatures: await signPayload(rootPayload(unsigned), keys.map((key) => key.material)) };
}

async function buildV3Pack(opts: {
  packId: string;
  sequence: number;
  expires: string;
  builtAt?: string;
  publisherId?: string;
  publisherKey: Awaited<ReturnType<typeof generateTestHybridKey>>;
}): Promise<{ manifest: PackManifest; files: Record<string, Uint8Array> }> {
  const base = await buildSignedTestPack({
    packId: opts.packId,
    region: "Seaside, Oregon",
    builtAt: opts.builtAt ?? "2027-02-01T00:00:00Z",
    townName: "Seaside",
    state: "OR",
    countyName: "Clatsop County",
    unsigned: true,
  });
  const inventory = encodeJson({ exclusions: [] });
  const files: Record<string, Uint8Array> = { ...base.files, "safety-inventory.json": inventory };
  const unsigned: PackManifest = {
    ...base.manifest,
    _type: "evacup-pack-manifest",
    specVersion: 1,
    schemaVersion: 3,
    packVersion: "1",
    bounds: [-124.05, 45.75, -123.9, 45.9],
    distribution: "public",
    safetyInventory: "safety-inventory.json",
    publisherId: opts.publisherId ?? "test-publisher",
    sequence: opts.sequence,
    publishedAt: opts.builtAt ?? "2027-02-01T00:00:00Z",
    expires: opts.expires,
    buildProvenance: { builderVersion: "pack-builder@test", reproducible: true },
    files: [
      ...base.manifest.files,
      {
        path: "safety-inventory.json",
        class: "S",
        bytes: inventory.byteLength,
        sha256: await sha256HexWeb(inventory),
      },
    ],
    signatures: signaturePlaceholders([opts.publisherKey.material]),
    signature: { algorithm: "Ed25519", keyId: opts.publisherKey.material.keyId, value: "" },
  };
  const signatures = await signPayload(packSignaturePayload(unsigned), [opts.publisherKey.material]);
  const ed = signatures.find((entry) => entry.alg === "Ed25519")!;
  const manifest: PackManifest = {
    ...unsigned,
    signatures,
    signature: { algorithm: "Ed25519", keyId: opts.publisherKey.material.keyId, value: ed.value },
  };
  files["manifest.json"] = encodeJson(manifest);
  return { manifest, files };
}

async function buildTrustFixture(opts: {
  pack: { manifest: PackManifest; files: Record<string, Uint8Array> };
  publisherKey: Awaited<ReturnType<typeof generateTestHybridKey>>;
  catalogExpires?: string;
  directoryExpires?: string;
  extraRoots?: RootMetadata[];
}) {
  const rootKeys = await Promise.all(["root-a", "root-b", "root-c"].map((id) => generateTestHybridKey(id, true)));
  const root1 = await signedRoot(1, rootKeys);
  const root1Bytes = encodeJson(root1);
  const directoryUnsigned: TrustDirectory = {
    _type: "evacup-trust-directory",
    specVersion: 1,
    version: 1,
    publishedAt: "2027-02-01T00:00:00Z",
    expires: opts.directoryExpires ?? "2027-05-01T00:00:00Z",
    publishers: [{
      publisherId: opts.pack.manifest.publisherId!,
      displayName: "Test Publisher",
      kind: "government",
      domains: ["evacup.test"],
      status: "active",
      keys: [{
        keyId: opts.publisherKey.material.keyId,
        keys: opts.publisherKey.record.keys,
        notBefore: "2027-01-01T00:00:00Z",
        notAfter: "2028-01-01T00:00:00Z",
      }],
      scopes: [{ type: "bbox", bounds: [-124.2, 45.6, -123.8, 46.0] }],
      capabilities: ["pack"],
      witnessRequired: false,
    }],
    witnesses: [],
    mirrors: [{ url: "https://evacup.test/", operator: "RidgetopWalker LLC" }],
    signatures: signaturePlaceholders([rootKeys[0]!.material]),
  };
  const directory: TrustDirectory = {
    ...directoryUnsigned,
    signatures: await signPayload(directoryPayload(directoryUnsigned), [rootKeys[0]!.material]),
  };
  const directoryBytes = encodeJson(directory);
  const revocationsUnsigned: RevokedKeys = {
    _type: "evacup-revocations",
    specVersion: 1,
    version: 1,
    publishedAt: NOW,
    revoked: [],
    signatures: signaturePlaceholders([rootKeys[0]!.material]),
  };
  const revocations: RevokedKeys = {
    ...revocationsUnsigned,
    signatures: await signPayload(revocationsPayload(revocationsUnsigned), [rootKeys[0]!.material]),
  };
  const revocationBytes = encodeJson(revocations);
  const manifestBytes = opts.pack.files["manifest.json"]!;
  const catalogUnsigned: CatalogSnapshot = {
    _type: "evacup-catalog",
    specVersion: 1,
    version: 1,
    publishedAt: NOW,
    expires: opts.catalogExpires ?? "2027-03-08T00:00:00Z",
    directory: { version: 1, sha256: await sha256Hex(directoryBytes), bytes: directoryBytes.byteLength },
    revocations: { version: 1, sha256: await sha256Hex(revocationBytes), bytes: revocationBytes.byteLength },
    areas: [{
      areaId: opts.pack.manifest.packId,
      packId: opts.pack.manifest.packId,
      publisherId: opts.pack.manifest.publisherId!,
      sequence: opts.pack.manifest.sequence!,
      manifest: { sha256: await sha256Hex(manifestBytes), bytes: manifestBytes.byteLength },
      overlays: [],
    }],
    mirrors: { sha256: "c".repeat(64), bytes: 1 },
    signatures: signaturePlaceholders([rootKeys[0]!.material]),
  };
  const catalog: CatalogSnapshot = {
    ...catalogUnsigned,
    signatures: await signPayload(catalogPayload(catalogUnsigned), [rootKeys[0]!.material]),
  };
  const routes = new Map<string, Uint8Array>();
  routes.set(new URL("trust/root/1.json", BASE_URL).href, root1Bytes);
  for (const root of opts.extraRoots ?? []) {
    routes.set(new URL("trust/root/" + root.version + ".json", BASE_URL).href, encodeJson(root));
  }
  routes.set(new URL("trust/trust-directory.json", BASE_URL).href, directoryBytes);
  routes.set(new URL("trust/revoked-keys.json", BASE_URL).href, revocationBytes);
  routes.set(new URL("trust/catalog.json", BASE_URL).href, encodeJson(catalog));
  for (const [filePath, bytes] of Object.entries(opts.pack.files)) {
    routes.set(new URL("packs/" + opts.pack.manifest.packId + "/" + filePath, BASE_URL).href, bytes);
  }
  return {
    routes,
    rootPin: await sha256Hex(root1Bytes),
    catalog,
    directory,
  };
}

function downloadsFor(opts: {
  fetch: typeof fetch;
  caches: FakeCacheStorage;
  store: ReturnType<typeof memoryStore>;
  verifySignature: ReturnType<typeof createEd25519Verifier> | ((...args: never[]) => Promise<boolean>);
  rootPin: string;
  now?: string;
}) {
  const trustSession = createTrustSessionCache({
    fetch: opts.fetch,
    baseUrl: BASE_URL,
    store: opts.store,
    rootPin: opts.rootPin,
    expectedOrigin: "https://evacup.test",
    now: opts.now ?? NOW,
  });
  return createAreaDownloads({
    fetch: opts.fetch,
    caches: opts.caches,
    store: opts.store,
    baseUrl: BASE_URL,
    expectedOrigin: "https://evacup.test",
    verifySignature: opts.verifySignature as never,
    verifyHybrid: async (payload, manifest) => {
      const trust = await trustSession();
      const { hybridVerifierFor } = await import("../src/offline/trustSession");
      return hybridVerifierFor(trust)(payload, manifest);
    },
    authorizeV3: async (manifest, files) => {
      const trust = await trustSession();
      const { authorizeDownloadedV3, persistHybridKeys } = await import("../src/offline/trustSession");
      persistHybridKeys(opts.store, trust);
      await authorizeDownloadedV3(trust, manifest, files, opts.now ?? NOW);
    },
    now: opts.now ?? NOW,
    activeAreaId: () => undefined,
    onActiveRemoved: () => {},
  });
}

describe("web mirror and trust integration", () => {
  it("fails closed for production v3 ingestion until a root fingerprint is configured", async () => {
    expect(PRODUCTION_ROOT_PIN).toBeUndefined();
    const publisherKey = await generateTestHybridKey("pub-a", true);
    const pack = await buildV3Pack({
      packId: "or-seaside",
      sequence: 1,
      expires: "2027-08-01T00:00:00Z",
      publisherKey,
    });
    const trust = await buildTrustFixture({ pack, publisherKey });
    const { fetch } = createFakeFetch(trust.routes);
    await expect(loadTrustSession({
      fetch,
      baseUrl: BASE_URL,
      store: memoryStore(),
      expectedOrigin: "https://evacup.test",
      now: NOW,
    })).rejects.toThrow(/independently configured root fingerprint/);
  });

  it("rejects an unpinned or mismatched self-signed root/1.json", async () => {
    const publisherKey = await generateTestHybridKey("pub-b", true);
    const pack = await buildV3Pack({
      packId: "or-seaside",
      sequence: 1,
      expires: "2027-08-01T00:00:00Z",
      publisherKey,
    });
    const trust = await buildTrustFixture({ pack, publisherKey });
    const { fetch } = createFakeFetch(trust.routes);
    await expect(loadTrustSession({
      fetch,
      baseUrl: BASE_URL,
      store: memoryStore(),
      rootPin: "a".repeat(64),
      expectedOrigin: "https://evacup.test",
      now: NOW,
    })).rejects.toThrow(/Root pin does not match/);
  });

  it("downloads a v3 pack and opens it through the production createAreaPackAdapter path", async () => {
    const publisherKey = await generateTestHybridKey("pub-c", true);
    const pack = await buildV3Pack({
      packId: "or-seaside",
      sequence: 2,
      expires: "2027-08-01T00:00:00Z",
      publisherKey,
    });
    const trust = await buildTrustFixture({ pack, publisherKey });
    const { fetch } = createFakeFetch(trust.routes);
    const caches = new FakeCacheStorage();
    const store = memoryStore();
    const downloads = downloadsFor({
      fetch,
      caches,
      store,
      verifySignature: async () => false,
      rootPin: trust.rootPin,
    });
    const downloaded = await downloads.download({
      areaId: "or-seaside",
      name: "Seaside",
      dir: "packs/or-seaside/",
    });
    expect(downloaded.packId).toBe("or-seaside");

    const trustSession = createTrustSessionCache({
      fetch,
      baseUrl: BASE_URL,
      store,
      rootPin: trust.rootPin,
      expectedOrigin: "https://evacup.test",
      now: NOW,
    });
    const adapter = await createAreaPackAdapter({
      areaId: "or-seaside",
      dir: "packs/or-seaside/",
      downloads,
      verifySignature: async () => false,
      verifyHybrid: async (payload, manifest) => {
        const session = await trustSession();
        const { hybridVerifierFor } = await import("../src/offline/trustSession");
        return hybridVerifierFor(session)(payload, manifest);
      },
      now: NOW,
      baseUrl: BASE_URL,
      store,
    });
    const mapPack = await adapter.getMapPack();
    expect(mapPack.name).toBe("or-seaside");
    expect(mapPack.freshness).toBe("fresh");
    const layers = await adapter.getMapLayers();
    expect(layers.zones.features.length).toBeGreaterThan(0);

    const verifyHybrid = async (payload: Uint8Array, manifest: PackManifest) => {
      const session = await trustSession();
      const { hybridVerifierFor } = await import("../src/offline/trustSession");
      return hybridVerifierFor(session)(payload, manifest);
    };
    const credits = await loadDownloadedAreasCredits(downloads, async () => false, undefined, verifyHybrid);
    expect(credits.map((entry) => entry.areaId)).toEqual(["or-seaside"]);
    const assembly = await loadDownloadedAssemblyPoints(downloads, async () => false, undefined, verifyHybrid);
    expect(assembly).toHaveLength(1);
    expect(assembly[0]?.assemblyPoints.length).toBeGreaterThan(0);
  });

  it("rejects a v2 downgrade after a v3 sequence floor, including after remove and reinstall", async () => {
    const publisherKey = await generateTestHybridKey("pub-d", true);
    const v3 = await buildV3Pack({
      packId: "or-seaside",
      sequence: 3,
      expires: "2027-08-01T00:00:00Z",
      publisherKey,
    });
    const trust = await buildTrustFixture({ pack: v3, publisherKey });
    const legacyKey = await generateTestSigningKey("legacy-ed");
    const v2 = await buildSignedTestPack({
      packId: "or-seaside",
      region: "Seaside, Oregon",
      builtAt: "2027-02-15T00:00:00Z",
      townName: "Seaside",
      state: "OR",
      countyName: "Clatsop County",
      signingKey: legacyKey,
    });
    const routes = new Map(trust.routes);
    mountPackRoutes(routes, BASE_URL, "packs/or-seaside/", v2);
    const { fetch } = createFakeFetch(routes);
    const caches = new FakeCacheStorage();
    const store = memoryStore();
    const downloads = downloadsFor({
      fetch,
      caches,
      store,
      verifySignature: legacyKey.verifySignature,
      rootPin: trust.rootPin,
    });

    // First install the v3 pack from the original routes, then swap in the v2 bytes.
    const v3Routes = new Map(trust.routes);
    const v3Fetch = createFakeFetch(v3Routes).fetch;
    const first = downloadsFor({
      fetch: v3Fetch,
      caches,
      store,
      verifySignature: legacyKey.verifySignature,
      rootPin: trust.rootPin,
    });
    await first.download({ areaId: "or-seaside", name: "Seaside", dir: "packs/or-seaside/" });
    expect(store.get(PACK_ROLLBACK_STORAGE_KEY)).toContain("\"sequence\":3");

    await first.remove("or-seaside");
    expect(store.get(PACK_ROLLBACK_STORAGE_KEY)).toContain("\"sequence\":3");

    await expect(downloads.download({
      areaId: "or-seaside",
      name: "Seaside",
      dir: "packs/or-seaside/",
    })).rejects.toMatchObject({ code: "rollback" });
  });

  it("never persists sequence from a non-v3 manifest", async () => {
    const key = await generateTestSigningKey("legacy-seq");
    const pack = await buildSignedTestPack({
      packId: "or-cannon",
      region: "Cannon Beach, Oregon",
      builtAt: "2026-06-02T00:00:00Z",
      townName: "Cannon Beach",
      state: "OR",
      countyName: "Clatsop County",
      signingKey: key,
    });
    const routes = new Map<string, Uint8Array>();
    mountPackRoutes(routes, BASE_URL, "packs/or-cannon/", pack);
    const { fetch } = createFakeFetch(routes);
    const store = memoryStore();
    const downloads = createAreaDownloads({
      fetch,
      caches: new FakeCacheStorage(),
      store,
      baseUrl: BASE_URL,
      expectedOrigin: "https://evacup.test",
      verifySignature: key.verifySignature,
      activeAreaId: () => undefined,
      onActiveRemoved: () => {},
    });
    await downloads.download({ areaId: "or-cannon", name: "Cannon Beach", dir: "packs/or-cannon/" });
    const registry = JSON.parse(store.get("evacup.downloads.v1") ?? "[]") as Array<{ sequence?: number }>;
    expect(registry[0]?.sequence).toBeUndefined();
    const floors = JSON.parse(store.get(PACK_ROLLBACK_STORAGE_KEY) ?? "{}") as Record<string, { sequence?: number }>;
    expect(floors["or-cannon"]?.sequence).toBeUndefined();
  });

  it("rejects an expired incoming v3 pack and keeps an already-installed expired pack usable", async () => {
    const publisherKey = await generateTestHybridKey("pub-e", true);
    const expired = await buildV3Pack({
      packId: "or-seaside",
      sequence: 1,
      expires: "2027-02-01T00:00:00Z",
      publisherKey,
    });
    const expiredTrust = await buildTrustFixture({ pack: expired, publisherKey });
    const expiredFetch = createFakeFetch(expiredTrust.routes).fetch;
    const expiredDownloads = downloadsFor({
      fetch: expiredFetch,
      caches: new FakeCacheStorage(),
      store: memoryStore(),
      verifySignature: async () => false,
      rootPin: expiredTrust.rootPin,
    });
    await expect(expiredDownloads.download({
      areaId: "or-seaside",
      name: "Seaside",
      dir: "packs/or-seaside/",
    })).rejects.toBeInstanceOf(AreaDownloadError);

    const fresh = await buildV3Pack({
      packId: "or-seaside",
      sequence: 1,
      expires: "2027-08-01T00:00:00Z",
      publisherKey,
    });
    const freshTrust = await buildTrustFixture({ pack: fresh, publisherKey });
    const fetch = createFakeFetch(freshTrust.routes).fetch;
    const caches = new FakeCacheStorage();
    const store = memoryStore();
    const downloads = downloadsFor({
      fetch,
      caches,
      store,
      verifySignature: async () => false,
      rootPin: freshTrust.rootPin,
    });
    await downloads.download({ areaId: "or-seaside", name: "Seaside", dir: "packs/or-seaside/" });

    const trustSession = createTrustSessionCache({
      fetch,
      baseUrl: BASE_URL,
      store,
      rootPin: freshTrust.rootPin,
      expectedOrigin: "https://evacup.test",
      now: NOW,
    });
    const adapter = await createAreaPackAdapter({
      areaId: "or-seaside",
      dir: "packs/or-seaside/",
      downloads,
      verifySignature: async () => false,
      verifyHybrid: async (payload, manifest) => {
        const session = await trustSession();
        const { hybridVerifierFor } = await import("../src/offline/trustSession");
        return hybridVerifierFor(session)(payload, manifest);
      },
      now: "2027-09-01T00:00:00Z",
      baseUrl: BASE_URL,
      store,
    });
    const mapPack = await adapter.getMapPack();
    expect(mapPack.name).toBe("or-seaside");
    expect(mapPack.freshness).toBe("stale");
  });

  it("does not cache a rejected trust session and refreshes expired catalog metadata", async () => {
    const publisherKey = await generateTestHybridKey("pub-f", true);
    const pack = await buildV3Pack({
      packId: "or-seaside",
      sequence: 1,
      expires: "2027-08-01T00:00:00Z",
      publisherKey,
    });
    const trust = await buildTrustFixture({
      pack,
      publisherKey,
      catalogExpires: "2027-03-02T00:00:00Z",
    });
    let failOnce = true;
    const { fetch } = createFakeFetch(trust.routes, {
      onRequest: (url) => {
        if (failOnce && url.endsWith("/trust/catalog.json")) {
          failOnce = false;
          return new Response("nope", { status: 500 });
        }
        return undefined;
      },
    });
    const store = memoryStore();
    let now = NOW;
    const session = createTrustSessionCache({
      fetch,
      baseUrl: BASE_URL,
      store,
      rootPin: trust.rootPin,
      expectedOrigin: "https://evacup.test",
      now: () => now,
    });
    await expect(session()).rejects.toThrow(/Trust metadata fetch failed/);
    await expect(session()).resolves.toMatchObject({ catalog: { version: 1 } });

    now = "2027-03-03T00:00:00Z";
    await expect(session()).rejects.toThrow(/expired/i);
  });

  it("rejects trust metadata whose final response origin is not the pack origin", async () => {
    const publisherKey = await generateTestHybridKey("pub-g", true);
    const pack = await buildV3Pack({
      packId: "or-seaside",
      sequence: 1,
      expires: "2027-08-01T00:00:00Z",
      publisherKey,
    });
    const trust = await buildTrustFixture({ pack, publisherKey });
    const { fetch } = createFakeFetch(trust.routes, {
      onRequest: (url) => {
        if (!url.endsWith("/trust/root/1.json")) return undefined;
        const response = new Response(new Uint8Array(trust.routes.get(url)!), { status: 200 });
        Object.defineProperty(response, "url", { value: "https://evil.example/trust/root/1.json" });
        return response;
      },
    });
    await expect(loadTrustSession({
      fetch,
      baseUrl: BASE_URL,
      store: memoryStore(),
      rootPin: trust.rootPin,
      expectedOrigin: "https://evacup.test",
      now: NOW,
    })).rejects.toThrow(/Trust metadata fetch failed/);
  });

  it("fails explicitly when root rotation discovery hits the limit and another root exists", async () => {
    const publisherKey = await generateTestHybridKey("pub-h", true);
    const pack = await buildV3Pack({
      packId: "or-seaside",
      sequence: 1,
      expires: "2027-08-01T00:00:00Z",
      publisherKey,
    });
    const trust = await buildTrustFixture({ pack, publisherKey });
    const routes = new Map(trust.routes);
    for (let version = 2; version <= ROOT_DISCOVERY_LIMIT + 1; version++) {
      routes.set(new URL("trust/root/" + version + ".json", BASE_URL).href, encodeJson({ version }));
    }
    const { fetch } = createFakeFetch(routes);
    await expect(loadTrustSession({
      fetch,
      baseUrl: BASE_URL,
      store: memoryStore(),
      rootPin: trust.rootPin,
      expectedOrigin: "https://evacup.test",
      now: NOW,
    })).rejects.toThrow(/discovery limit/);
  });

  it("keeps the existing Long Beach v2 pack downloadable and openable without trust metadata", async () => {
    const packDir = path.resolve(here, "../public/packs/long-beach-wa");
    const files: Record<string, Uint8Array> = {};
    const walk = (current: string, prefix: string) => {
      for (const name of readdirSync(current)) {
        const full = path.join(current, name);
        const rel = prefix ? `${prefix}/${name}` : name;
        if (statSync(full).isDirectory()) walk(full, rel);
        else files[rel] = new Uint8Array(readFileSync(full));
      }
    };
    walk(packDir, "");
    const routes = new Map<string, Uint8Array>();
    for (const [filePath, bytes] of Object.entries(files)) {
      routes.set(new URL("packs/long-beach-wa/" + filePath, BASE_URL).href, bytes);
    }
    const { fetch, calls } = createFakeFetch(routes);
    const caches = new FakeCacheStorage();
    const store = memoryStore();
    const verifySignature = createEd25519Verifier(await loadTrustedPackKeys());
    const downloads = createAreaDownloads({
      fetch,
      caches,
      store,
      baseUrl: BASE_URL,
      expectedOrigin: "https://evacup.test",
      verifySignature,
      activeAreaId: () => undefined,
      onActiveRemoved: () => {},
    });
    const downloaded = await downloads.download({
      areaId: "long-beach-wa",
      name: "Long Beach",
      dir: "packs/long-beach-wa/",
      lineage: "long-beach-wa",
    });
    expect(downloaded.packId).toBe("long-beach-wa");
    expect(calls.some((call) => call.url.includes("/trust/"))).toBe(false);

    const adapter = await createAreaPackAdapter({
      areaId: "long-beach-wa",
      dir: "packs/long-beach-wa/",
      downloads,
      verifySignature,
      baseUrl: BASE_URL,
      store,
    });
    const mapPack = await adapter.getMapPack();
    expect(mapPack.name).toBe("long-beach-wa");
    expect(mapPack.freshness).toBe("fresh");
  });
});
