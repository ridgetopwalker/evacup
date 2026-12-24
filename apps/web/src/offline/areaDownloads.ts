import {
  createPackReader,
  PackSignatureError,
  type PackManifest,
  type PackSignatureVerifier,
  type PackSource,
} from "@evacup/core";
import {
  acceptPackRollbackFloor,
  readPackRollbackFloor,
  type PackRollbackFloor,
} from "./packRollback";
import { packSizeBytesFromManifest } from "../adapter/packAssets";
import type { KeyValueStore } from "../adapter/storage";
import { AREA_STORAGE_KEY } from "../area/areaState";
import {
  AREA_CACHE_PREFIX,
  AREA_STAGING_CACHE_PREFIX,
  areaCacheName,
  areaStagingCacheName,
  cacheBelongsToArea,
  createCachePackSource,
  isAreaCacheName,
  isKnownLiveAreaCacheName,
  isStagingCacheName,
  parseBaseUrl,
  resolvePackDirUrl,
  resolvePackFileUrl,
} from "./cachePackSource";
import {
  DOWNLOADS_STORAGE_KEY,
  isValidAreaId,
  readStoredDownloadRegistry,
  readStoredDownloadRegistryWithStatus,
  toPublicDownloadedArea,
  writeStoredDownloadRegistry,
  type DownloadedArea,
  type StoredDownloadedArea,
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
  /** Optional legacy packId (catalog `lineage`) accepted when verifying the signed manifest. */
  lineage?: string | null;
}

export interface AreaCleanupResult {
  removedEntries: number;
  deletedOrphanCaches: number;
  deletedStagingCaches: number;
}

export type AreaDownloadErrorCode =
  | "offline"
  | "network"
  | "quota"
  | "storage"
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
  cleanup(): Promise<AreaCleanupResult>;
  packSource(areaId: string): PackSource | undefined;
  storageEstimate(): Promise<{ usage?: number; quota?: number }>;
}

export interface AreaDownloadsDeps {
  fetch: typeof fetch;
  caches: CacheStorage;
  store: KeyValueStore;
  baseUrl: string;
  expectedOrigin?: string;
  verifySignature: PackSignatureVerifier;
  /** Schema v3 hybrid verifier. Required before a v3 pack can be accepted. */
  verifyHybrid?: (payload: Uint8Array, manifest: PackManifest) => Promise<boolean>;
  /**
   * Directory authorization for schemaVersion 3. Legacy v1/v2 packs, including
   * the current Long Beach pack, keep the Ed25519 path and do not call this.
   */
  authorizeV3?: (manifest: PackManifest, files: PackSource) => Promise<void>;
  /** Clock used for schemaVersion 3 expiry checks. Defaults to the current time. */
  now?: string;
  activeAreaId: () => string | undefined;
  onActiveRemoved: () => void;
}

const REGISTRY_LOCK_NAME = "evacup-downloads-registry";
const CACHE_HOLD_LOCK_PREFIX = "evacup-cache-hold:";

/** In-process fallback mutex when navigator.locks is unavailable. */
let fallbackRegistryLockTail: Promise<void> = Promise.resolve();

/**
 * Tracks staging and uncommitted live caches actively owned by this runtime
 * so concurrent cleanup() calls in the same process never delete them.
 */
const inFlightCaches = new Set<string>();

let fallbackTokenCounter = 0;

function randomHexToken(): string {
  const bytes = new Uint8Array(8);
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    crypto.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  }
  fallbackTokenCounter += 1;
  return `${Date.now().toString(16)}${fallbackTokenCounter.toString(16).padStart(6, "0")}`;
}

function getWebLocks(): LockManager | undefined {
  if (typeof navigator === "undefined") return undefined;
  const locks = navigator.locks;
  if (!locks || typeof locks.request !== "function") return undefined;
  return locks;
}

async function withFallbackRegistryLock<T>(fn: () => Promise<T>): Promise<T> {
  const prev = fallbackRegistryLockTail;
  let release!: () => void;
  const next = new Promise<void>((resolve) => {
    release = resolve;
  });
  fallbackRegistryLockTail = prev.then(() => next);
  await prev;
  try {
    return await fn();
  } finally {
    release();
  }
}

async function withRegistryLock<T>(fn: () => Promise<T>): Promise<T> {
  const locks = getWebLocks();
  if (locks) {
    return locks.request(REGISTRY_LOCK_NAME, () => fn());
  }
  return withFallbackRegistryLock(fn);
}

