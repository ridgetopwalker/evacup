// @vitest-environment-options { "url": "https://evacup.test/" }
import {
  createPackReader,
  packSignaturePayload,
  type PackManifest,
} from "@evacup/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { memoryStore, type KeyValueStore } from "../src/adapter/storage";
import {
  AreaDownloadError,
  createAreaDownloads,
  DOWNLOADS_STORAGE_KEY,
} from "../src/offline/areaDownloads";
import {
  buildSignedTestPack,
  createFakeFetch,
  encodeJson,
  FakeCacheStorage,
  FakeLockManager,
  generateTestSigningKey,
  mountPackRoutes,
} from "./offline-helpers";

const BASE_URL = "https://evacup.test/";
const originalStorageDescriptor = Object.getOwnPropertyDescriptor(navigator, "storage");
const originalLocksDescriptor = Object.getOwnPropertyDescriptor(navigator, "locks");

function restoreNavigatorProperty(
  prop: "storage" | "locks",
  descriptor: PropertyDescriptor | undefined,
): void {
  if (descriptor) {
    Object.defineProperty(navigator, prop, descriptor);
  } else {
    delete (navigator as unknown as Record<string, unknown>)[prop];
  }
}

function expectDownloadErrorCode(err: unknown, code: AreaDownloadError["code"]): void {
  expect(err).toBeInstanceOf(AreaDownloadError);
  expect((err as AreaDownloadError).code).toBe(code);
  expect((err as AreaDownloadError).message).toBe(code);
}

