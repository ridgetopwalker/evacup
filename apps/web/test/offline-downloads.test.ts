// @vitest-environment-options { "url": "https://evacup.test/" }
import { createPackReader, PackSignatureError } from "@evacup/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { memoryStore } from "../src/adapter/storage";
import { AREA_STORAGE_KEY } from "../src/area/areaState";
import {
  AreaDownloadError,
  createAreaDownloads,
  DOWNLOADS_STORAGE_KEY,
  type DownloadableArea,
} from "../src/offline/areaDownloads";
import {
  buildSignedTestPack,
  createFakeFetch,
  FakeCacheStorage,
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

function expectVersionedAreaCache(cacheName: string, areaId: string): void {
  expect(cacheName).toMatch(new RegExp(`^evacup-area-${areaId}__[0-9a-f]{16}$`));
}

async function findAreaCacheName(caches: FakeCacheStorage, areaId: string): Promise<string> {
  const matches = (await caches.keys()).filter((k) =>
    k.startsWith(`evacup-area-${areaId}__`),
  );
  expect(matches).toHaveLength(1);
  expectVersionedAreaCache(matches[0], areaId);
  return matches[0];
}

function expectDownloadErrorCode(err: unknown, code: AreaDownloadError["code"]): void {
  expect(err).toBeInstanceOf(AreaDownloadError);
  expect((err as AreaDownloadError).code).toBe(code);
  expect((err as AreaDownloadError).message).toBe(code);
}

describe("offline multi-area downloads (A3)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    restoreNavigatorProperty("storage", originalStorageDescriptor);
    restoreNavigatorProperty("locks", originalLocksDescriptor);
    localStorage.clear();
  });

  it("downloads two areas, sorts list() by name with literal bytes/files, sums totalBytes, and keys caches by same-origin URL", async () => {
    const key = await generateTestSigningKey("k-1");
    const seasidePack = await buildSignedTestPack({
      packId: "or-seaside",
      region: "Seaside, Oregon",
      builtAt: "2026-06-01T00:00:00Z",
      townName: "Seaside",
      state: "OR",
      countyName: "Clatsop County",
      signingKey: key,
      basemapSize: 64,
    });
    const cannonPack = await buildSignedTestPack({
      packId: "or-cannon",
      region: "Cannon Beach, Oregon",
      builtAt: "2026-06-02T00:00:00Z",
      townName: "Cannon Beach",
      state: "OR",
      countyName: "Clatsop County",
      signingKey: key,
      basemapSize: 128,
    });

    const routes = new Map<string, Uint8Array>();
    mountPackRoutes(routes, BASE_URL, "packs/or-seaside/", seasidePack);
    mountPackRoutes(routes, BASE_URL, "packs/or-cannon/", cannonPack);

    const caches = new FakeCacheStorage();
    const store = memoryStore();
    const { fetch: fakeFetch } = createFakeFetch(routes);
    const downloads = createAreaDownloads({
      fetch: fakeFetch,
      caches,
      store,
      baseUrl: BASE_URL,
      verifySignature: key.verifySignature,
      activeAreaId: () => undefined,
      onActiveRemoved: () => {},
    });

    // Download Seaside first, then Cannon Beach — list() must sort A-Z by name.
    const d1 = await downloads.download({
      areaId: "or-seaside",
      name: "Seaside",
      dir: "packs/or-seaside/",
    });
    const d2 = await downloads.download({
      areaId: "or-cannon",
      name: "Cannon Beach",
      dir: "packs/or-cannon/",
    });

    expect(d1).toEqual({
      areaId: "or-seaside",
      name: "Seaside",
      packId: "or-seaside",
      builtAt: "2026-06-01T00:00:00Z",
      bytes: 2087,
      files: 6,
    });
    expect(d2).toEqual({
      areaId: "or-cannon",
      name: "Cannon Beach",
      packId: "or-cannon",
      builtAt: "2026-06-02T00:00:00Z",
      bytes: 2166,
      files: 6,
    });

    await expect(downloads.list()).resolves.toEqual([
      {
        areaId: "or-cannon",
        name: "Cannon Beach",
        packId: "or-cannon",
        builtAt: "2026-06-02T00:00:00Z",
        bytes: 2166,
        files: 6,
      },
      {
        areaId: "or-seaside",
        name: "Seaside",
        packId: "or-seaside",
        builtAt: "2026-06-01T00:00:00Z",
        bytes: 2087,
        files: 6,
      },
    ]);
    await expect(downloads.totalBytes()).resolves.toBe(4253);
    await expect(downloads.isDownloaded("or-seaside")).resolves.toBe(true);
    await expect(downloads.isDownloaded("or-cannon")).resolves.toBe(true);
    await expect(downloads.isDownloaded("or-unknown")).resolves.toBe(false);

    const cacheKeys = (await caches.keys()).sort();
    expect(cacheKeys).toHaveLength(2);
    const cannonCache = await findAreaCacheName(caches, "or-cannon");
    const seasideCache = await findAreaCacheName(caches, "or-seaside");
    expect(cacheKeys).toEqual([cannonCache, seasideCache].sort());
    expect(caches.peek(seasideCache)?.storedUrls()).toEqual([
      "https://evacup.test/packs/or-seaside/area-names.json",
      "https://evacup.test/packs/or-seaside/basemap.pmtiles",
      "https://evacup.test/packs/or-seaside/graph.json",
      "https://evacup.test/packs/or-seaside/manifest.json",
      "https://evacup.test/packs/or-seaside/safe-points.json",
      "https://evacup.test/packs/or-seaside/zones.json",
    ]);
    expect(caches.peek(cannonCache)?.storedUrls()).toEqual([
      "https://evacup.test/packs/or-cannon/area-names.json",
      "https://evacup.test/packs/or-cannon/basemap.pmtiles",
      "https://evacup.test/packs/or-cannon/graph.json",
      "https://evacup.test/packs/or-cannon/manifest.json",
      "https://evacup.test/packs/or-cannon/safe-points.json",
      "https://evacup.test/packs/or-cannon/zones.json",
    ]);
  });

  it("breaks list() ties by areaId when names are equal", async () => {
    const key = await generateTestSigningKey("k-tie");
    const packA = await buildSignedTestPack({
      packId: "or-a1",
      region: "Bay, Oregon",
      builtAt: "2026-06-01T00:00:00Z",
      townName: "Bay",
      state: "OR",
      countyName: "Lane County",
      signingKey: key,
      basemapSize: 16,
    });
    const packB = await buildSignedTestPack({
      packId: "or-b2",
      region: "Bay, Oregon",
      builtAt: "2026-06-01T00:00:00Z",
      townName: "Bay",
      state: "OR",
      countyName: "Lane County",
      signingKey: key,
      basemapSize: 16,
    });

    const routes = new Map<string, Uint8Array>();
    mountPackRoutes(routes, BASE_URL, "packs/or-a1/", packA);
    mountPackRoutes(routes, BASE_URL, "packs/or-b2/", packB);

    const downloads = createAreaDownloads({
      fetch: createFakeFetch(routes).fetch,
      caches: new FakeCacheStorage(),
      store: memoryStore(),
      baseUrl: BASE_URL,
      verifySignature: key.verifySignature,
      activeAreaId: () => undefined,
      onActiveRemoved: () => {},
    });

    await downloads.download({ areaId: "or-b2", name: "Bay", dir: "packs/or-b2/" });
    await downloads.download({ areaId: "or-a1", name: "Bay", dir: "packs/or-a1/" });

    const list = await downloads.list();
    expect(list.map((x) => x.areaId)).toEqual(["or-a1", "or-b2"]);
  });

  it("downloads a third area, deletes the middle one, updates list/total, and leaves other & non-area caches untouched", async () => {
    const key = await generateTestSigningKey("k-3");
    const astoria = await buildSignedTestPack({
      packId: "or-astoria",
      region: "Astoria, Oregon",
      builtAt: "2026-06-01T00:00:00Z",
      townName: "Astoria",
      state: "OR",
      countyName: "Clatsop County",
      signingKey: key,
      basemapSize: 32,
    });
    const florence = await buildSignedTestPack({
      packId: "or-florence",
      region: "Florence, Oregon",
      builtAt: "2026-06-01T00:00:00Z",
      townName: "Florence",
      state: "OR",
      countyName: "Lane County",
      signingKey: key,
      basemapSize: 48,
    });
    const seaside = await buildSignedTestPack({
      packId: "or-seaside",
      region: "Seaside, Oregon",
      builtAt: "2026-06-01T00:00:00Z",
      townName: "Seaside",
      state: "OR",
      countyName: "Clatsop County",
      signingKey: key,
      basemapSize: 64,
    });

    const routes = new Map<string, Uint8Array>();
    mountPackRoutes(routes, BASE_URL, "packs/or-astoria/", astoria);
    mountPackRoutes(routes, BASE_URL, "packs/or-florence/", florence);
    mountPackRoutes(routes, BASE_URL, "packs/or-seaside/", seaside);

    const caches = new FakeCacheStorage();
    const shellCache = await caches.open("evacup-shell-abc1234567");
    await shellCache.put("https://evacup.test/index.html", new Response("<html></html>"));
    const foreignCache = await caches.open("other-app-v1");
    await foreignCache.put("https://evacup.test/other", new Response("keep"));

    const downloads = createAreaDownloads({
      fetch: createFakeFetch(routes).fetch,
      caches,
      store: memoryStore(),
      baseUrl: BASE_URL,
      verifySignature: key.verifySignature,
      activeAreaId: () => undefined,
      onActiveRemoved: () => {},
    });

    await downloads.download({ areaId: "or-astoria", name: "Astoria", dir: "packs/or-astoria/" });
    await downloads.download({ areaId: "or-florence", name: "Florence", dir: "packs/or-florence/" });
    await downloads.download({ areaId: "or-seaside", name: "Seaside", dir: "packs/or-seaside/" });

    await expect(downloads.totalBytes()).resolves.toBe(6214);

    const removed = await downloads.remove("or-florence");
    expect(removed).toEqual({ removed: true, wasActive: false });

    await expect(downloads.list()).resolves.toEqual([
      {
        areaId: "or-astoria",
        name: "Astoria",
        packId: "or-astoria",
        builtAt: "2026-06-01T00:00:00Z",
        bytes: 2055,
        files: 6,
      },
      {
        areaId: "or-seaside",
        name: "Seaside",
        packId: "or-seaside",
        builtAt: "2026-06-01T00:00:00Z",
        bytes: 2087,
        files: 6,
      },
    ]);
    await expect(downloads.totalBytes()).resolves.toBe(4142);
    await expect(downloads.isDownloaded("or-florence")).resolves.toBe(false);

    const astoriaCache = await findAreaCacheName(caches, "or-astoria");
    const seasideCache = await findAreaCacheName(caches, "or-seaside");
    expect((await caches.keys()).sort()).toEqual([
      astoriaCache,
      seasideCache,
      "evacup-shell-abc1234567",
      "other-app-v1",
    ]);
    expect(caches.deletedNames.every((name) => name.startsWith("evacup-area-"))).toBe(true);
    expect(await (await shellCache.match("https://evacup.test/index.html"))?.text()).toBe("<html></html>");
    expect(await (await foreignCache.match("https://evacup.test/other"))?.text()).toBe("keep");
  });

  it("removes stored choice and calls onActiveRemoved once when deleting the active area; silent on non-active or unknown", async () => {
    const key = await generateTestSigningKey("k-active");
    const seaside = await buildSignedTestPack({
      packId: "or-seaside",
      region: "Seaside, Oregon",
      builtAt: "2026-06-01T00:00:00Z",
      townName: "Seaside",
      state: "OR",
      countyName: "Clatsop County",
      signingKey: key,
    });
    const cannon = await buildSignedTestPack({
      packId: "or-cannon",
      region: "Cannon Beach, Oregon",
      builtAt: "2026-06-01T00:00:00Z",
      townName: "Cannon Beach",
      state: "OR",
      countyName: "Clatsop County",
      signingKey: key,
    });

    const routes = new Map<string, Uint8Array>();
    mountPackRoutes(routes, BASE_URL, "packs/or-seaside/", seaside);
    mountPackRoutes(routes, BASE_URL, "packs/or-cannon/", cannon);

    const savedChoice = JSON.stringify({
      packId: "or-seaside",
      kind: "town",
      name: "Seaside",
      source: "chosen",
    });
    localStorage.setItem(AREA_STORAGE_KEY, savedChoice);

    let active: string | undefined = "or-seaside";
    const onActiveRemoved = vi.fn(() => {
      active = undefined;
    });
    const caches = new FakeCacheStorage();
    const store = memoryStore();

    const downloads = createAreaDownloads({
      fetch: createFakeFetch(routes).fetch,
      caches,
      store,
      baseUrl: BASE_URL,
      verifySignature: key.verifySignature,
      activeAreaId: () => active,
      onActiveRemoved,
    });

    await downloads.download({ areaId: "or-seaside", name: "Seaside", dir: "packs/or-seaside/" });
    await downloads.download({ areaId: "or-cannon", name: "Cannon Beach", dir: "packs/or-cannon/" });

    // Unknown area -> no side effects.
    const unknownRes = await downloads.remove("or-missing");
    expect(unknownRes).toEqual({ removed: false, wasActive: false });
    expect(onActiveRemoved).not.toHaveBeenCalled();
    expect(localStorage.getItem(AREA_STORAGE_KEY)).toBe(savedChoice);

    // Invalid areaId -> no side effects.
    const invalidRes = await downloads.remove("../bad");
    expect(invalidRes).toEqual({ removed: false, wasActive: false });
    expect(onActiveRemoved).not.toHaveBeenCalled();

    // Non-active area -> removed, callback not called, stored choice untouched.
    const nonActiveRes = await downloads.remove("or-cannon");
    expect(nonActiveRes).toEqual({ removed: true, wasActive: false });
    expect(onActiveRemoved).not.toHaveBeenCalled();
    expect(localStorage.getItem(AREA_STORAGE_KEY)).toBe(savedChoice);

    // Active area -> removed, AREA_STORAGE_KEY cleared, callback called once.
    const activeRes = await downloads.remove("or-seaside");
    expect(activeRes).toEqual({ removed: true, wasActive: true });
    expect(onActiveRemoved).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem(AREA_STORAGE_KEY)).toBeNull();

    // Removing again returns false with no extra callback.
    const secondRes = await downloads.remove("or-seaside");
    expect(secondRes).toEqual({ removed: false, wasActive: false });
    expect(onActiveRemoved).toHaveBeenCalledTimes(1);
  });

  it("rejects unsigned manifest, wrong-key signature, wrong file hash, and wrong file size with nothing stored and staging deleted", async () => {
    const trustedKey = await generateTestSigningKey("k-trusted");
    const wrongKey = await generateTestSigningKey("k-trusted");

    const baseOpts = {
      packId: "or-seaside",
      region: "Seaside, Oregon",
      builtAt: "2026-06-01T00:00:00Z",
      townName: "Seaside",
      state: "OR" as const,
      countyName: "Clatsop County",
    };

    const unsignedPack = await buildSignedTestPack({ ...baseOpts, signingKey: trustedKey, unsigned: true });
    const wrongSigPack = await buildSignedTestPack({ ...baseOpts, signingKey: wrongKey });
    const badHashPack = await buildSignedTestPack({ ...baseOpts, signingKey: trustedKey });
    badHashPack.files["graph.json"] = badHashPack.files["graph.json"].slice();
    badHashPack.files["graph.json"][1] ^= 0x01;

    const badSizePack = await buildSignedTestPack({ ...baseOpts, signingKey: trustedKey });
    const extended = new Uint8Array(badSizePack.files["zones.json"].byteLength + 1);
    extended.set(badSizePack.files["zones.json"]);
    extended[extended.byteLength - 1] = 0x20;
    badSizePack.files["zones.json"] = extended;

    const cases: { name: string; pack: typeof unsignedPack; code: AreaDownloadError["code"] }[] = [
      { name: "unsigned", pack: unsignedPack, code: "unsigned" },
      { name: "wrong-key", pack: wrongSigPack, code: "signature" },
      { name: "bad-hash", pack: badHashPack, code: "verification" },
      { name: "bad-size", pack: badSizePack, code: "verification" },
    ];

    for (const tc of cases) {
      const routes = new Map<string, Uint8Array>();
      mountPackRoutes(routes, BASE_URL, "packs/or-seaside/", tc.pack);
      const caches = new FakeCacheStorage();
      const store = memoryStore();
      const downloads = createAreaDownloads({
        fetch: createFakeFetch(routes).fetch,
        caches,
        store,
        baseUrl: BASE_URL,
        verifySignature: trustedKey.verifySignature,
        activeAreaId: () => undefined,
        onActiveRemoved: () => {},
      });

      let caught: unknown;
      try {
        await downloads.download({ areaId: "or-seaside", name: "Seaside", dir: "packs/or-seaside/" });
      } catch (err) {
        caught = err;
      }
      expectDownloadErrorCode(caught, tc.code);
      await expect(downloads.list()).resolves.toEqual([]);
      await expect(downloads.totalBytes()).resolves.toBe(0);
      await expect(downloads.isDownloaded("or-seaside")).resolves.toBe(false);
      expect(await caches.keys()).toEqual([]);
      expect(downloads.packSource("or-seaside")).toBeUndefined();
    }
  });

  it("keeps the previously downloaded version intact and readable when a re-download fails or aborts", async () => {
    const key = await generateTestSigningKey("k-atomic");
    const v1 = await buildSignedTestPack({
      packId: "or-seaside",
      region: "Seaside, Oregon",
      builtAt: "2026-06-01T00:00:00Z",
      townName: "Seaside One",
      state: "OR",
      countyName: "Clatsop County",
      signingKey: key,
      basemapSize: 32,
    });
    const v2BadHash = await buildSignedTestPack({
      packId: "or-seaside",
      region: "Seaside, Oregon",
      builtAt: "2026-07-01T00:00:00Z",
      townName: "Seaside Two",
      state: "OR",
      countyName: "Clatsop County",
      signingKey: key,
      basemapSize: 48,
    });
    v2BadHash.files["graph.json"] = v2BadHash.files["graph.json"].slice();
    v2BadHash.files["graph.json"][0] ^= 0xff;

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

    const first = await downloads.download({
      areaId: "or-seaside",
      name: "Seaside",
      dir: "packs/or-seaside/",
    });
    expect(first.builtAt).toBe("2026-06-01T00:00:00Z");

    // 1. Re-download fails verification
    routes.clear();
    mountPackRoutes(routes, BASE_URL, "packs/or-seaside/", v2BadHash);
    await expect(
      downloads.download({ areaId: "or-seaside", name: "Seaside", dir: "packs/or-seaside/" }),
    ).rejects.toMatchObject({ code: "verification" });

    // 2. Re-download aborts mid-flight
    const v2Good = await buildSignedTestPack({
      packId: "or-seaside",
      region: "Seaside, Oregon",
      builtAt: "2026-07-01T00:00:00Z",
      townName: "Seaside Two",
      state: "OR",
      countyName: "Clatsop County",
      signingKey: key,
      basemapSize: 48,
    });
    routes.clear();
    mountPackRoutes(routes, BASE_URL, "packs/or-seaside/", v2Good);
    const controller = new AbortController();
    const { fetch: abortingFetch } = createFakeFetch(routes, {
      onRequest(url) {
        if (url.endsWith("/graph.json")) {
          controller.abort();
          throw new DOMException("Aborted", "AbortError");
        }
        return undefined;
      },
    });
    const downloadsAbort = createAreaDownloads({
      fetch: abortingFetch,
      caches,
      store,
      baseUrl: BASE_URL,
      verifySignature: key.verifySignature,
      activeAreaId: () => undefined,
      onActiveRemoved: () => {},
    });
    await expect(
      downloadsAbort.download(
        { areaId: "or-seaside", name: "Seaside", dir: "packs/or-seaside/" },
        { signal: controller.signal },
      ),
    ).rejects.toMatchObject({ code: "aborted" });

    // v1 is still listed, staging is gone, and v1 is readable from packSource.
    await expect(downloads.list()).resolves.toEqual([first]);
    const v1CacheName = await findAreaCacheName(caches, "or-seaside");
    expect(await caches.keys()).toEqual([v1CacheName]);
    const source = downloads.packSource("or-seaside");
    expect(source).toBeDefined();
    const reader = createPackReader(source!, {
      verifySignature: key.verifySignature,
      allowUnsigned: false,
    });
    const manifest = await reader.readManifest();
    expect(manifest.builtAt).toBe("2026-06-01T00:00:00Z");
    const names = await reader.loadAreaNames();
    expect(names?.places[0]?.name).toBe("Seaside One");
  });

  it("enforces rollback guard: rejects older builtAt and accepts same or newer builtAt", async () => {
    const key = await generateTestSigningKey("k-rollback");
    const v1 = await buildSignedTestPack({
      packId: "or-seaside",
      region: "Seaside, Oregon",
      builtAt: "2026-05-01T00:00:00Z",
      townName: "Seaside",
      state: "OR",
      countyName: "Clatsop County",
      signingKey: key,
      basemapSize: 32,
    });
    const v2 = await buildSignedTestPack({
      packId: "or-seaside",
      region: "Seaside, Oregon",
      builtAt: "2026-06-01T00:00:00Z",
      townName: "Seaside",
      state: "OR",
      countyName: "Clatsop County",
      signingKey: key,
      basemapSize: 40,
    });
    const v3 = await buildSignedTestPack({
      packId: "or-seaside",
      region: "Seaside, Oregon",
      builtAt: "2026-07-01T00:00:00Z",
      townName: "Seaside",
      state: "OR",
      countyName: "Clatsop County",
      signingKey: key,
      basemapSize: 48,
    });

    const routes = new Map<string, Uint8Array>();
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

    // Initial download v2
    mountPackRoutes(routes, BASE_URL, "packs/or-seaside/", v2);
    const savedV2 = await downloads.download({
      areaId: "or-seaside",
      name: "Seaside",
      dir: "packs/or-seaside/",
    });
    expect(savedV2.builtAt).toBe("2026-06-01T00:00:00Z");

    // Older v1 rejected with rollback
    routes.clear();
    mountPackRoutes(routes, BASE_URL, "packs/or-seaside/", v1);
    let rollbackErr: unknown;
    try {
      await downloads.download({ areaId: "or-seaside", name: "Seaside", dir: "packs/or-seaside/" });
    } catch (err) {
      rollbackErr = err;
    }
    expectDownloadErrorCode(rollbackErr, "rollback");
    const v2CacheName = await findAreaCacheName(caches, "or-seaside");
    expect(await caches.keys()).toEqual([v2CacheName]);
    await expect(downloads.list()).resolves.toEqual([savedV2]);

    // Same builtAt (v2) accepted
    routes.clear();
    mountPackRoutes(routes, BASE_URL, "packs/or-seaside/", v2);
    const reDownloadedSame = await downloads.download({
      areaId: "or-seaside",
      name: "Seaside",
      dir: "packs/or-seaside/",
    });
    expect(reDownloadedSame.builtAt).toBe("2026-06-01T00:00:00Z");

    // Newer builtAt (v3) accepted
    routes.clear();
    mountPackRoutes(routes, BASE_URL, "packs/or-seaside/", v3);
    const upgraded = await downloads.download({
      areaId: "or-seaside",
      name: "Seaside",
      dir: "packs/or-seaside/",
    });
    expect(upgraded.builtAt).toBe("2026-07-01T00:00:00Z");
    await expect(downloads.list()).resolves.toEqual([upgraded]);
  });

  it("reports offline, network, quota, aborted codes and emits a literal monotonic onProgress sequence", async () => {
    const key = await generateTestSigningKey("k-errors");
    const pack = await buildSignedTestPack({
      packId: "or-seaside",
      region: "Seaside, Oregon",
      builtAt: "2026-06-01T00:00:00Z",
      townName: "Seaside",
      state: "OR",
      countyName: "Clatsop County",
      signingKey: key,
      basemapSize: 64,
    });
    const routes = new Map<string, Uint8Array>();
    mountPackRoutes(routes, BASE_URL, "packs/or-seaside/", pack);
    const area: DownloadableArea = {
      areaId: "or-seaside",
      name: "Seaside",
      dir: "packs/or-seaside/",
    };

    // 1. offline
    const onLineSpy = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    const offlineFetch = createFakeFetch(routes);
    const offlineDownloads = createAreaDownloads({
      fetch: offlineFetch.fetch,
      caches: new FakeCacheStorage(),
      store: memoryStore(),
      baseUrl: BASE_URL,
      verifySignature: key.verifySignature,
      activeAreaId: () => undefined,
      onActiveRemoved: () => {},
    });
    let err: unknown;
    try {
      await offlineDownloads.download(area);
    } catch (e) {
      err = e;
    }
    expectDownloadErrorCode(err, "offline");
    expect(offlineFetch.calls).toHaveLength(0);
    onLineSpy.mockRestore();

    // 2. network (fetch rejection and HTTP 500)
    const netCaches = new FakeCacheStorage();
    const netDownloads = createAreaDownloads({
      fetch: async () => {
        throw new TypeError("Failed to fetch");
      },
      caches: netCaches,
      store: memoryStore(),
      baseUrl: BASE_URL,
      verifySignature: key.verifySignature,
      activeAreaId: () => undefined,
      onActiveRemoved: () => {},
    });
    try {
      await netDownloads.download(area);
    } catch (e) {
      err = e;
    }
    expectDownloadErrorCode(err, "network");
    expect(await netCaches.keys()).toEqual([]);

    const http500Caches = new FakeCacheStorage();
    const http500Downloads = createAreaDownloads({
      fetch: createFakeFetch(routes, {
        onRequest(url) {
          if (url.endsWith("/graph.json")) return new Response(null, { status: 500 });
          return undefined;
        },
      }).fetch,
      caches: http500Caches,
      store: memoryStore(),
      baseUrl: BASE_URL,
      verifySignature: key.verifySignature,
      activeAreaId: () => undefined,
      onActiveRemoved: () => {},
    });
    try {
      await http500Downloads.download(area);
    } catch (e) {
      err = e;
    }
    expectDownloadErrorCode(err, "network");
    expect(await http500Caches.keys()).toEqual([]);

    // 3. quota (fake cache put throwing QuotaExceededError)
    const quotaCaches = new FakeCacheStorage((_cacheName, url) => {
      if (url.endsWith("/graph.json")) {
        throw new DOMException("Storage quota exceeded", "QuotaExceededError");
      }
    });
    const quotaStore = memoryStore();
    const quotaDownloads = createAreaDownloads({
      fetch: createFakeFetch(routes).fetch,
      caches: quotaCaches,
      store: quotaStore,
      baseUrl: BASE_URL,
      verifySignature: key.verifySignature,
      activeAreaId: () => undefined,
      onActiveRemoved: () => {},
    });
    try {
      await quotaDownloads.download(area);
    } catch (e) {
      err = e;
    }
    expectDownloadErrorCode(err, "quota");
    expect(await quotaCaches.keys()).toEqual([]);
    await expect(quotaDownloads.list()).resolves.toEqual([]);

    // 4. aborted (pre-aborted AbortSignal)
    const abortCtrl = new AbortController();
    abortCtrl.abort();
    const abortedFetch = createFakeFetch(routes);
    const abortedDownloads = createAreaDownloads({
      fetch: abortedFetch.fetch,
      caches: new FakeCacheStorage(),
      store: memoryStore(),
      baseUrl: BASE_URL,
      verifySignature: key.verifySignature,
      activeAreaId: () => undefined,
      onActiveRemoved: () => {},
    });
    try {
      await abortedDownloads.download(area, { signal: abortCtrl.signal });
    } catch (e) {
      err = e;
    }
    expectDownloadErrorCode(err, "aborted");
    expect(abortedFetch.calls).toHaveLength(0);

    // 5. literal onProgress sequence
    const progress: [number, number][] = [];
    const okDownloads = createAreaDownloads({
      fetch: createFakeFetch(routes).fetch,
      caches: new FakeCacheStorage(),
      store: memoryStore(),
      baseUrl: BASE_URL,
      verifySignature: key.verifySignature,
      activeAreaId: () => undefined,
      onActiveRemoved: () => {},
    });
    const saved = await okDownloads.download(area, {
      onProgress(doneBytes, totalBytes) {
        progress.push([doneBytes, totalBytes]);
      },
    });
    expect(progress).toEqual([
      [1037, 2092],
      [1243, 2092],
      [1374, 2092],
      [1603, 2092],
      [2028, 2092],
      [2092, 2092],
    ]);
    expect(saved.bytes).toBe(2092);
    for (let i = 1; i < progress.length; i++) {
      expect(progress[i][0]).toBeGreaterThanOrEqual(progress[i - 1][0]);
      expect(progress[i][1]).toBe(2092);
    }
    expect(progress[progress.length - 1]).toEqual([2092, 2092]);
  });

  it("rejects invalid areaId, dir, name, and baseUrl with invalid-area without fetching", async () => {
    const key = await generateTestSigningKey("k-invalid");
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

    const badAreas: DownloadableArea[] = [
      { areaId: "or-a", name: "Bad", dir: "../x/" },
      { areaId: "or-a", name: "Bad", dir: "https://evil/" },
      { areaId: "or-a", name: "Bad", dir: "https://evil/packs/a/" },
      { areaId: "or-a", name: "Bad", dir: "//evil/packs/a/" },
      { areaId: "or-a", name: "Bad", dir: "packs/a?x=1/" },
      { areaId: "or-a", name: "Bad", dir: "packs/a#hash/" },
      { areaId: "or-a", name: "Bad", dir: "packs/a" },
      { areaId: "or-a", name: "Bad", dir: "packs/" },
      { areaId: "or-a", name: "Bad", dir: "packs/a/../b/" },
      { areaId: "or-a", name: "Bad", dir: "other/a/" },
      { areaId: "", name: "Bad", dir: "packs/a/" },
      { areaId: "-bad", name: "Bad", dir: "packs/a/" },
      { areaId: "UPPER", name: "Bad", dir: "packs/a/" },
      { areaId: "a/b", name: "Bad", dir: "packs/a/" },
      { areaId: "a".repeat(65), name: "Bad", dir: "packs/a/" },
      { areaId: "or-a", name: "   ", dir: "packs/a/" },
    ];

    for (const bad of badAreas) {
      let caught: unknown;
      try {
        await downloads.download(bad);
      } catch (err) {
        caught = err;
      }
      expectDownloadErrorCode(caught, "invalid-area");
    }

    // Cross-origin / non-http(s) baseUrl
    const badBaseDownloads = createAreaDownloads({
      fetch: fakeFetch,
      caches: new FakeCacheStorage(),
      store: memoryStore(),
      baseUrl: "file:///etc/passwd",
      verifySignature: key.verifySignature,
      activeAreaId: () => undefined,
      onActiveRemoved: () => {},
    });
    let baseErr: unknown;
    try {
      await badBaseDownloads.download({ areaId: "or-a", name: "A", dir: "packs/or-a/" });
    } catch (err) {
      baseErr = err;
    }
    expectDownloadErrorCode(baseErr, "invalid-area");
    expect(calls).toHaveLength(0);
  });

  it("loads a downloaded pack offline via packSource + createPackReader, works after reload, and fails on tampered cached bytes", async () => {
    const key = await generateTestSigningKey("k-offline");
    const pack = await buildSignedTestPack({
      packId: "or-seaside",
      region: "Seaside, Oregon",
      builtAt: "2026-06-01T00:00:00Z",
      townName: "Seaside",
      state: "OR",
      countyName: "Clatsop County",
      signingKey: key,
      basemapSize: 32,
    });
    const routes = new Map<string, Uint8Array>();
    mountPackRoutes(routes, BASE_URL, "packs/custom-seaside-dir/", pack);

    const caches = new FakeCacheStorage();
    const store = memoryStore();
    const onlineDownloads = createAreaDownloads({
      fetch: createFakeFetch(routes).fetch,
      caches,
      store,
      baseUrl: BASE_URL,
      verifySignature: key.verifySignature,
      activeAreaId: () => undefined,
      onActiveRemoved: () => {},
    });
    await onlineDownloads.download({
      areaId: "or-seaside",
      name: "Seaside",
      dir: "packs/custom-seaside-dir/",
    });

    // Fresh instance with a failing network (simulates app reload while offline).
    const offlineDownloads = createAreaDownloads({
      fetch: async () => {
        throw new Error("Network is unavailable");
      },
      caches,
      store,
      baseUrl: BASE_URL,
      verifySignature: key.verifySignature,
      activeAreaId: () => undefined,
      onActiveRemoved: () => {},
    });

    expect(offlineDownloads.packSource("not-downloaded")).toBeUndefined();
    const source = offlineDownloads.packSource("or-seaside");
    expect(source).toBeDefined();

    const reader = createPackReader(source!, {
      verifySignature: key.verifySignature,
      allowUnsigned: false,
    });
    const manifest = await reader.readManifest();
    expect(manifest.packId).toBe("or-seaside");
    expect(manifest.builtAt).toBe("2026-06-01T00:00:00Z");

    const names = await reader.loadAreaNames();
    expect(names?.places.map((p) => p.name)).toEqual(["Seaside"]);
    expect(names?.counties.map((c) => c.name)).toEqual(["Clatsop County"]);

    const zones = await reader.loadZones();
    expect(zones.zones).toHaveLength(1);
    const graph = await reader.loadGraph();
    expect(graph.nodes).toHaveLength(2);

    // getRange slices cached bytes offline.
    const range = await source!.getRange("basemap.pmtiles", 2, 6);
    expect(Array.from(range)).toEqual([37, 54, 71, 88]);

    // Tamper cached area-names.json -> loadAreaNames and verifyFiles must reject.
    const areaCacheName = await findAreaCacheName(caches, "or-seaside");
    const areaCache = caches.peek(areaCacheName)!;
    areaCache.tamper("https://evacup.test/packs/custom-seaside-dir/area-names.json", (bytes) => {
      bytes[1] ^= 0x01;
      return bytes;
    });
    await expect(reader.loadAreaNames()).rejects.toThrow("hash-mismatch");
    await expect(reader.verifyFiles(manifest)).resolves.toEqual({
      ok: false,
      errors: [{ path: "area-names.json", reason: "hash-mismatch" }],
    });

    // Tamper cached manifest.json -> fresh reader rejects signature.
    areaCache.tamper("https://evacup.test/packs/custom-seaside-dir/manifest.json", (bytes) => {
      const text = new TextDecoder().decode(bytes).replace("Seaside, Oregon", "Tamperd, Oregon");
      return new TextEncoder().encode(text);
    });
    const freshReader = createPackReader(offlineDownloads.packSource("or-seaside")!, {
      verifySignature: key.verifySignature,
      allowUnsigned: false,
    });
    await expect(freshReader.readManifest()).rejects.toBeInstanceOf(PackSignatureError);
    await expect(freshReader.readManifest()).rejects.toMatchObject({ reason: "invalid" });
  });

  it("includes unlisted attribution.json in cached files, bytes, and file count when present", async () => {
    const key = await generateTestSigningKey("k-attr");
    const pack = await buildSignedTestPack({
      packId: "or-attr",
      region: "Seaside, Oregon",
      builtAt: "2026-06-01T00:00:00Z",
      townName: "Seaside",
      state: "OR",
      countyName: "Clatsop County",
      signingKey: key,
      basemapSize: 32,
      attributionJson: { license: "Apache-2.0", credit: "Test Agency" },
      listAttribution: false,
    });
    const routes = new Map<string, Uint8Array>();
    mountPackRoutes(routes, BASE_URL, "packs/or-attr/", pack);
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

    const saved = await downloads.download({
      areaId: "or-attr",
      name: "Seaside",
      dir: "packs/or-attr/",
    });
    expect(saved).toEqual({
      areaId: "or-attr",
      name: "Seaside",
      packId: "or-attr",
      builtAt: "2026-06-01T00:00:00Z",
      bytes: 2102,
      files: 7,
    });
    const attrCacheName = await findAreaCacheName(caches, "or-attr");
    expect(caches.peek(attrCacheName)?.storedUrls()).toContain(
      "https://evacup.test/packs/or-attr/attribution.json",
    );
  });

  it("enforces privacy on requests and registry JSON, and handles storageEstimate without calling persist()", async () => {
    const key = await generateTestSigningKey("k-priv");
    const seaside = await buildSignedTestPack({
      packId: "or-1a2b3c",
      region: "Seaside, Oregon",
      builtAt: "2026-06-01T00:00:00Z",
      townName: "Seaside",
      state: "OR",
      countyName: "Clatsop County",
      signingKey: key,
    });
    const routes = new Map<string, Uint8Array>();
    mountPackRoutes(routes, BASE_URL, "packs/or-1a2b3c/", seaside);

    const { fetch: fakeFetch, calls } = createFakeFetch(routes);
    const store = memoryStore();

    const persistSpy = vi.fn(async () => true);
    const estimateSpy = vi.fn(async () => ({ usage: 10240, quota: 1048576 }));
    Object.defineProperty(navigator, "storage", {
      configurable: true,
      value: { estimate: estimateSpy, persist: persistSpy },
    });

    const downloads = createAreaDownloads({
      fetch: fakeFetch,
      caches: new FakeCacheStorage(),
      store,
      baseUrl: BASE_URL,
      verifySignature: key.verifySignature,
      activeAreaId: () => undefined,
      onActiveRemoved: () => {},
    });

    await downloads.download({
      areaId: "or-1a2b3c",
      name: "Seaside",
      dir: "packs/or-1a2b3c/",
    });

    // Privacy spy: every fetched URL is same-origin under dir with no query/hash/headers/coordinates,
    // and hardened with cache:"no-store", credentials:"same-origin", referrerPolicy:"no-referrer".
    expect(calls.length).toBeGreaterThan(0);
    const expectedDirPrefix = "https://evacup.test/packs/or-1a2b3c/";
    for (const call of calls) {
      const parsed = new URL(call.url);
      expect(parsed.origin).toBe("https://evacup.test");
      expect(parsed.href.startsWith(expectedDirPrefix)).toBe(true);
      expect(parsed.search).toBe("");
      expect(parsed.hash).toBe("");
      expect(call.init?.headers).toBeUndefined();
      expect(call.init?.cache).toBe("no-store");
      expect(call.init?.credentials).toBe("same-origin");
      expect(call.init?.referrerPolicy).toBe("no-referrer");
      expect(call.url).not.toMatch(/[-+]?\d{1,3}\.\d{3,}/);
    }

    // Public list() exposes only the 6 DownloadedArea fields; persisted registry adds only
    // the versioned cacheName (no coordinates, URLs, or user identifiers).
    const listed = await downloads.list();
    expect(listed).toHaveLength(1);
    expect(Object.keys(listed[0]).sort()).toEqual([
      "areaId",
      "builtAt",
      "bytes",
      "files",
      "name",
      "packId",
    ]);

    const rawRegistry = store.get(DOWNLOADS_STORAGE_KEY);
    expect(rawRegistry).not.toBeNull();
    expect(rawRegistry!).not.toMatch(/[-+]?\d{1,3}\.\d{2,}/);
    const parsedRegistry = JSON.parse(rawRegistry!) as Record<string, unknown>[];
    expect(parsedRegistry).toHaveLength(1);
    expect(Object.keys(parsedRegistry[0]).sort()).toEqual([
      "areaId",
      "builtAt",
      "bytes",
      "cacheName",
      "files",
      "name",
      "packId",
    ]);
    expectVersionedAreaCache(String(parsedRegistry[0].cacheName), "or-1a2b3c");

    // storageEstimate works when present and never calls persist().
    await expect(downloads.storageEstimate()).resolves.toEqual({
      usage: 10240,
      quota: 1048576,
    });
    expect(estimateSpy).toHaveBeenCalledTimes(1);
    expect(persistSpy).not.toHaveBeenCalled();

    // storageEstimate returns {} when navigator.storage is absent.
    Object.defineProperty(navigator, "storage", {
      configurable: true,
      value: undefined,
    });
    await expect(downloads.storageEstimate()).resolves.toEqual({});
  });

  it("keeps the prior versioned cache completely untouched if quota is exceeded on the last file during re-download commit (M2)", async () => {
    const key = await generateTestSigningKey("k-commit-q");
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
      basemapSize: 48,
    });

    let v1CacheName = "";
    let failOnLiveCommit = false;
    const writesDuringV2: string[] = [];
    const caches = new FakeCacheStorage((cacheName, url) => {
      if (failOnLiveCommit) {
        writesDuringV2.push(`${cacheName}:${url}`);
        // Fail on the LAST file written to the new live version cache (after manifest, zones,
        // safe-points, graph, and area-names were already copied).
        if (
          cacheName.startsWith("evacup-area-or-seaside__") &&
          cacheName !== v1CacheName &&
          url.endsWith("/basemap.pmtiles")
        ) {
          throw new DOMException("Quota exceeded on commit", "QuotaExceededError");
        }
      }
    });
    const routes = new Map<string, Uint8Array>();
    mountPackRoutes(routes, BASE_URL, "packs/or-seaside/", v1);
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

    const first = await downloads.download({
      areaId: "or-seaside",
      name: "Seaside",
      dir: "packs/or-seaside/",
    });
    v1CacheName = await findAreaCacheName(caches, "or-seaside");

    routes.clear();
    mountPackRoutes(routes, BASE_URL, "packs/or-seaside/", v2);
    failOnLiveCommit = true;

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
    expectDownloadErrorCode(caught, "quota");
    // v1 cache was NEVER written to at all during the v2 attempt (no in-place overwrite).
    expect(writesDuringV2.some((entry) => entry.startsWith(`${v1CacheName}:`))).toBe(false);
    await expect(downloads.list()).resolves.toEqual([first]);
    expect(await caches.keys()).toEqual([v1CacheName]);

    const source = downloads.packSource("or-seaside")!;
    const reader = createPackReader(source, {
      verifySignature: key.verifySignature,
      allowUnsigned: false,
    });
    const manifest = await reader.readManifest();
    expect(manifest.builtAt).toBe("2026-06-01T00:00:00Z");
    expect((await reader.loadAreaNames())?.places[0]?.name).toBe("Seaside V1");
    expect((await source.getBytes("basemap.pmtiles")).byteLength).toBe(32);
    await expect(reader.verifyFiles(manifest)).resolves.toEqual({ ok: true });
  });
});