async function withCacheHold<T>(cacheName: string, fn: () => Promise<T>): Promise<T> {
  inFlightCaches.add(cacheName);
  try {
    const locks = getWebLocks();
    if (locks) {
      return await locks.request(`${CACHE_HOLD_LOCK_PREFIX}${cacheName}`, () => fn());
    }
    return await fn();
  } finally {
    inFlightCaches.delete(cacheName);
  }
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

function toStorageError(err: unknown): AreaDownloadError {
  if (err instanceof AreaDownloadError) return err;
  if (isQuotaError(err)) return new AreaDownloadError("quota", { cause: err });
  return new AreaDownloadError("storage", { cause: err });
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) {
    throw new AreaDownloadError("aborted");
  }
}

function reportProgress(
  onProgress: ((doneBytes: number, totalBytes: number) => void) | undefined,
  doneBytes: number,
  totalBytes: number,
): void {
  if (!onProgress) return;
  try {
    onProgress(doneBytes, totalBytes);
  } catch {
    // Ignore progress observer exceptions so a UI callback bug never corrupts downloads.
  }
}

function responseHeaders(res: Response): Headers | undefined {
  const contentType = res.headers?.get("content-type");
  if (!contentType) return undefined;
  return new Headers({ "content-type": contentType });
}

function makeCachedResponse(bytes: Uint8Array, headers?: Headers): Response {
  const body =
    bytes.byteOffset === 0 &&
    bytes.byteLength === bytes.buffer.byteLength &&
    bytes.buffer instanceof ArrayBuffer
      ? bytes.buffer
      : bytes.slice().buffer;
  return headers ? new Response(body, { status: 200, headers }) : new Response(body, { status: 200 });
}

function isValidAttributionJson(bytes: Uint8Array, headers?: Headers): boolean {
  if (bytes.byteLength === 0) return false;
  const contentType = headers?.get("content-type")?.toLowerCase();
  if (contentType && contentType.includes("text/html")) return false;
  try {
    const parsed: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    return parsed !== null && typeof parsed === "object";
  } catch {
    return false;
  }
}

function hasDuplicateManifestPaths(manifest: PackManifest): boolean {
  const seen = new Set<string>();
  for (const file of manifest.files) {
    if (seen.has(file.path)) return true;
    seen.add(file.path);
  }
  return false;
}

function assertNotRollback(nextBuiltAt: string, existingBuiltAt: string | undefined): void {
  const nextMs = Date.parse(nextBuiltAt);
  if (!Number.isFinite(nextMs)) {
    throw new AreaDownloadError("verification");
  }
  if (existingBuiltAt === undefined) return;
  const existingMs = Date.parse(existingBuiltAt);
  if (!Number.isFinite(existingMs) || nextMs < existingMs) {
    throw new AreaDownloadError("rollback");
  }
}

function laterTimestamp(a: string | undefined, b: string | undefined): string | undefined {
  if (a === undefined) return b;
  if (b === undefined) return a;
  return Date.parse(a) >= Date.parse(b) ? a : b;
}

function higherSequence(a: number | undefined, b: number | undefined): number | undefined {
  if (a === undefined) return b;
  if (b === undefined) return a;
  return Math.max(a, b);
}

function assertNotSequenceRollback(
  schemaVersion: number,
  nextSequence: number | undefined,
  existingSequence: number | undefined,
): void {
  // Once a pack has a v3 sequence floor, a missing sequence is a downgrade.
  if (existingSequence !== undefined) {
    if (
      schemaVersion !== 3 ||
      nextSequence === undefined ||
      !Number.isSafeInteger(nextSequence) ||
      nextSequence < existingSequence
    ) {
      throw new AreaDownloadError("rollback");
    }
    return;
  }
  if (schemaVersion === 3 && (nextSequence === undefined || !Number.isSafeInteger(nextSequence) || nextSequence < 1)) {
    throw new AreaDownloadError("rollback");
  }
}

function areaFloorIds(
  manifestPackId: string,
  area: Pick<DownloadableArea, "areaId" | "lineage">,
): string[] {
  const ids = new Set<string>([manifestPackId, area.areaId]);
  if (typeof area.lineage === "string" && area.lineage.length > 0) ids.add(area.lineage);
  return [...ids];
}

function sequenceFloorForArea(
  entries: readonly StoredDownloadedArea[],
  ids: readonly string[],
): number | undefined {
  let floor: number | undefined;
  for (const entry of entries) {
    if (entry.sequence === undefined) continue;
    if (!ids.includes(entry.packId) && !ids.includes(entry.areaId)) continue;
    floor = floor === undefined ? entry.sequence : Math.max(floor, entry.sequence);
  }
  return floor;
}