function deferred<T = void>(): {
  promise: Promise<T>;
  resolve: (value: T | PromiseLike<T>) => void;
  reject: (err: unknown) => void;
} {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("offline downloads round-1 fixes (B2, M2, M3, M4, m1-m8, NITs)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    restoreNavigatorProperty("storage", originalStorageDescriptor);
    restoreNavigatorProperty("locks", originalLocksDescriptor);
    localStorage.clear();
  });

  it("serializes concurrent registry writes: Promise.all downloads, remove(X) during download(Y), and duplicate same-area downloads (B2)", async () => {
    const key = await generateTestSigningKey("k-b2");
    const packA = await buildSignedTestPack({
      packId: "or-alpha",
      region: "Alpha, Oregon",
      builtAt: "2026-06-01T00:00:00Z",
      townName: "Alpha",
      state: "OR",
      countyName: "Clatsop County",
      signingKey: key,
      basemapSize: 32,
    });
    const packB = await buildSignedTestPack({
      packId: "or-beta",
      region: "Beta, Oregon",
      builtAt: "2026-06-02T00:00:00Z",
      townName: "Beta",
      state: "OR",
      countyName: "Clatsop County",
      signingKey: key,
      basemapSize: 48,
    });
    const packY = await buildSignedTestPack({
      packId: "or-gamma",
      region: "Gamma, Oregon",
      builtAt: "2026-06-03T00:00:00Z",
      townName: "Gamma",
      state: "OR",
      countyName: "Clatsop County",
      signingKey: key,
      basemapSize: 64,
    });

    const routes = new Map<string, Uint8Array>();
    mountPackRoutes(routes, BASE_URL, "packs/or-alpha/", packA);
    mountPackRoutes(routes, BASE_URL, "packs/or-beta/", packB);
    mountPackRoutes(routes, BASE_URL, "packs/or-gamma/", packY);

    // 1. Two different areas downloaded concurrently with Promise.all -> both in list().
    const gateA = deferred();
    const gateB = deferred();
    let seenA = false;
    let seenB = false;
    const { fetch: gatedFetch } = createFakeFetch(routes, {
      async onRequest(url) {
        if (url.endsWith("/or-alpha/graph.json")) {
          seenA = true;
          if (seenB) {
            gateA.resolve();
            gateB.resolve();
          }
          await gateA.promise;
        }
        if (url.endsWith("/or-beta/graph.json")) {
          seenB = true;
          if (seenA) {
            gateA.resolve();
            gateB.resolve();
          }
          await gateB.promise;
        }
        return undefined;
      },
    });

    const caches = new FakeCacheStorage();
    const store = memoryStore();
    const downloads = createAreaDownloads({
      fetch: gatedFetch,
      caches,
      store,
      baseUrl: BASE_URL,
      verifySignature: key.verifySignature,
      activeAreaId: () => undefined,
      onActiveRemoved: () => {},
    });

    const [dA, dB] = await Promise.all([
      downloads.download({ areaId: "or-alpha", name: "Alpha", dir: "packs/or-alpha/" }),
      downloads.download({ areaId: "or-beta", name: "Beta", dir: "packs/or-beta/" }),
    ]);

    expect((await downloads.list()).map((e) => e.areaId)).toEqual(["or-alpha", "or-beta"]);
    expect(await downloads.totalBytes()).toBe(dA.bytes + dB.bytes);

    // 2. remove(X) while Y is mid-download -> X must NOT come back when Y commits.
    const yInFlight = deferred();
    const releaseY = deferred();
    const { fetch: yFetch } = createFakeFetch(routes, {
      async onRequest(url) {
        if (url.endsWith("/or-gamma/graph.json")) {
          yInFlight.resolve();
          await releaseY.promise;
        }
        return undefined;
      },
    });
    const downloads2 = createAreaDownloads({
      fetch: yFetch,
      caches,
      store,
      baseUrl: BASE_URL,
      verifySignature: key.verifySignature,
      activeAreaId: () => undefined,
      onActiveRemoved: () => {},
    });

    const yPromise = downloads2.download({
      areaId: "or-gamma",
      name: "Gamma",
      dir: "packs/or-gamma/",
    });
    await yInFlight.promise;
    const removedA = await downloads2.remove("or-alpha");
    expect(removedA).toEqual({ removed: true, wasActive: false });
    releaseY.resolve();
    await yPromise;

    expect((await downloads2.list()).map((e) => e.areaId)).toEqual(["or-beta", "or-gamma"]);
    expect(await downloads2.isDownloaded("or-alpha")).toBe(false);

    // 3. Two simultaneous downloads of the same area -> one entry, one live cache.
    const downloads3 = createAreaDownloads({
      fetch: createFakeFetch(routes).fetch,
      caches,
      store,
      baseUrl: BASE_URL,
      verifySignature: key.verifySignature,
      activeAreaId: () => undefined,
      onActiveRemoved: () => {},
    });
    const [dup1, dup2] = await Promise.all([
      downloads3.download({ areaId: "or-beta", name: "Beta", dir: "packs/or-beta/" }),
      downloads3.download({ areaId: "or-beta", name: "Beta", dir: "packs/or-beta/" }),
    ]);
    expect(dup1.areaId).toBe("or-beta");
    expect(dup2.areaId).toBe("or-beta");
    const finalList = await downloads3.list();
    expect(finalList.filter((e) => e.areaId === "or-beta")).toHaveLength(1);
    const betaCaches = (await caches.keys()).filter((k) => k.startsWith("evacup-area-or-beta__"));
    expect(betaCaches).toHaveLength(1);
  });

  it("uses navigator.locks for cross-tab registry safety and distinct staging caches that cleanup() will not wipe while held (B2, m7, M4)", async () => {
    const fakeLocks = new FakeLockManager();
    Object.defineProperty(navigator, "locks", {
      configurable: true,
      value: fakeLocks,
    });

    const key = await generateTestSigningKey("k-tabs");
    const pack = await buildSignedTestPack({
      packId: "or-seaside",
      region: "Seaside, Oregon",
      builtAt: "2026-06-01T00:00:00Z",
      townName: "Seaside",
      state: "OR",
      countyName: "Clatsop County",
      signingKey: key,
    });
    const routes = new Map<string, Uint8Array>();
    mountPackRoutes(routes, BASE_URL, "packs/or-seaside/", pack);

    const caches = new FakeCacheStorage();
    const store = memoryStore();

    // Simulate another tab holding a live staging cache lock.
    const foreignStaging = "evacup-area-staging__or-seaside__fedcba9876543210";
    const foreignCache = await caches.open(foreignStaging);
    await foreignCache.put("https://evacup.test/packs/or-seaside/zones.json", new Response("{}"));
    const releaseForeignLock = fakeLocks.holdExternal(`evacup-cache-hold:${foreignStaging}`);

    // Simulate two separate tabs (two independent createAreaDownloads instances) downloading
    // the same area concurrently, PLUS a cleanup() running while the foreign staging is held.
    const tab1Paused = deferred();
    const releaseTab1 = deferred();
    const tab1 = createAreaDownloads({
      fetch: createFakeFetch(routes, {
        async onRequest(url) {
          if (url.endsWith("/graph.json")) {
            tab1Paused.resolve();
            await releaseTab1.promise;
          }
          return undefined;
        },
      }).fetch,
      caches,
      store,
      baseUrl: BASE_URL,
      verifySignature: key.verifySignature,
      activeAreaId: () => undefined,
      onActiveRemoved: () => {},
    });
    const tab2 = createAreaDownloads({
      fetch: createFakeFetch(routes).fetch,
      caches,
      store,
      baseUrl: BASE_URL,
      verifySignature: key.verifySignature,
      activeAreaId: () => undefined,
      onActiveRemoved: () => {},
    });

    const tab1Promise = tab1.download({
      areaId: "or-seaside",
      name: "Seaside",
      dir: "packs/or-seaside/",
    });
    await tab1Paused.promise;

    // While tab1 is staging AND foreignStaging is held by another tab, cleanup() skips both!
    const liveStagingKeys = (await caches.keys()).filter((k) =>
      k.startsWith("evacup-area-staging__or-seaside__"),
    );
    expect(liveStagingKeys).toHaveLength(2);

    const cleanupWhileLive = await tab2.cleanup();
    expect(cleanupWhileLive).toEqual({
      removedEntries: 0,
      deletedOrphanCaches: 0,
      deletedStagingCaches: 0,
    });
    expect(await caches.has(foreignStaging)).toBe(true);

    // Tab 2 downloads same area concurrently without wiping tab 1's staging cache.
    const tab2Result = await tab2.download({
      areaId: "or-seaside",
      name: "Seaside",
      dir: "packs/or-seaside/",
    });
    expect(tab2Result.areaId).toBe("or-seaside");

    releaseTab1.resolve();
    const tab1Result = await tab1Promise;
    expect(tab1Result.areaId).toBe("or-seaside");

    // Registry lock was acquired via navigator.locks.
    expect(fakeLocks.requestedNames).toContain("evacup-downloads-registry");
    // Only one entry and one live cache exist; foreignStaging is STILL untouched while held.
    expect(await tab2.list()).toHaveLength(1);
    expect(await caches.has(foreignStaging)).toBe(true);

    // Now the foreign tab "crashes" (releases its lock without deleting staging).
    releaseForeignLock();
    const cleanupAfterCrash = await tab2.cleanup();
    expect(cleanupAfterCrash).toEqual({
      removedEntries: 0,
      deletedOrphanCaches: 0,
      deletedStagingCaches: 1,
    });
    expect(await caches.has(foreignStaging)).toBe(false);
  });

  it("remains atomic across crashes mid-swap (before or after registry flip) and isolates pinned readers (M2)", async () => {
    const key = await generateTestSigningKey("k-crash");
    const v1 = await buildSignedTestPack({
      packId: "or-seaside",
      region: "Seaside, Oregon",
      builtAt: "2026-06-01T00:00:00Z",
      townName: "Seaside V1",
      state: "OR",
      countyName: "Clatsop County",
      signingKey: key,
      basemapSize: 32,
    });
    const v2 = await buildSignedTestPack({
      packId: "or-seaside",
      region: "Seaside, Oregon",
      builtAt: "2026-07-01T00:00:00Z",
      townName: "Seaside V2",
      state: "OR",
      countyName: "Clatsop County",
      signingKey: key,
      basemapSize: 64,
    });

    const routes = new Map<string, Uint8Array>();
    mountPackRoutes(routes, BASE_URL, "packs/or-seaside/", v1);
    const caches = new FakeCacheStorage();
    const store = memoryStore();

    const downloads = createAreaDownloads({
      fetch: createFakeFetch(routes).fetch,
      caches,
      store,
      baseUrl: BASE_URL,
      verifySignature: key.verifySignature,
      activeAreaId: () => undefined,
      onActiveRemoved: () => {},
    });

    const savedV1 = await downloads.download({
      areaId: "or-seaside",
      name: "Seaside",
      dir: "packs/or-seaside/",
    });
    const v1CacheName = (await caches.keys())[0];

    // Pin a reader to v1 before any update/crash.
    const pinnedV1Source = downloads.packSource("or-seaside")!;
    const pinnedV1Reader = createPackReader(pinnedV1Source, {
      verifySignature: key.verifySignature,
      allowUnsigned: false,
    });

    // Crash window A: tab killed mid-copy into a new v2 cache BEFORE registry flips.
    // Partial v2 cache + leftover staging cache sit on disk; registry still points to v1.
    const partialV2Name = "evacup-area-or-seaside__0000000000000002";
    const partialV2 = await caches.open(partialV2Name);
    await partialV2.put(
      "https://evacup.test/packs/or-seaside/manifest.json",
      new Response(new Uint8Array(v2.files["manifest.json"]), { status: 200 }),
    );
    await partialV2.put(
      "https://evacup.test/packs/or-seaside/zones.json",
      new Response(new Uint8Array(v2.files["zones.json"]), { status: 200 }),
    );
    const leftoverStaging = "evacup-area-staging__or-seaside__0000000000000003";
    const stagingCache = await caches.open(leftoverStaging);
    await stagingCache.put(
      "https://evacup.test/packs/or-seaside/graph.json",
      new Response(new Uint8Array(v2.files["graph.json"]), { status: 200 }),
    );

    // Fresh instance after reload: BEFORE cleanup, packSource still reads 100% v1 (no mix).
    const reloaded = createAreaDownloads({
      fetch: createFakeFetch(routes).fetch,
      caches,
      store,
      baseUrl: BASE_URL,
      verifySignature: key.verifySignature,
      activeAreaId: () => undefined,
      onActiveRemoved: () => {},
    });
    const r1 = createPackReader(reloaded.packSource("or-seaside")!, {
      verifySignature: key.verifySignature,
      allowUnsigned: false,
    });
    const m1 = await r1.readManifest();
    expect(m1.builtAt).toBe("2026-06-01T00:00:00Z");
    await expect(r1.verifyFiles(m1)).resolves.toEqual({ ok: true });
    expect((await r1.loadAreaNames())?.places[0]?.name).toBe("Seaside V1");

    // list() runs lazy cleanup -> deletes partial v2 orphan + leftover staging, keeps v1 intact.
    await expect(reloaded.list()).resolves.toEqual([savedV1]);
    expect(await caches.keys()).toEqual([v1CacheName]);

    // Crash window B: upgrade to v2 succeeds, simulate old v1 cache left behind after registry flip.
    routes.clear();
    mountPackRoutes(routes, BASE_URL, "packs/or-seaside/", v2);
    // Keep pinnedV1Reader working until old cache is cleaned up: pause during download to check reader isolation.
    const commitGate = deferred();
    const copyStarted = deferred();
    const cachesWithHook = new FakeCacheStorage(async (cacheName, url) => {
      if (
        cacheName.startsWith("evacup-area-or-seaside__") &&
        cacheName !== v1CacheName &&
        url.endsWith("/zones.json")
      ) {
        copyStarted.resolve();
        await commitGate.promise;
      }
    });
    // Copy v1 into cachesWithHook for this isolation check.
    const v1Copy = await cachesWithHook.open(v1CacheName);
    for (const url of caches.peek(v1CacheName)!.storedUrls()) {
      const hit = await caches.peek(v1CacheName)!.match(url);
      if (hit) await v1Copy.put(url, hit);
    }
    const isoDownloads = createAreaDownloads({
      fetch: createFakeFetch(routes).fetch,
      caches: cachesWithHook,
      store,
      baseUrl: BASE_URL,
      verifySignature: key.verifySignature,
      activeAreaId: () => undefined,
      onActiveRemoved: () => {},
    });
    const pinnedIsoReader = createPackReader(isoDownloads.packSource("or-seaside")!, {
      verifySignature: key.verifySignature,
      allowUnsigned: false,
    });
    const updatePromise = isoDownloads.download({
      areaId: "or-seaside",
      name: "Seaside",
      dir: "packs/or-seaside/",
    });
    await copyStarted.promise;
    // Mid-swap: pinned v1 reader still sees pure, unmixed v1!
    const midManifest = await pinnedIsoReader.readManifest();
    expect(midManifest.builtAt).toBe("2026-06-01T00:00:00Z");
    await expect(pinnedIsoReader.verifyFiles(midManifest)).resolves.toEqual({ ok: true });
    commitGate.resolve();
    const savedV2 = await updatePromise;
    expect(savedV2.builtAt).toBe("2026-07-01T00:00:00Z");

    // Re-create an orphaned old v1 cache to simulate crash right after registry flip before delete.
    await cachesWithHook.open(v1CacheName);
    const cleanupPostFlip = await isoDownloads.cleanup();
    expect(cleanupPostFlip).toEqual({
      removedEntries: 0,
      deletedOrphanCaches: 1,
      deletedStagingCaches: 0,
    });
    expect(await cachesWithHook.has(v1CacheName)).toBe(false);

    // Pinned v1 reader from the first store (still intact) also verified clean.
    expect((await pinnedV1Reader.readManifest()).builtAt).toBe("2026-06-01T00:00:00Z");
  });

  it("rejects a validly signed pack whose manifest.packId does not match area.areaId (M3)", async () => {
    const key = await generateTestSigningKey("k-m3");
    const otherPack = await buildSignedTestPack({
      packId: "or-cannon",
      region: "Cannon Beach, Oregon",
      builtAt: "2026-06-01T00:00:00Z",
      townName: "Cannon Beach",
      state: "OR",
      countyName: "Clatsop County",
      signingKey: key,
    });

    const routes = new Map<string, Uint8Array>();
    // Host Cannon Beach's validly signed pack under Seaside's directory.
    mountPackRoutes(routes, BASE_URL, "packs/or-seaside/", otherPack);

    const caches = new FakeCacheStorage();
    const downloads = createAreaDownloads({
      fetch: createFakeFetch(routes).fetch,
      caches,
      store: memoryStore(),
      baseUrl: BASE_URL,
      verifySignature: key.verifySignature,
      activeAreaId: () => undefined,
      onActiveRemoved: () => {},
    });

    let caught: unknown;
    try {
      await downloads.download({
        areaId: "or-seaside",
        name: "Seaside",
        dir: "packs/or-seaside/",
      });
    } catch (err) {
      caught = err;
    }
    expectDownloadErrorCode(caught, "verification");
    await expect(downloads.list()).resolves.toEqual([]);
    expect(await caches.keys()).toEqual([]);
  });

  it("cleans up orphans/staging, reconciles missing caches truthfully, removes staging-only areas, and surfaces delete failures (M4)", async () => {
    const key = await generateTestSigningKey("k-m4");
    const pack = await buildSignedTestPack({
      packId: "or-seaside",
      region: "Seaside, Oregon",
      builtAt: "2026-06-01T00:00:00Z",
      townName: "Seaside",
      state: "OR",
      countyName: "Clatsop County",
      signingKey: key,
    });
    const routes = new Map<string, Uint8Array>();
    mountPackRoutes(routes, BASE_URL, "packs/or-seaside/", pack);

    const caches = new FakeCacheStorage();
    const store = memoryStore();
    const downloads = createAreaDownloads({
      fetch: createFakeFetch(routes).fetch,
      caches,
      store,
      baseUrl: BASE_URL,
      verifySignature: key.verifySignature,
      activeAreaId: () => undefined,
      onActiveRemoved: () => {},
    });

    await downloads.download({
      areaId: "or-seaside",
      name: "Seaside",
      dir: "packs/or-seaside/",
    });
    const liveCache = (await caches.keys())[0];

    // Seed orphans, leftover staging (both new & legacy), and non-area caches.
    await caches.open("evacup-area-staging__or-ghost__1234567890abcdef");
    await caches.open("evacup-area-staging-or-legacy");
    await caches.open("evacup-area-or-orphan__abcdef1234567890");
    await caches.open("evacup-shell-dev");
    await caches.open("third-party-cache");

    // 1. remove() on a staging-only area (not in registry) deletes its staging cache and returns removed:true.
    const removedStaging = await downloads.remove("or-ghost");
    expect(removedStaging).toEqual({ removed: true, wasActive: false });
    expect(await caches.has("evacup-area-staging__or-ghost__1234567890abcdef")).toBe(false);

    // 2. cleanup() removes remaining leftover staging and orphan area caches, leaving live + shell + third-party untouched.
    const cleanupRes = await downloads.cleanup();
    expect(cleanupRes).toEqual({
      removedEntries: 0,
      deletedOrphanCaches: 1,
      deletedStagingCaches: 1,
    });
    expect((await caches.keys()).sort()).toEqual([
      liveCache,
      "evacup-shell-dev",
      "third-party-cache",
    ]);

    // 3. External cache eviction (e.g. Chrome "clear cached images and files") -> list() and totalBytes() reconcile!
    await caches.delete(liveCache);
    await expect(downloads.isDownloaded("or-seaside")).resolves.toBe(false);
    await expect(downloads.list()).resolves.toEqual([]);
    await expect(downloads.totalBytes()).resolves.toBe(0);
    expect(JSON.parse(store.get(DOWNLOADS_STORAGE_KEY) ?? "[]")).toEqual([]);

    // 4. Truthful delete failure: when caches.delete throws or returns false while cache remains -> AreaDownloadError("storage").
    let rejectDelete = false;
    let returnFalseDelete = false;
    const flakyCaches = new FakeCacheStorage({
      onDelete(cacheName) {
        if (rejectDelete && cacheName.startsWith("evacup-area-or-seaside__")) {
          throw new DOMException("Storage unavailable", "InvalidStateError");
        }
        if (returnFalseDelete && cacheName.startsWith("evacup-area-or-seaside__")) {
          return false;
        }
        return undefined;
      },
    });
    const flakyStore = memoryStore();
    const flakyDownloads = createAreaDownloads({
      fetch: createFakeFetch(routes).fetch,
      caches: flakyCaches,
      store: flakyStore,
      baseUrl: BASE_URL,
      verifySignature: key.verifySignature,
      activeAreaId: () => undefined,
      onActiveRemoved: () => {},
    });
    await flakyDownloads.download({
      areaId: "or-seaside",
      name: "Seaside",
      dir: "packs/or-seaside/",
    });

    rejectDelete = true;
    let err: unknown;
    try {
      await flakyDownloads.remove("or-seaside");
    } catch (e) {
      err = e;
    }
    expectDownloadErrorCode(err, "storage");
    // Registry entry is preserved because cache was not deleted.
    expect(await flakyDownloads.list()).toHaveLength(1);

    rejectDelete = false;
    returnFalseDelete = true;
    err = undefined;
    try {
      await flakyDownloads.remove("or-seaside");
    } catch (e) {
      err = e;
    }
    expectDownloadErrorCode(err, "storage");
    expect(await flakyDownloads.list()).toHaveLength(1);
  });

  it("rejects staging-* areaIds (m1) and cross-origin baseUrl against page origin or expectedOrigin (m2)", async () => {
    const key = await generateTestSigningKey("k-m1-m2");
    const routes = new Map<string, Uint8Array>();
    const { fetch: fakeFetch, calls } = createFakeFetch(routes);

    const downloads = createAreaDownloads({
      fetch: fakeFetch,
      caches: new FakeCacheStorage(),
      store: memoryStore(),
      baseUrl: BASE_URL,
      verifySignature: key.verifySignature,
      activeAreaId: () => undefined,
      onActiveRemoved: () => {},
    });

    // m1: areaId starting with "staging-" must be rejected.
    let err: unknown;
    try {
      await downloads.download({
        areaId: "staging-foo",
        name: "Staging Collision",
        dir: "packs/staging-foo/",
      });
    } catch (e) {
      err = e;
    }
    expectDownloadErrorCode(err, "invalid-area");
    await expect(downloads.isDownloaded("staging-foo")).resolves.toBe(false);
    await expect(downloads.remove("staging-foo")).resolves.toEqual({
      removed: false,
      wasActive: false,
    });
    expect(downloads.packSource("staging-foo")).toBeUndefined();

    err = undefined;
    try {
      await downloads.download({
        areaId: "staging",
        name: "Staging Bare",
        dir: "packs/staging/",
      });
    } catch (e) {
      err = e;
    }
    expectDownloadErrorCode(err, "invalid-area");
    await expect(downloads.isDownloaded("staging")).resolves.toBe(false);
    await expect(downloads.remove("staging")).resolves.toEqual({
      removed: false,
      wasActive: false,
    });
    expect(downloads.packSource("staging")).toBeUndefined();

    // m2: real cross-origin https:// baseUrl rejected against globalThis.location.origin ("https://evacup.test").
    const crossOriginDownloads = createAreaDownloads({
      fetch: fakeFetch,
      caches: new FakeCacheStorage(),
      store: memoryStore(),
      baseUrl: "https://cdn.other/",
      verifySignature: key.verifySignature,
      activeAreaId: () => undefined,
      onActiveRemoved: () => {},
    });
    err = undefined;
    try {
      await crossOriginDownloads.download({
        areaId: "or-a",
        name: "A",
        dir: "packs/or-a/",
      });
    } catch (e) {
      err = e;
    }
    expectDownloadErrorCode(err, "invalid-area");

    // m2: explicit expectedOrigin mismatch also rejected.
    const mismatchOriginDownloads = createAreaDownloads({
      fetch: fakeFetch,
      caches: new FakeCacheStorage(),
      store: memoryStore(),
      baseUrl: "https://evacup.test/",
      expectedOrigin: "https://evacup.app",
      verifySignature: key.verifySignature,
      activeAreaId: () => undefined,
      onActiveRemoved: () => {},
    });
    err = undefined;
    try {
      await mismatchOriginDownloads.download({
        areaId: "or-a",
        name: "A",
        dir: "packs/or-a/",
      });
    } catch (e) {
      err = e;
    }
    expectDownloadErrorCode(err, "invalid-area");
    expect(calls).toHaveLength(0);
  });

  it("wraps storage/registry errors in AreaDownloadError('storage') and isolates throwing callbacks (m3, NIT 3)", async () => {
    const key = await generateTestSigningKey("k-m3-err");
    const pack = await buildSignedTestPack({
      packId: "or-seaside",
      region: "Seaside, Oregon",
      builtAt: "2026-06-01T00:00:00Z",
      townName: "Seaside",
      state: "OR",
      countyName: "Clatsop County",
      signingKey: key,
    });
    const routes = new Map<string, Uint8Array>();
    mountPackRoutes(routes, BASE_URL, "packs/or-seaside/", pack);

    // 1. Non-quota cache.put error -> AreaDownloadError("storage").
    const putErrDownloads = createAreaDownloads({
      fetch: createFakeFetch(routes).fetch,
      caches: new FakeCacheStorage({
        onPut(_cacheName, url) {
          if (url.endsWith("/graph.json")) {
            throw new DOMException("Security policy blocked cache", "SecurityError");
          }
        },
      }),
      store: memoryStore(),
      baseUrl: BASE_URL,
      verifySignature: key.verifySignature,
      activeAreaId: () => undefined,
      onActiveRemoved: () => {},
    });
    let caught: unknown;
    try {
      await putErrDownloads.download({
        areaId: "or-seaside",
        name: "Seaside",
        dir: "packs/or-seaside/",
      });
    } catch (e) {
      caught = e;
    }
    expectDownloadErrorCode(caught, "storage");

    // 2. caches.open error -> AreaDownloadError("storage").
    const openErrDownloads = createAreaDownloads({
      fetch: createFakeFetch(routes).fetch,
      caches: new FakeCacheStorage({
        onOpen() {
          throw new TypeError("CacheStorage disabled");
        },
      }),
      store: memoryStore(),
      baseUrl: BASE_URL,
      verifySignature: key.verifySignature,
      activeAreaId: () => undefined,
      onActiveRemoved: () => {},
    });
    caught = undefined;
    try {
      await openErrDownloads.download({
        areaId: "or-seaside",
        name: "Seaside",
        dir: "packs/or-seaside/",
      });
    } catch (e) {
      caught = e;
    }
    expectDownloadErrorCode(caught, "storage");

    // 3. Throwing onProgress does not fail the download or leak a raw exception.
    const backingStore = memoryStore();
    let failRegistryWrites = false;
    const flakyStore: KeyValueStore = {
      get: (k) => backingStore.get(k),
      set: (k, v) => {
        if (failRegistryWrites) throw new Error("disk read-only");
        backingStore.set(k, v);
      },
    };
    const caches = new FakeCacheStorage();
    const downloads = createAreaDownloads({
      fetch: createFakeFetch(routes).fetch,
      caches,
      store: flakyStore,
      baseUrl: BASE_URL,
      verifySignature: key.verifySignature,
      activeAreaId: () => "or-seaside",
      onActiveRemoved: () => {
        throw new Error("router callback failed");
      },
    });
    const saved = await downloads.download(
      { areaId: "or-seaside", name: "Seaside", dir: "packs/or-seaside/" },
      {
        onProgress() {
          throw new Error("UI progress bug");
        },
      },
    );
    expect(saved.areaId).toBe("or-seaside");

    // 4. writeDownloadRegistry failing inside remove() -> AreaDownloadError("storage").
    failRegistryWrites = true;
    caught = undefined;
    try {
      await downloads.remove("or-seaside");
    } catch (e) {
      caught = e;
    }
    expectDownloadErrorCode(caught, "storage");

    // 5. Re-download and remove with throwing onActiveRemoved -> remove() still resolves { removed: true, wasActive: true } (NIT 3).
    failRegistryWrites = false;
    await downloads.download({
      areaId: "or-seaside",
      name: "Seaside",
      dir: "packs/or-seaside/",
    });
    await expect(downloads.remove("or-seaside")).resolves.toEqual({
      removed: true,
      wasActive: true,
    });
  });

  it("aborts an in-flight download immediately when remove() is called for the same area (m4)", async () => {
    const key = await generateTestSigningKey("k-m4-abort");
    const pack = await buildSignedTestPack({
      packId: "or-seaside",
      region: "Seaside, Oregon",
      builtAt: "2026-06-01T00:00:00Z",
      townName: "Seaside",
      state: "OR",
      countyName: "Clatsop County",
      signingKey: key,
    });
    const routes = new Map<string, Uint8Array>();
    mountPackRoutes(routes, BASE_URL, "packs/or-seaside/", pack);

    const fetchStalled = deferred();
    const { fetch: stallingFetch } = createFakeFetch(routes, {
      onRequest(url, init) {
        if (url.endsWith("/graph.json")) {
          fetchStalled.resolve();
          return new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener(
              "abort",
              () => reject(new DOMException("Aborted by remove", "AbortError")),
              { once: true },
            );
          });
        }
        return undefined;
      },
    });

    const caches = new FakeCacheStorage();
    const downloads = createAreaDownloads({
      fetch: stallingFetch,
      caches,
      store: memoryStore(),
      baseUrl: BASE_URL,
      verifySignature: key.verifySignature,
      activeAreaId: () => undefined,
      onActiveRemoved: () => {},
    });

    const downloadPromise = downloads.download({
      areaId: "or-seaside",
      name: "Seaside",
      dir: "packs/or-seaside/",
    });
    await fetchStalled.promise;

    // remove() immediately aborts the stalled download instead of hanging behind it.
    const [dlOutcome, removeRes] = await Promise.all([
      downloadPromise.then(
        () => ({ ok: true as const }),
        (err) => ({ ok: false as const, err }),
      ),
      downloads.remove("or-seaside"),
    ]);

    expect(dlOutcome.ok).toBe(false);
    if (!dlOutcome.ok) {
      expectDownloadErrorCode(dlOutcome.err, "aborted");
    }
    expect(removeRes).toEqual({ removed: false, wasActive: false });
    expect(await caches.keys()).toEqual([]);
  });

  it("ignores non-JSON unlisted attribution.json (m5) and does not double-count listed attribution.json (m8)", async () => {
    const key = await generateTestSigningKey("k-attr-checks");

    // 1. Unlisted attribution.json returning 200 text/html SPA fallback -> ignored.
    const packNoAttr = await buildSignedTestPack({
      packId: "or-spa",
      region: "Seaside, Oregon",
      builtAt: "2026-06-01T00:00:00Z",
      townName: "Seaside",
      state: "OR",
      countyName: "Clatsop County",
      signingKey: key,
      basemapSize: 32,
    });
    const routesHtml = new Map<string, Uint8Array>();
    mountPackRoutes(routesHtml, BASE_URL, "packs/or-spa/", packNoAttr);
    const { fetch: spaFetch } = createFakeFetch(routesHtml, {
      onRequest(url) {
        if (url.endsWith("/attribution.json")) {
          return new Response("<!doctype html><html><body>SPA</body></html>", {
            status: 200,
            headers: { "content-type": "text/html; charset=utf-8" },
          });
        }
        return undefined;
      },
    });
    const cachesHtml = new FakeCacheStorage();
    const downloadsHtml = createAreaDownloads({
      fetch: spaFetch,
      caches: cachesHtml,
      store: memoryStore(),
      baseUrl: BASE_URL,
      verifySignature: key.verifySignature,
      activeAreaId: () => undefined,
      onActiveRemoved: () => {},
    });
    const savedSpa = await downloadsHtml.download({
      areaId: "or-spa",
      name: "Seaside",
      dir: "packs/or-spa/",
    });
    expect(savedSpa.files).toBe(6);
    const spaCacheName = (await cachesHtml.keys())[0];
    expect(cachesHtml.peek(spaCacheName)?.storedUrls()).not.toContain(
      "https://evacup.test/packs/or-spa/attribution.json",
    );

    // 2. Listed attribution.json -> counted exactly once in files and bytes.
    const packListedAttr = await buildSignedTestPack({
      packId: "or-listed",
      region: "Seaside, Oregon",
      builtAt: "2026-06-01T00:00:00Z",
      townName: "Seaside",
      state: "OR",
      countyName: "Clatsop County",
      signingKey: key,
      basemapSize: 32,
      attributionJson: { license: "Apache-2.0", credit: "Test Agency" },
      listAttribution: true,
    });
    const routesListed = new Map<string, Uint8Array>();
    mountPackRoutes(routesListed, BASE_URL, "packs/or-listed/", packListedAttr);
    const cachesListed = new FakeCacheStorage();
    const downloadsListed = createAreaDownloads({
      fetch: createFakeFetch(routesListed).fetch,
      caches: cachesListed,
      store: memoryStore(),
      baseUrl: BASE_URL,
      verifySignature: key.verifySignature,
      activeAreaId: () => undefined,
      onActiveRemoved: () => {},
    });
    const savedListed = await downloadsListed.download({
      areaId: "or-listed",
      name: "Seaside",
      dir: "packs/or-listed/",
    });
    // 6 listed files (zones, safe-points, graph, area-names, basemap, attribution) + manifest.json = 7.
    expect(savedListed.files).toBe(7);
    const listedCacheName = (await cachesListed.keys())[0];
    expect(cachesListed.peek(listedCacheName)?.storedUrls()).toHaveLength(7);
  });

  it("streams multi-chunk responses with sub-file progress (m6) and aborts cleanly mid-body and between verification and swap (m8)", async () => {
    const key = await generateTestSigningKey("k-stream");
    const pack = await buildSignedTestPack({
      packId: "or-stream",
      region: "Seaside, Oregon",
      builtAt: "2026-06-01T00:00:00Z",
      townName: "Seaside",
      state: "OR",
      countyName: "Clatsop County",
      signingKey: key,
      basemapSize: 90,
    });
    const routes = new Map<string, Uint8Array>();
    mountPackRoutes(routes, BASE_URL, "packs/or-stream/", pack);

    // 1. Multi-chunk basemap.pmtiles emits intermediate sub-file progress updates.
    const basemapBytes = pack.files["basemap.pmtiles"];
    const { fetch: chunkedFetch } = createFakeFetch(routes, {
      onRequest(url) {
        if (url.endsWith("/basemap.pmtiles")) {
          const stream = new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(basemapBytes.slice(0, 30));
              controller.enqueue(basemapBytes.slice(30, 60));
              controller.enqueue(basemapBytes.slice(60, 90));
              controller.close();
            },
          });
          return new Response(stream, {
            status: 200,
            headers: { "content-type": "application/octet-stream" },
          });
        }
        return undefined;
      },
    });

    const progress: [number, number][] = [];
    const downloads = createAreaDownloads({
      fetch: chunkedFetch,
      caches: new FakeCacheStorage(),
      store: memoryStore(),
      baseUrl: BASE_URL,
      verifySignature: key.verifySignature,
      activeAreaId: () => undefined,
      onActiveRemoved: () => {},
    });
    const saved = await downloads.download(
      { areaId: "or-stream", name: "Seaside", dir: "packs/or-stream/" },
      {
        onProgress(done, total) {
          progress.push([done, total]);
        },
      },
    );
    // 1 initial (manifest) + 4 single-chunk files + 3 basemap chunks = 8 monotonic updates.
    expect(progress).toHaveLength(8);
    expect(progress[5][0]).toBe(saved.bytes - 60);
    expect(progress[6][0]).toBe(saved.bytes - 30);
    expect(progress[7]).toEqual([saved.bytes, saved.bytes]);

    // 2. Abort while reading a response body stream -> AreaDownloadError("aborted"), staging cleaned up.
    const bodyAbortCtrl = new AbortController();
    const { fetch: abortMidBodyFetch } = createFakeFetch(routes, {
      onRequest(url) {
        if (url.endsWith("/basemap.pmtiles")) {
          let pulled = 0;
          const stream = new ReadableStream<Uint8Array>({
            pull(controller) {
              pulled += 1;
              if (pulled === 1) {
                controller.enqueue(basemapBytes.slice(0, 30));
                return;
              }
              bodyAbortCtrl.abort();
              return new Promise<void>(() => {});
            },
          });
          return new Response(stream, { status: 200 });
        }
        return undefined;
      },
    });
    const bodyAbortCaches = new FakeCacheStorage();
    const bodyAbortDownloads = createAreaDownloads({
      fetch: abortMidBodyFetch,
      caches: bodyAbortCaches,
      store: memoryStore(),
      baseUrl: BASE_URL,
      verifySignature: key.verifySignature,
      activeAreaId: () => undefined,
      onActiveRemoved: () => {},
    });
    let err: unknown;
    try {
      await bodyAbortDownloads.download(
        { areaId: "or-stream", name: "Seaside", dir: "packs/or-stream/" },
        { signal: bodyAbortCtrl.signal },
      );
    } catch (e) {
      err = e;
    }
    expectDownloadErrorCode(err, "aborted");
    expect(await bodyAbortCaches.keys()).toEqual([]);

    // 3. Abort between verification and swap (right as live cache opens) -> AreaDownloadError("aborted"), nothing committed.
    const swapAbortCtrl = new AbortController();
    const swapAbortCaches = new FakeCacheStorage({
      onOpen(cacheName) {
        if (cacheName.startsWith("evacup-area-or-stream__")) {
          swapAbortCtrl.abort();
        }
      },
    });
    const swapAbortDownloads = createAreaDownloads({
      fetch: createFakeFetch(routes).fetch,
      caches: swapAbortCaches,
      store: memoryStore(),
      baseUrl: BASE_URL,
      verifySignature: key.verifySignature,
      activeAreaId: () => undefined,
      onActiveRemoved: () => {},
    });
    err = undefined;
    try {
      await swapAbortDownloads.download(
        { areaId: "or-stream", name: "Seaside", dir: "packs/or-stream/" },
        { signal: swapAbortCtrl.signal },
      );
    } catch (e) {
      err = e;
    }
    expectDownloadErrorCode(err, "aborted");
    expect(await swapAbortCaches.keys()).toEqual([]);
    await expect(swapAbortDownloads.list()).resolves.toEqual([]);
  });

  it("rejects duplicate paths in manifest.files (NIT 4) and ignores malformed builtAt in stored registry (NIT 1)", async () => {
    const key = await generateTestSigningKey("k-nits");
    const basePack = await buildSignedTestPack({
      packId: "or-dup",
      region: "Seaside, Oregon",
      builtAt: "2026-06-01T00:00:00Z",
      townName: "Seaside",
      state: "OR",
      countyName: "Clatsop County",
      signingKey: key,
    });

    // Duplicate the first file entry in manifest.files and sign it.
    const dupUnsigned: PackManifest = {
      ...basePack.manifest,
      files: [...basePack.manifest.files, basePack.manifest.files[0]],
      signature: { ...basePack.manifest.signature, value: "" },
    };
    const sig = new Uint8Array(
      await crypto.subtle.sign(
        "Ed25519",
        key.keyPair.privateKey,
        Uint8Array.from(packSignaturePayload(dupUnsigned)),
      ),
    );
    const dupManifest: PackManifest = {
      ...dupUnsigned,
      signature: {
        ...dupUnsigned.signature,
        value: btoa(String.fromCharCode(...sig)),
      },
    };
    const routes = new Map<string, Uint8Array>();
    mountPackRoutes(routes, BASE_URL, "packs/or-dup/", {
      ...basePack,
      manifest: dupManifest,
      files: { ...basePack.files, "manifest.json": encodeJson(dupManifest) },
    });

    const caches = new FakeCacheStorage();
    const downloads = createAreaDownloads({
      fetch: createFakeFetch(routes).fetch,
      caches,
      store: memoryStore(),
      baseUrl: BASE_URL,
      verifySignature: key.verifySignature,
      activeAreaId: () => undefined,
      onActiveRemoved: () => {},
    });
    let err: unknown;
    try {
      await downloads.download({ areaId: "or-dup", name: "Seaside", dir: "packs/or-dup/" });
    } catch (e) {
      err = e;
    }
    expectDownloadErrorCode(err, "verification");
    expect(await caches.keys()).toEqual([]);

    // NIT 1: malformed builtAt in stored registry is rejected by registry parser.
    const badStore = memoryStore();
    badStore.set(
      DOWNLOADS_STORAGE_KEY,
      JSON.stringify([
        {
          areaId: "or-dup",
          name: "Seaside",
          packId: "or-dup",
          builtAt: "not-a-date",
          bytes: 100,
          files: 6,
          cacheName: "evacup-area-or-dup__0123456789abcdef",
        },
      ]),
    );
    const badCaches = new FakeCacheStorage();
    await badCaches.open("evacup-area-or-dup__0123456789abcdef");
    const badDownloads = createAreaDownloads({
      fetch: createFakeFetch(routes).fetch,
      caches: badCaches,
      store: badStore,
      baseUrl: BASE_URL,
      verifySignature: key.verifySignature,
      activeAreaId: () => undefined,
      onActiveRemoved: () => {},
    });
    await expect(badDownloads.list()).resolves.toEqual([]);
    // Orphan cache left by invalid entry is also cleaned up.
    expect(await badCaches.keys()).toEqual([]);
  });

  it("preserves live caches when registry is corrupt/unreadable (N3) and supports unbound totalBytes (N6)", async () => {
    const key = await generateTestSigningKey("k-n3-n6");
    const pack = await buildSignedTestPack({
      packId: "or-keep",
      region: "Keep, Oregon",
      builtAt: "2026-06-01T00:00:00Z",
      townName: "Keep",
      state: "OR",
      countyName: "Clatsop County",
      signingKey: key,
    });
    const routes = new Map<string, Uint8Array>();
    mountPackRoutes(routes, BASE_URL, "packs/or-keep/", pack);

    const caches = new FakeCacheStorage();
    const store = memoryStore();
    const downloads = createAreaDownloads({
      fetch: createFakeFetch(routes).fetch,
      caches,
      store,
      baseUrl: BASE_URL,
      verifySignature: key.verifySignature,
      activeAreaId: () => undefined,
      onActiveRemoved: () => {},
    });

    const saved = await downloads.download({
      areaId: "or-keep",
      name: "Keep",
      dir: "packs/or-keep/",
    });
    const { totalBytes } = downloads;
    await expect(totalBytes()).resolves.toBe(saved.bytes);

    const liveKeys = await caches.keys();
    expect(liveKeys).toHaveLength(1);

    await caches.open("evacup-area-future__v9__extra");
    store.set(DOWNLOADS_STORAGE_KEY, "{not-valid-json");
    const corruptCleanup = await downloads.cleanup();
    expect(corruptCleanup.deletedOrphanCaches).toBe(0);
    expect(await caches.has(liveKeys[0]!)).toBe(true);
    expect(await caches.has("evacup-area-future__v9__extra")).toBe(true);

    const throwingStore: KeyValueStore = {
      get: () => {
        throw new Error("storage blocked");
      },
      set: () => {},
    };
    const unreadableDownloads = createAreaDownloads({
      fetch: createFakeFetch(routes).fetch,
      caches,
      store: throwingStore,
      baseUrl: BASE_URL,
      verifySignature: key.verifySignature,
      activeAreaId: () => undefined,
      onActiveRemoved: () => {},
    });
    const unreadableCleanup = await unreadableDownloads.cleanup();
    expect(unreadableCleanup.deletedOrphanCaches).toBe(0);
    expect(await caches.has(liveKeys[0]!)).toBe(true);
  });
});
