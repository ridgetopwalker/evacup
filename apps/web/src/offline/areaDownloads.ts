import {
  createPackReader,
  PackSignatureError,
  type PackManifest,
  type PackSignatureVerifier,
  type PackSource,
} from "@evacup/core";
import { packSizeBytesFromManifest } from "../adapter/packAssets";
import type { KeyValueStore } from "../adapter/storage";
import { AREA_STORAGE_KEY } from "../area/areaState";
import {
  AREA_CACHE_PREFIX,
  AREA_STAGING_CACHE_PREFIX,
  areaCacheName,
  areaStagingCacheName,
  createCachePackSource,
  parseBaseUrl,
  resolvePackDirUrl,
  resolvePackFileUrl,
} from "./cachePackSource";
import {
  DOWNLOADS_STORAGE_KEY,
  isValidAreaId,
  readDownloadRegistry,
  writeDownloadRegistry,
  type DownloadedArea,
} from "./downloadRegistry";

export {
  AREA_CACHE_PREFIX,
  AREA_STAGING_CACHE_PREFIX,
  DOWNLOADS_STORAGE_KEY,
  areaCacheName,
  areaStagingCacheName,
};
export type { DownloadedArea };

export interface DownloadableArea {
  areaId: string;
  name: string;
  dir: string;
}

export type AreaDownloadErrorCode =
  | "offline"
  | "network"
  | "quota"
  | "unsigned"
  | "signature"
  | "verification"
  | "rollback"
  | "aborted"
  | "invalid-area";

export class AreaDownloadError extends Error {
  readonly code: AreaDownloadErrorCode;

  constructor(code: AreaDownloadErrorCode, options?: { cause?: unknown }) {
    super(code, options);
    this.name = "AreaDownloadError";
    this.code = code;
  }
}

export interface AreaDownloads {
  list(): Promise<DownloadedArea[]>;
  totalBytes(): Promise<number>;
  isDownloaded(areaId: string): Promise<boolean>;
  download(
    area: DownloadableArea,
    opts?: {
      signal?: AbortSignal;
      onProgress?: (doneBytes: number, totalBytes: number) => void;
    },
  ): Promise<DownloadedArea>;
  remove(areaId: string): Promise<{ removed: boolean; wasActive: boolean }>;
  packSource(areaId: string): PackSource | undefined;
  storageEstimate(): Promise<{ usage?: number; quota?: number }>;
}

export interface AreaDownloadsDeps {
  fetch: typeof fetch;
  caches: CacheStorage;
  store: KeyValueStore;
  baseUrl: string;
  verifySignature: PackSignatureVerifier;
  activeAreaId: () => string | undefined;
  onActiveRemoved: () => void;
}

function isAbortError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  return (err as { name?: unknown }).name === "AbortError";
}

function isQuotaError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const candidate = err as { name?: unknown; code?: unknown };
  return (
    candidate.name === "QuotaExceededError" ||
    candidate.name === "NS_ERROR_DOM_QUOTA_REACHED" ||
    candidate.code === 22
  );
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) {
    throw new AreaDownloadError("aborted");
  }
}

function responseHeaders(res: Response): Headers | undefined {
  const contentType = res.headers?.get("content-type");
  if (!contentType) return undefined;
  return new Headers({ "content-type": contentType });
}

function makeCachedResponse(bytes: Uint8Array, headers?: Headers): Response {
  const copy = new Uint8Array(bytes);
  return headers ? new Response(copy, { status: 200, headers }) : new Response(copy, { status: 200 });
}

function manifestMemorySource(manifestBytes: Uint8Array): PackSource {
  return {
    async getBytes(path: string) {
      if (path !== "manifest.json") throw new Error("missing-entry");
      return new Uint8Array(manifestBytes);
    },
    async getRange(path: string, start: number, endExclusive: number) {
      return (await this.getBytes(path)).slice(start, endExclusive);
    },
  };
}

async function safeDeleteAreaCache(caches: CacheStorage, cacheName: string): Promise<void> {
  if (!cacheName.startsWith(AREA_CACHE_PREFIX)) return;
  try {
    await caches.delete(cacheName);
  } catch {
    // Best-effort cleanup.
  }
}

function removeStoredAreaChoice(): void {
  try {
    globalThis.localStorage?.removeItem(AREA_STORAGE_KEY);
  } catch {
    // Storage is optional in restricted environments.
  }
}