function readDurableFloor(store: AreaDownloadsDeps["store"], packId: string): PackRollbackFloor | undefined {
  try {
    return readPackRollbackFloor(store, packId);
  } catch (err) {
    throw new AreaDownloadError("storage", { cause: err });
  }
}

function durableFloorsForIds(
  store: AreaDownloadsDeps["store"],
  ids: readonly string[],
): { builtAt?: string; sequence?: number } {
  let builtAt: string | undefined;
  let sequence: number | undefined;
  for (const id of ids) {
    const durable = readDurableFloor(store, id);
    builtAt = laterTimestamp(builtAt, durable?.builtAt);
    sequence = higherSequence(sequence, durable?.sequence);
  }
  return { builtAt, sequence };
}

function assertIncomingPackFloors(
  store: AreaDownloadsDeps["store"],
  entries: readonly StoredDownloadedArea[],
  manifest: PackManifest,
  existingBuiltAt: string | undefined,
  area: Pick<DownloadableArea, "areaId" | "lineage">,
): void {
  // A v3 area may later be offered under a legacy lineage packId. Floors have
  // to follow every identifier for that area, not only the incoming manifest ID.
  const ids = areaFloorIds(manifest.packId, area);
  const durable = durableFloorsForIds(store, ids);
  assertNotRollback(manifest.builtAt, laterTimestamp(existingBuiltAt, durable.builtAt));
  assertNotSequenceRollback(
    manifest.schemaVersion,
    manifest.schemaVersion === 3 ? manifest.sequence : undefined,
    higherSequence(sequenceFloorForArea(entries, ids), durable.sequence),
  );
}

function persistAcceptedPackFloor(
  store: AreaDownloadsDeps["store"],
  manifest: PackManifest,
  area: Pick<DownloadableArea, "areaId" | "lineage">,
): void {
  const schemaVersion = manifest.schemaVersion;
  if (schemaVersion !== 1 && schemaVersion !== 2 && schemaVersion !== 3) {
    throw new AreaDownloadError("verification");
  }
  const floor: PackRollbackFloor = {
    builtAt: manifest.builtAt,
    schemaVersion,
    // Sequence is a signed v3 field. Legacy manifests never raise a sequence floor.
    ...(schemaVersion === 3 && manifest.sequence !== undefined ? { sequence: manifest.sequence } : {}),
  };
  try {
    for (const id of areaFloorIds(manifest.packId, area)) {
      acceptPackRollbackFloor(store, id, floor);
    }
  } catch (err) {
    if (err instanceof AreaDownloadError) throw err;
    throw new AreaDownloadError("rollback", { cause: err });
  }
}

function incomingV3IsExpired(manifest: PackManifest, now: string | undefined): boolean {
  if (manifest.schemaVersion !== 3 || !manifest.expires) return false;
  return Date.parse(manifest.expires) < Date.parse(now ?? new Date().toISOString());
}

function manifestMemorySource(manifestBytes: Uint8Array): PackSource {
  return {
    async getBytes(path: string) {
      if (path !== "manifest.json") throw new Error("missing-entry");
      return new Uint8Array(manifestBytes);
    },
    async getRange(path: string, start: number, endExclusive: number) {
      return (await this.getBytes(path)).subarray(start, endExclusive);
    },
  };
}

async function listCacheKeys(caches: CacheStorage): Promise<string[]> {
  try {
    return await caches.keys();
  } catch (err) {
    throw toStorageError(err);
  }
}

async function openAreaCache(caches: CacheStorage, cacheName: string): Promise<Cache> {
  try {
    return await caches.open(cacheName);
  } catch (err) {
    throw toStorageError(err);
  }
}

async function deleteAreaCacheStrict(caches: CacheStorage, cacheName: string): Promise<boolean> {
  if (!isAreaCacheName(cacheName)) return false;
  try {
    const deleted = await caches.delete(cacheName);
    if (!deleted && (await caches.has(cacheName))) {
      throw new AreaDownloadError("storage");
    }
    return deleted;
  } catch (err) {
    throw toStorageError(err);
  }
}

async function safeDeleteAreaCache(caches: CacheStorage, cacheName: string): Promise<void> {
  if (!isAreaCacheName(cacheName)) return;
  try {
    await caches.delete(cacheName);
  } catch {
    // Best-effort cleanup of transient or superseded caches.
  }
}