export function createAreaDownloads(deps: AreaDownloadsDeps): AreaDownloads {
  const parsedBaseUrl = parseBaseUrl(deps.baseUrl);
  const dirsByAreaId = new Map<string, string>();
  const locks = new Map<string, Promise<void>>();

  async function withAreaLock<T>(areaId: string, fn: () => Promise<T>): Promise<T> {
    const prev = locks.get(areaId) ?? Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = prev.then(() => next);
    locks.set(areaId, tail);
    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (locks.get(areaId) === tail) {
        locks.delete(areaId);
      }
    }
  }

  async function fetchSameOriginBytes(
    url: URL,
    baseUrl: URL,
    signal: AbortSignal | undefined,
    optional: boolean,
  ): Promise<{ bytes: Uint8Array; headers?: Headers } | null> {
    throwIfAborted(signal);
    let res: Response;
    try {
      res = signal ? await deps.fetch(url.href, { signal }) : await deps.fetch(url.href);
    } catch (err) {
      if (signal?.aborted || isAbortError(err)) {
        throw new AreaDownloadError("aborted", { cause: err });
      }
      throw new AreaDownloadError("network", { cause: err });
    }
    throwIfAborted(signal);
    if (res.type === "opaque" || res.type === "opaqueredirect") {
      throw new AreaDownloadError("network");
    }
    if (res.url) {
      try {
        const finalUrl = new URL(res.url, baseUrl);
        if (finalUrl.origin !== baseUrl.origin) {
          throw new AreaDownloadError("network");
        }
      } catch (err) {
        if (err instanceof AreaDownloadError) throw err;
        throw new AreaDownloadError("network", { cause: err });
      }
    }
    if (!res.ok || res.status === 206) {
      if (optional && res.status === 404) return null;
      if (optional && !res.ok && res.status >= 400 && res.status < 500) return null;
      throw new AreaDownloadError("network");
    }
    let buf: ArrayBuffer;
    try {
      buf = await res.arrayBuffer();
    } catch (err) {
      if (signal?.aborted || isAbortError(err)) {
        throw new AreaDownloadError("aborted", { cause: err });
      }
      throw new AreaDownloadError("network", { cause: err });
    }
    throwIfAborted(signal);
    return { bytes: new Uint8Array(buf), headers: responseHeaders(res) };
  }

  async function putIntoCache(cache: Cache, url: string, res: Response): Promise<void> {
    try {
      await cache.put(url, res);
    } catch (err) {
      if (isQuotaError(err)) {
        throw new AreaDownloadError("quota", { cause: err });
      }
      throw err;
    }
  }

  async function verifyManifestBytes(manifestBytes: Uint8Array): Promise<PackManifest> {
    const reader = createPackReader(manifestMemorySource(manifestBytes), {
      verifySignature: deps.verifySignature,
      allowUnsigned: false,
    });
    try {
      return await reader.readManifest();
    } catch (err) {
      if (err instanceof PackSignatureError) {
        throw new AreaDownloadError(err.reason === "unsigned" ? "unsigned" : "signature", { cause: err });
      }
      throw new AreaDownloadError("verification", { cause: err });
    }
  }

  async function commitStagingToLive(
    stagingName: string,
    liveName: string,
    stagedUrls: readonly string[],
    hadExisting: boolean,
  ): Promise<Map<string, Response> | null> {
    const stagingCache = await deps.caches.open(stagingName);
    const liveExisted = hadExisting && (await deps.caches.has(liveName));
    const liveCache = await deps.caches.open(liveName);

    let backup: Map<string, Response> | null = null;
    if (liveExisted) {
      backup = new Map<string, Response>();
      const existingKeys = await liveCache.keys();
      for (const req of existingKeys) {
        const hit = await liveCache.match(req);
        if (hit) backup.set(req.url, hit.clone());
      }
    }

    const writtenUrls: string[] = [];
    try {
      for (const url of stagedUrls) {
        const stagedRes = await stagingCache.match(url);
        if (!stagedRes) {
          throw new AreaDownloadError("verification");
        }
        await putIntoCache(liveCache, url, stagedRes.clone());
        writtenUrls.push(url);
      }
      const nextUrlSet = new Set(stagedUrls);
      const currentKeys = await liveCache.keys();
      for (const req of currentKeys) {
        if (!nextUrlSet.has(req.url)) {
          await liveCache.delete(req);
        }
      }
      return backup;
    } catch (err) {
      if (backup) {
        await restoreLiveCache(liveCache, backup, writtenUrls);
      } else {
        await safeDeleteAreaCache(deps.caches, liveName);
      }
      throw err;
    }
  }

  async function restoreLiveCache(
    liveCache: Cache,
    backup: ReadonlyMap<string, Response>,
    writtenUrls: readonly string[],
  ): Promise<void> {
    try {
      for (const url of writtenUrls) {
        if (!backup.has(url)) {
          await liveCache.delete(url);
        }
      }
      for (const [url, res] of backup.entries()) {
        await liveCache.put(url, res.clone());
      }
    } catch {
      // Best-effort rollback of live cache on quota/storage failure.
    }
  }

  return {
    async list(): Promise<DownloadedArea[]> {
      return readDownloadRegistry(deps.store);
    },

    async totalBytes(): Promise<number> {
      const entries = readDownloadRegistry(deps.store);
      let sum = 0;
      for (const entry of entries) sum += entry.bytes;
      return sum;
    },

    async isDownloaded(areaId: string): Promise<boolean> {
      if (!isValidAreaId(areaId)) return false;
      const entries = readDownloadRegistry(deps.store);
      if (!entries.some((entry) => entry.areaId === areaId)) return false;
      return deps.caches.has(areaCacheName(areaId));
    },

    async download(area, opts): Promise<DownloadedArea> {
      if (
        !parsedBaseUrl ||
        !area ||
        !isValidAreaId(area.areaId) ||
        typeof area.name !== "string" ||
        area.name.trim().length === 0
      ) {
        throw new AreaDownloadError("invalid-area");
      }
      const dirUrl = resolvePackDirUrl(area.dir, parsedBaseUrl);
      if (!dirUrl) {
        throw new AreaDownloadError("invalid-area");
      }

      const signal = opts?.signal;
      throwIfAborted(signal);
      if (typeof navigator !== "undefined" && navigator.onLine === false) {
        throw new AreaDownloadError("offline");
      }

      return withAreaLock(area.areaId, async () => {
        throwIfAborted(signal);
        if (typeof navigator !== "undefined" && navigator.onLine === false) {
          throw new AreaDownloadError("offline");
        }

        const manifestUrl = resolvePackFileUrl("manifest.json", dirUrl, parsedBaseUrl);
        if (!manifestUrl) {
          throw new AreaDownloadError("invalid-area");
        }

        const fetchedManifest = await fetchSameOriginBytes(manifestUrl, parsedBaseUrl, signal, false);
        if (!fetchedManifest) {
          throw new AreaDownloadError("network");
        }
        const manifest = await verifyManifestBytes(fetchedManifest.bytes);

        const existingEntries = readDownloadRegistry(deps.store);
        const existing = existingEntries.find((entry) => entry.areaId === area.areaId);
        if (existing && Date.parse(manifest.builtAt) < Date.parse(existing.builtAt)) {
          throw new AreaDownloadError("rollback");
        }

        const stagingName = areaStagingCacheName(area.areaId);
        const liveName = areaCacheName(area.areaId);
        const stagedUrls: string[] = [];

        await safeDeleteAreaCache(deps.caches, stagingName);
        try {
          throwIfAborted(signal);
          const stagingCache = await deps.caches.open(stagingName);

          await putIntoCache(
            stagingCache,
            manifestUrl.href,
            makeCachedResponse(fetchedManifest.bytes, fetchedManifest.headers),
          );
          stagedUrls.push(manifestUrl.href);

          const extras: Record<string, number> = {
            "manifest.json": fetchedManifest.bytes.byteLength,
          };
          let extraFilesCount = 1; // manifest.json

          const attributionListed = manifest.files.some((file) => file.path === "attribution.json");
          if (!attributionListed) {
            const attrUrl = resolvePackFileUrl("attribution.json", dirUrl, parsedBaseUrl);
            if (attrUrl) {
              const fetchedAttr = await fetchSameOriginBytes(attrUrl, parsedBaseUrl, signal, true);
              if (fetchedAttr && fetchedAttr.bytes.byteLength > 0) {
                await putIntoCache(
                  stagingCache,
                  attrUrl.href,
                  makeCachedResponse(fetchedAttr.bytes, fetchedAttr.headers),
                );
                stagedUrls.push(attrUrl.href);
                extras["attribution.json"] = fetchedAttr.bytes.byteLength;
                extraFilesCount += 1;
              }
            }
          }

          const totalBytes = packSizeBytesFromManifest(manifest, extras);
          let doneBytes =
            fetchedManifest.bytes.byteLength + (extras["attribution.json"] ?? 0);
          opts?.onProgress?.(doneBytes, totalBytes);

          for (const file of manifest.files) {
            throwIfAborted(signal);
            const fileUrl = resolvePackFileUrl(file.path, dirUrl, parsedBaseUrl);
            if (!fileUrl) {
              throw new AreaDownloadError("verification");
            }
            const fetchedFile = await fetchSameOriginBytes(fileUrl, parsedBaseUrl, signal, false);
            if (!fetchedFile) {
              throw new AreaDownloadError("network");
            }
            await putIntoCache(
              stagingCache,
              fileUrl.href,
              makeCachedResponse(fetchedFile.bytes, fetchedFile.headers),
            );
            stagedUrls.push(fileUrl.href);
            doneBytes = Math.min(totalBytes, doneBytes + file.bytes);
            opts?.onProgress?.(doneBytes, totalBytes);
          }

          throwIfAborted(signal);

          // Verify the staged cache through core's PackReader (signature + byte lengths + SHA-256).
          const stagingSource = createCachePackSource({
            caches: deps.caches,
            cacheName: stagingName,
            baseUrl: parsedBaseUrl,
            getDirUrl: () => dirUrl.href,
          });
          const stagingReader = createPackReader(stagingSource, {
            verifySignature: deps.verifySignature,
            allowUnsigned: false,
          });
          let verifiedManifest: PackManifest;
          try {
            verifiedManifest = await stagingReader.readManifest();
          } catch (err) {
            if (err instanceof PackSignatureError) {
              throw new AreaDownloadError(
                err.reason === "unsigned" ? "unsigned" : "signature",
                { cause: err },
              );
            }
            throw new AreaDownloadError("verification", { cause: err });
          }
          const verification = await stagingReader.verifyFiles(verifiedManifest);
          if (!verification.ok) {
            throw new AreaDownloadError("verification");
          }

          throwIfAborted(signal);

          const backup = await commitStagingToLive(
            stagingName,
            liveName,
            stagedUrls,
            Boolean(existing),
          );

          await safeDeleteAreaCache(deps.caches, stagingName);

          const entry: DownloadedArea = {
            areaId: area.areaId,
            name: area.name,
            packId: verifiedManifest.packId,
            builtAt: verifiedManifest.builtAt,
            bytes: totalBytes,
            files: verifiedManifest.files.length + extraFilesCount,
          };

          const updatedEntries = [
            ...existingEntries.filter((item) => item.areaId !== area.areaId),
            entry,
          ];
          try {
            writeDownloadRegistry(deps.store, updatedEntries);
          } catch (err) {
            if (backup) {
              const liveCache = await deps.caches.open(liveName);
              await restoreLiveCache(liveCache, backup, stagedUrls);
            } else {
              await safeDeleteAreaCache(deps.caches, liveName);
            }
            if (isQuotaError(err)) {
              throw new AreaDownloadError("quota", { cause: err });
            }
            throw err;
          }

          dirsByAreaId.set(area.areaId, dirUrl.href);
          return { ...entry };
        } catch (err) {
          await safeDeleteAreaCache(deps.caches, stagingName);
          if (err instanceof AreaDownloadError) throw err;
          if (signal?.aborted || isAbortError(err)) {
            throw new AreaDownloadError("aborted", { cause: err });
          }
          if (isQuotaError(err)) {
            throw new AreaDownloadError("quota", { cause: err });
          }
          throw err;
        }
      });
    },

    async remove(areaId: string): Promise<{ removed: boolean; wasActive: boolean }> {
      if (!isValidAreaId(areaId)) {
        return { removed: false, wasActive: false };
      }
      return withAreaLock(areaId, async () => {
        const entries = readDownloadRegistry(deps.store);
        const present = entries.some((entry) => entry.areaId === areaId);
        if (!present) {
          return { removed: false, wasActive: false };
        }

        const liveName = areaCacheName(areaId);
        const stagingName = areaStagingCacheName(areaId);
        await safeDeleteAreaCache(deps.caches, liveName);
        await safeDeleteAreaCache(deps.caches, stagingName);
        dirsByAreaId.delete(areaId);

        writeDownloadRegistry(
          deps.store,
          entries.filter((entry) => entry.areaId !== areaId),
        );

        const wasActive = deps.activeAreaId() === areaId;
        if (wasActive) {
          removeStoredAreaChoice();
          deps.onActiveRemoved();
        }
        return { removed: true, wasActive };
      });
    },

    packSource(areaId: string): PackSource | undefined {
      if (!parsedBaseUrl || !isValidAreaId(areaId)) return undefined;
      const entries = readDownloadRegistry(deps.store);
      if (!entries.some((entry) => entry.areaId === areaId)) return undefined;
      return createCachePackSource({
        caches: deps.caches,
        cacheName: areaCacheName(areaId),
        baseUrl: parsedBaseUrl,
        getDirUrl: () => dirsByAreaId.get(areaId),
        setDirUrl: (dirUrl) => {
          dirsByAreaId.set(areaId, dirUrl);
        },
      });
    },

    // TODO(C1/Sean): Decide whether to call navigator.storage.persist() after downloads
    // (it may prompt the user). Never call persist() here.
    async storageEstimate(): Promise<{ usage?: number; quota?: number }> {
      const storage = typeof navigator !== "undefined" ? navigator.storage : undefined;
      if (!storage || typeof storage.estimate !== "function") return {};
      try {
        const estimate = await storage.estimate();
        const result: { usage?: number; quota?: number } = {};
        if (typeof estimate.usage === "number" && Number.isFinite(estimate.usage)) {
          result.usage = estimate.usage;
        }
        if (typeof estimate.quota === "number" && Number.isFinite(estimate.quota)) {
          result.quota = estimate.quota;
        }
        return result;
      } catch {
        return {};
      }
    },
  };
}