async function tryDeleteUnheldCache(
  caches: CacheStorage,
  cacheName: string,
  strict: boolean,
): Promise<"deleted" | "held" | "missing"> {
  if (!isAreaCacheName(cacheName)) return "missing";
  if (inFlightCaches.has(cacheName)) return "held";
  const locks = getWebLocks();
  if (locks) {
    return locks.request(
      `${CACHE_HOLD_LOCK_PREFIX}${cacheName}`,
      { ifAvailable: true },
      async (lock) => {
        if (!lock || inFlightCaches.has(cacheName)) return "held";
        if (strict) {
          const deleted = await deleteAreaCacheStrict(caches, cacheName);
          return deleted ? "deleted" : "missing";
        }
        try {
          const deleted = await caches.delete(cacheName);
          return deleted ? "deleted" : "missing";
        } catch {
          return "missing";
        }
      },
    );
  }
  if (strict) {
    const deleted = await deleteAreaCacheStrict(caches, cacheName);
    return deleted ? "deleted" : "missing";
  }
  try {
    const deleted = await caches.delete(cacheName);
    return deleted ? "deleted" : "missing";
  } catch {
    return "missing";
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
  const parsedBaseUrl = parseBaseUrl(deps.baseUrl, deps.expectedOrigin);
  const dirsByCacheName = new Map<string, string>();
  const areaLocks = new Map<string, Promise<void>>();
  const activeDownloadControllers = new Map<string, Set<AbortController>>();

  function registerDownloadController(areaId: string, controller: AbortController): () => void {
    let set = activeDownloadControllers.get(areaId);
    if (!set) {
      set = new Set<AbortController>();
      activeDownloadControllers.set(areaId, set);
    }
    set.add(controller);
    return () => {
      const current = activeDownloadControllers.get(areaId);
      if (!current) return;
      current.delete(controller);
      if (current.size === 0) {
        activeDownloadControllers.delete(areaId);
      }
    };
  }

  function abortActiveDownloads(areaId: string): void {
    const controllers = activeDownloadControllers.get(areaId);
    if (!controllers) return;
    for (const ctrl of [...controllers]) {
      ctrl.abort();
    }
  }

  async function withAreaLock<T>(areaId: string, fn: () => Promise<T>): Promise<T> {
    const prev = areaLocks.get(areaId) ?? Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = prev.then(() => next);
    areaLocks.set(areaId, tail);
    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (areaLocks.get(areaId) === tail) {
        areaLocks.delete(areaId);
      }
    }
  }

  async function fetchSameOriginResponse(
    url: URL,
    baseUrl: URL,
    signal: AbortSignal | undefined,
    optional: boolean,
  ): Promise<Response | null> {
    throwIfAborted(signal);
    let res: Response;
    const init: RequestInit = {
      cache: "no-store",
      credentials: "same-origin",
      referrerPolicy: "no-referrer",
      ...(signal ? { signal } : {}),
    };
    try {
      res = await deps.fetch(url.href, init);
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
    return res;
  }

  async function fetchSameOriginBytes(
    url: URL,
    baseUrl: URL,
    signal: AbortSignal | undefined,
    optional: boolean,
  ): Promise<{ bytes: Uint8Array; headers?: Headers } | null> {
    const res = await fetchSameOriginResponse(url, baseUrl, signal, optional);
    if (!res) return null;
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
      throw toStorageError(err);
    }
  }

  async function streamSameOriginIntoCache(
    url: URL,
    baseUrl: URL,
    signal: AbortSignal | undefined,
    cache: Cache,
    onChunk: (chunkBytes: number) => void,
  ): Promise<void> {
    const res = await fetchSameOriginResponse(url, baseUrl, signal, false);
    if (!res) {
      throw new AreaDownloadError("network");
    }
    const headers = responseHeaders(res);

    if (res.body && typeof res.body.getReader === "function") {
      const reader = res.body.getReader();
      let streamReadError: AreaDownloadError | null = null;
      const onAbort = () => {
        void reader.cancel().catch(() => {});
      };
      if (signal) {
        if (signal.aborted) {
          onAbort();
          throw new AreaDownloadError("aborted");
        }
        signal.addEventListener("abort", onAbort, { once: true });
      }
      const passThrough = new ReadableStream<Uint8Array>({
        async pull(controller) {
          if (signal?.aborted) {
            await reader.cancel().catch(() => {});
            streamReadError = new AreaDownloadError("aborted");
            controller.error(streamReadError);
            return;
          }
          let result: ReadableStreamReadResult<Uint8Array>;
          try {
            result = await reader.read();
          } catch (err) {
            streamReadError =
              signal?.aborted || isAbortError(err)
                ? new AreaDownloadError("aborted", { cause: err })
                : new AreaDownloadError("network", { cause: err });
            controller.error(streamReadError);
            return;
          }
          if (signal?.aborted) {
            await reader.cancel().catch(() => {});
            streamReadError = new AreaDownloadError("aborted");
            controller.error(streamReadError);
            return;
          }
          if (result.done) {
            controller.close();
            return;
          }
          if (result.value && result.value.byteLength > 0) {
            onChunk(result.value.byteLength);
            controller.enqueue(result.value);
          }
        },
        async cancel(reason) {
          await reader.cancel(reason).catch(() => {});
        },
      });
      const cachedRes = headers
        ? new Response(passThrough, { status: 200, headers })
        : new Response(passThrough, { status: 200 });
      try {
        await cache.put(url.href, cachedRes);
      } catch (err) {
        if (streamReadError) throw streamReadError;
        if (signal?.aborted || isAbortError(err)) {
          throw new AreaDownloadError("aborted", { cause: err });
        }
        throw toStorageError(err);
      } finally {
        signal?.removeEventListener("abort", onAbort);
        try {
          reader.releaseLock();
        } catch {
          // Ignore if reader is already released or has a pending cancel.
        }
      }
      if (streamReadError) throw streamReadError;
      throwIfAborted(signal);
      return;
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
    if (buf.byteLength > 0) {
      onChunk(buf.byteLength);
    }
    const cachedRes = headers
      ? new Response(buf, { status: 200, headers })
      : new Response(buf, { status: 200 });
    await putIntoCache(cache, url.href, cachedRes);
  }

  // Match a signed manifest's packId against the catalog areaId, or against the
  // catalog entry's declared lineage when a signed pack still carries a legacy slug
  // (for example `long-beach-wa` under its v3 `wa-...` catalog ID). Never accepts
  // an unrelated pack's ID.
  function matchesExpectedPackId(
    manifestPackId: string,
    area: Pick<DownloadableArea, "areaId" | "lineage">,
  ): boolean {
    return (
      manifestPackId === area.areaId ||
      (typeof area.lineage === "string" && area.lineage.length > 0 && manifestPackId === area.lineage)
    );
  }

  async function verifyManifestBytes(
    manifestBytes: Uint8Array,
    area: Pick<DownloadableArea, "areaId" | "lineage">,
  ): Promise<PackManifest> {
    const reader = createPackReader(manifestMemorySource(manifestBytes), {
      verifySignature: deps.verifySignature,
      verifyHybrid: deps.verifyHybrid,
      allowUnsigned: false,
      ...(deps.now ? { now: deps.now } : {}),
    });
    let manifest: PackManifest;
    try {
      manifest = await reader.readManifest();
    } catch (err) {
      if (err instanceof PackSignatureError) {
        throw new AreaDownloadError(err.reason === "unsigned" ? "unsigned" : "signature", {
          cause: err,
        });
      }
      throw new AreaDownloadError("verification", { cause: err });
    }
    if (!matchesExpectedPackId(manifest.packId, area) || hasDuplicateManifestPaths(manifest)) {
      throw new AreaDownloadError("verification");
    }
    if (manifest.schemaVersion === 3) {
      if (!deps.verifyHybrid || !deps.authorizeV3) throw new AreaDownloadError("verification");
      // Fresh downloads refuse an expired v3 pack. An already-installed expired
      // pack stays usable offline and reports stale to the caller.
      if (incomingV3IsExpired(manifest, deps.now)) {
        throw new AreaDownloadError("verification");
      }
    }
    return manifest;
  }

  async function runCleanupUnderRegistryLock(): Promise<{
    entries: StoredDownloadedArea[];
    result: AreaCleanupResult;
  }> {
    const readResult = readStoredDownloadRegistryWithStatus(deps.store);
    const entries = readResult.entries;
    const cacheKeys = await listCacheKeys(deps.caches);
    const cacheKeySet = new Set(cacheKeys);

    const liveEntries: StoredDownloadedArea[] = [];
    let removedEntries = 0;
    for (const entry of entries) {
      if (cacheKeySet.has(entry.cacheName)) {
        liveEntries.push(entry);
      } else {
        removedEntries += 1;
        dirsByCacheName.delete(entry.cacheName);
      }
    }

    if (readResult.ok && removedEntries > 0) {
      try {
        writeStoredDownloadRegistry(deps.store, liveEntries);
      } catch (err) {
        throw toStorageError(err);
      }
    }

    const referencedCaches = new Set(liveEntries.map((entry) => entry.cacheName));
    let deletedOrphanCaches = 0;
    let deletedStagingCaches = 0;

    for (const key of cacheKeys) {
      if (!isAreaCacheName(key)) continue;
      if (isStagingCacheName(key)) {
        const outcome = await tryDeleteUnheldCache(deps.caches, key, false);
        if (outcome === "deleted") {
          deletedStagingCaches += 1;
        }
      } else if (readResult.ok && isKnownLiveAreaCacheName(key) && !referencedCaches.has(key)) {
        const outcome = await tryDeleteUnheldCache(deps.caches, key, false);
        if (outcome === "deleted") {
          deletedOrphanCaches += 1;
          dirsByCacheName.delete(key);
        }
      }
    }

    return {
      entries: liveEntries,
      result: {
        removedEntries,
        deletedOrphanCaches,
        deletedStagingCaches,
      },
    };
  }

  async function list(): Promise<DownloadedArea[]> {
    try {
      const { entries } = await withRegistryLock(() => runCleanupUnderRegistryLock());
      return entries.map(toPublicDownloadedArea);
    } catch (err) {
      throw toStorageError(err);
    }
  }

  return {
    list,

    async totalBytes(): Promise<number> {
      const entries = await list();
      let sum = 0;
      for (const entry of entries) sum += entry.bytes;
      return sum;
    },

    async isDownloaded(areaId: string): Promise<boolean> {
      if (!isValidAreaId(areaId)) return false;
      const entries = readStoredDownloadRegistry(deps.store);
      const entry = entries.find((item) => item.areaId === areaId);
      if (!entry) return false;
      try {
        return await deps.caches.has(entry.cacheName);
      } catch (err) {
        throw toStorageError(err);
      }
    },

    async cleanup(): Promise<AreaCleanupResult> {
      try {
        const { result } = await withRegistryLock(() => runCleanupUnderRegistryLock());
        return result;
      } catch (err) {
        throw toStorageError(err);
      }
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

      const externalSignal = opts?.signal;
      throwIfAborted(externalSignal);
      if (typeof navigator !== "undefined" && navigator.onLine === false) {
        throw new AreaDownloadError("offline");
      }

      const internalCtrl = new AbortController();
      const combinedCtrl = new AbortController();
      const forwardAbort = () => combinedCtrl.abort();
      if (externalSignal?.aborted) {
        combinedCtrl.abort();
      } else if (externalSignal) {
        externalSignal.addEventListener("abort", forwardAbort, { once: true });
      }
      internalCtrl.signal.addEventListener("abort", forwardAbort, { once: true });
      const effectiveSignal = combinedCtrl.signal;
      const unregisterController = registerDownloadController(area.areaId, internalCtrl);

      try {
        return await withAreaLock(area.areaId, async () => {
          throwIfAborted(effectiveSignal);
          if (typeof navigator !== "undefined" && navigator.onLine === false) {
            throw new AreaDownloadError("offline");
          }

          const manifestUrl = resolvePackFileUrl("manifest.json", dirUrl, parsedBaseUrl);
          if (!manifestUrl) {
            throw new AreaDownloadError("invalid-area");
          }

          const fetchedManifest = await fetchSameOriginBytes(
            manifestUrl,
            parsedBaseUrl,
            effectiveSignal,
            false,
          );
          if (!fetchedManifest) {
            throw new AreaDownloadError("network");
          }
          const manifest = await verifyManifestBytes(fetchedManifest.bytes, area);

          // Fast-fail rollback check before downloading payload files.
          const initialEntries = readStoredDownloadRegistry(deps.store);
          const initialExisting = initialEntries.find((entry) => entry.areaId === area.areaId);
          assertIncomingPackFloors(deps.store, initialEntries, manifest, initialExisting?.builtAt, area);

          const stagingName = areaStagingCacheName(area.areaId, randomHexToken());
          const stagedUrls: string[] = [];

          return await withCacheHold(stagingName, async () => {
            try {
              throwIfAborted(effectiveSignal);
              const stagingCache = await openAreaCache(deps.caches, stagingName);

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

              const attributionListed = manifest.files.some(
                (file) => file.path === "attribution.json",
              );
              if (!attributionListed) {
                // Unlisted, so never hash-verified: About shows its notes as plain text only
                // (no agency heading or quote; see resolvePackCredits in adapter/packCredits.ts).
                const attrUrl = resolvePackFileUrl("attribution.json", dirUrl, parsedBaseUrl);
                if (attrUrl) {
                  const fetchedAttr = await fetchSameOriginBytes(
                    attrUrl,
                    parsedBaseUrl,
                    effectiveSignal,
                    true,
                  );
                  if (
                    fetchedAttr &&
                    isValidAttributionJson(fetchedAttr.bytes, fetchedAttr.headers)
                  ) {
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
              reportProgress(opts?.onProgress, doneBytes, totalBytes);

              for (const file of manifest.files) {
                throwIfAborted(effectiveSignal);
                const fileUrl = resolvePackFileUrl(file.path, dirUrl, parsedBaseUrl);
                if (!fileUrl) {
                  throw new AreaDownloadError("verification");
                }
                const fileStartDone = doneBytes;
                let fileReceived = 0;
                await streamSameOriginIntoCache(
                  fileUrl,
                  parsedBaseUrl,
                  effectiveSignal,
                  stagingCache,
                  (chunkBytes) => {
                    fileReceived += chunkBytes;
                    const nextDone = Math.min(
                      totalBytes,
                      fileStartDone + Math.min(file.bytes, fileReceived),
                    );
                    if (nextDone > doneBytes) {
                      doneBytes = nextDone;
                      reportProgress(opts?.onProgress, doneBytes, totalBytes);
                    }
                  },
                );
                stagedUrls.push(fileUrl.href);
                const targetDone = Math.min(totalBytes, fileStartDone + file.bytes);
                if (targetDone > doneBytes) {
                  doneBytes = targetDone;
                  reportProgress(opts?.onProgress, doneBytes, totalBytes);
                }
              }

              throwIfAborted(effectiveSignal);

              // Verify the staged cache through core's PackReader (signature + byte lengths + SHA-256).
              const stagingSource = createCachePackSource({
                caches: deps.caches,
                cacheName: stagingName,
                baseUrl: parsedBaseUrl,
                getDirUrl: () => dirUrl.href,
              });
              const stagingReader = createPackReader(stagingSource, {
                verifySignature: deps.verifySignature,
                verifyHybrid: deps.verifyHybrid,
                allowUnsigned: false,
                ...(deps.now ? { now: deps.now } : {}),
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
              if (
                !matchesExpectedPackId(verifiedManifest.packId, area) ||
                hasDuplicateManifestPaths(verifiedManifest)
              ) {
                throw new AreaDownloadError("verification");
              }
              const verification = await stagingReader.verifyFiles(verifiedManifest);
              if (!verification.ok) {
                throw new AreaDownloadError("verification");
              }
              if (verifiedManifest.schemaVersion === 3) {
                if (!deps.authorizeV3) throw new AreaDownloadError("verification");
                const freshness = await stagingReader.readFreshness();
                if (freshness === "stale" || incomingV3IsExpired(verifiedManifest, deps.now)) {
                  throw new AreaDownloadError("verification");
                }
                try {
                  await deps.authorizeV3(verifiedManifest, stagingSource);
                } catch (err) {
                  throw new AreaDownloadError("verification", { cause: err });
                }
              }

              throwIfAborted(effectiveSignal);

              // Atomic versioned commit: copy verified files into a brand-new per-version cache
              // so any existing version stays completely untouched until the registry flips.
              let liveName = areaCacheName(area.areaId, randomHexToken());
              if (initialExisting && liveName === initialExisting.cacheName) {
                liveName = areaCacheName(area.areaId, randomHexToken());
              }

              let previousCacheName: string | undefined;
              let committedEntry!: StoredDownloadedArea;

              await withCacheHold(liveName, async () => {
                let committed = false;
                try {
                  const liveCache = await openAreaCache(deps.caches, liveName);
                  for (const url of stagedUrls) {
                    throwIfAborted(effectiveSignal);
                    const stagedRes = await stagingCache.match(url);
                    if (!stagedRes) {
                      throw new AreaDownloadError("verification");
                    }
                    await putIntoCache(liveCache, url, stagedRes);
                    await stagingCache.delete(url).catch(() => {});
                  }

                  throwIfAborted(effectiveSignal);

                  await withRegistryLock(async () => {
                    throwIfAborted(effectiveSignal);
                    const freshEntries = readStoredDownloadRegistry(deps.store);
                    const freshExisting = freshEntries.find(
                      (item) => item.areaId === area.areaId,
                    );
                    assertIncomingPackFloors(
                      deps.store,
                      freshEntries,
                      verifiedManifest,
                      freshExisting?.builtAt,
                      area,
                    );

                    committedEntry = {
                      areaId: area.areaId,
                      name: area.name,
                      packId: verifiedManifest.packId,
                      builtAt: verifiedManifest.builtAt,
                      bytes: totalBytes,
                      files: verifiedManifest.files.length + extraFilesCount,
                      cacheName: liveName,
                      ...(verifiedManifest.schemaVersion === 3 && verifiedManifest.sequence !== undefined
                        ? { sequence: verifiedManifest.sequence }
                        : {}),
                    };

                    const updatedEntries = [
                      ...freshEntries.filter((item) => item.areaId !== area.areaId),
                      committedEntry,
                    ];
                    try {
                      persistAcceptedPackFloor(deps.store, verifiedManifest, area);
                      writeStoredDownloadRegistry(deps.store, updatedEntries);
                    } catch (err) {
                      throw toStorageError(err);
                    }

                    committed = true;
                    if (freshExisting && freshExisting.cacheName !== liveName) {
                      previousCacheName = freshExisting.cacheName;
                    }
                    dirsByCacheName.set(liveName, dirUrl.href);
                  });
                } catch (err) {
                  if (!committed) {
                    await safeDeleteAreaCache(deps.caches, liveName);
                    dirsByCacheName.delete(liveName);
                  }
                  throw err;
                }
              });

              await safeDeleteAreaCache(deps.caches, stagingName);
              if (previousCacheName) {
                await safeDeleteAreaCache(deps.caches, previousCacheName);
                dirsByCacheName.delete(previousCacheName);
              }

              return toPublicDownloadedArea(committedEntry);
            } catch (err) {
              await safeDeleteAreaCache(deps.caches, stagingName);
              if (err instanceof AreaDownloadError) throw err;
              if (effectiveSignal.aborted || isAbortError(err)) {
                throw new AreaDownloadError("aborted", { cause: err });
              }
              throw toStorageError(err);
            }
          });
        });
      } catch (err) {
        if (err instanceof AreaDownloadError) throw err;
        if (effectiveSignal.aborted || isAbortError(err)) {
          throw new AreaDownloadError("aborted", { cause: err });
        }
        throw toStorageError(err);
      } finally {
        unregisterController();
        externalSignal?.removeEventListener("abort", forwardAbort);
        internalCtrl.signal.removeEventListener("abort", forwardAbort);
      }
    },

    async remove(areaId: string): Promise<{ removed: boolean; wasActive: boolean }> {
      if (!isValidAreaId(areaId)) {
        return { removed: false, wasActive: false };
      }

      // Immediately cancel any in-flight download of this area in this tab (m4).
      abortActiveDownloads(areaId);

      try {
        return await withAreaLock(areaId, () =>
          withRegistryLock(async () => {
            const entries = readStoredDownloadRegistry(deps.store);
            const existing = entries.find((entry) => entry.areaId === areaId);
            const allKeys = await listCacheKeys(deps.caches);

            const cachesToDelete = new Set<string>();
            for (const key of allKeys) {
              if (cacheBelongsToArea(key, areaId)) {
                cachesToDelete.add(key);
              }
            }
            if (existing) {
              cachesToDelete.add(existing.cacheName);
            }

            if (!existing && cachesToDelete.size === 0) {
              return { removed: false, wasActive: false };
            }

            let deletedAnyCache = false;
            for (const cacheName of cachesToDelete) {
              if (isStagingCacheName(cacheName) || (existing && cacheName !== existing.cacheName) || !existing) {
                const outcome = await tryDeleteUnheldCache(deps.caches, cacheName, true);
                if (outcome === "deleted") {
                  deletedAnyCache = true;
                  dirsByCacheName.delete(cacheName);
                }
              } else {
                const deleted = await deleteAreaCacheStrict(deps.caches, cacheName);
                if (deleted) {
                  deletedAnyCache = true;
                }
                dirsByCacheName.delete(cacheName);
              }
            }

            if (existing) {
              try {
                writeStoredDownloadRegistry(
                  deps.store,
                  entries.filter((entry) => entry.areaId !== areaId),
                );
              } catch (err) {
                throw toStorageError(err);
              }

              const wasActive = deps.activeAreaId() === areaId;
              if (wasActive) {
                removeStoredAreaChoice();
                try {
                  deps.onActiveRemoved();
                } catch {
                  // Deletion already succeeded; do not reject on caller callback failure.
                }
              }
              return { removed: true, wasActive };
            }

            return { removed: deletedAnyCache, wasActive: false };
          }),
        );
      } catch (err) {
        throw toStorageError(err);
      }
    },

    packSource(areaId: string): PackSource | undefined {
      if (!parsedBaseUrl || !isValidAreaId(areaId)) return undefined;
      const entries = readStoredDownloadRegistry(deps.store);
      const entry = entries.find((item) => item.areaId === areaId);
      if (!entry) return undefined;
      const cacheName = entry.cacheName;
      return createCachePackSource({
        caches: deps.caches,
        cacheName,
        baseUrl: parsedBaseUrl,
        getDirUrl: () => dirsByCacheName.get(cacheName),
        setDirUrl: (dirUrl) => {
          dirsByCacheName.set(cacheName, dirUrl);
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
