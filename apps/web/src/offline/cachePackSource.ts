import type { PackSource } from "@evacup/core";

export const AREA_CACHE_PREFIX = "evacup-area-";
export const AREA_STAGING_CACHE_PREFIX = "evacup-area-staging__";
const LEGACY_AREA_STAGING_CACHE_PREFIX = "evacup-area-staging-";

const DIR_SEGMENT_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/;
const VERSION_TOKEN_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;

export function areaCacheName(areaId: string, version?: string): string {
  return version ? `${AREA_CACHE_PREFIX}${areaId}__${version}` : `${AREA_CACHE_PREFIX}${areaId}`;
}

export function areaStagingCacheName(areaId: string, token?: string): string {
  return token
    ? `${AREA_STAGING_CACHE_PREFIX}${areaId}__${token}`
    : `${AREA_STAGING_CACHE_PREFIX}${areaId}`;
}

export function isAreaCacheName(cacheName: string): boolean {
  return cacheName.startsWith(AREA_CACHE_PREFIX);
}

export function isStagingCacheName(cacheName: string): boolean {
  return (
    cacheName.startsWith(AREA_STAGING_CACHE_PREFIX) ||
    cacheName.startsWith(LEGACY_AREA_STAGING_CACHE_PREFIX)
  );
}

export function isValidLiveCacheNameForArea(cacheName: string, areaId: string): boolean {
  if (isStagingCacheName(cacheName)) return false;
  if (cacheName === `${AREA_CACHE_PREFIX}${areaId}`) return true;
  const versionedPrefix = `${AREA_CACHE_PREFIX}${areaId}__`;
  if (!cacheName.startsWith(versionedPrefix)) return false;
  const token = cacheName.slice(versionedPrefix.length);
  return VERSION_TOKEN_PATTERN.test(token);
}

const LIVE_AREA_ID_SEGMENT = /^[a-z0-9][a-z0-9-]{0,63}$/;

export function isKnownLiveAreaCacheName(cacheName: string): boolean {
  if (!cacheName.startsWith(AREA_CACHE_PREFIX) || isStagingCacheName(cacheName)) return false;
  const rest = cacheName.slice(AREA_CACHE_PREFIX.length);
  const sep = rest.indexOf("__");
  if (sep < 0) {
    return LIVE_AREA_ID_SEGMENT.test(rest) && rest !== "staging" && !rest.startsWith("staging-");
  }
  const areaId = rest.slice(0, sep);
  const token = rest.slice(sep + 2);
  return (
    LIVE_AREA_ID_SEGMENT.test(areaId) &&
    areaId !== "staging" &&
    !areaId.startsWith("staging-") &&
    VERSION_TOKEN_PATTERN.test(token)
  );
}

export function cacheBelongsToArea(cacheName: string, areaId: string): boolean {
  if (isValidLiveCacheNameForArea(cacheName, areaId)) return true;
  if (cacheName === `${LEGACY_AREA_STAGING_CACHE_PREFIX}${areaId}`) return true;
  if (cacheName === `${AREA_STAGING_CACHE_PREFIX}${areaId}`) return true;
  if (cacheName.startsWith(`${AREA_STAGING_CACHE_PREFIX}${areaId}__`)) return true;
  return false;
}

function resolveExpectedOrigin(expectedOrigin?: string): string | null | undefined {
  if (expectedOrigin !== undefined) {
    if (typeof expectedOrigin !== "string" || expectedOrigin.trim().length === 0) return null;
    try {
      const parsed = new URL(expectedOrigin);
      if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || parsed.origin === "null") {
        return null;
      }
      return parsed.origin;
    } catch {
      return null;
    }
  }
  const locOrigin =
    typeof globalThis.location === "object" && globalThis.location !== null
      ? globalThis.location.origin
      : undefined;
  if (typeof locOrigin === "string" && locOrigin.length > 0 && locOrigin !== "null") {
    return locOrigin;
  }
  return undefined;
}

export function parseBaseUrl(baseUrl: unknown, expectedOrigin?: string): URL | null {
  if (typeof baseUrl !== "string" || baseUrl.trim().length === 0) return null;
  let parsed: URL;
  try {
    parsed = new URL(baseUrl);
    if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || parsed.origin === "null") {
      return null;
    }
  } catch {
    return null;
  }
  const requiredOrigin = resolveExpectedOrigin(expectedOrigin);
  if (requiredOrigin === null) return null;
  if (requiredOrigin !== undefined && parsed.origin !== requiredOrigin) {
    return null;
  }
  return parsed;
}

/**
 * Validate a relative same-origin pack directory:
 * - starts with "packs/", ends with "/", at least one segment beneath "packs/"
 * - no scheme, no "..", no query/hash, no backslashes, no percent escapes, no whitespace
 * - resolves strictly to the same origin as baseUrl
 */
export function resolvePackDirUrl(dir: unknown, baseUrl: URL): URL | null {
  if (typeof dir !== "string") return null;
  if (!dir.startsWith("packs/") || !dir.endsWith("/") || dir.length <= "packs/".length) return null;
  if (
    dir.includes("..") ||
    dir.includes("?") ||
    dir.includes("#") ||
    dir.includes("\\") ||
    dir.includes(":") ||
    dir.includes("%") ||
    dir.includes("//") ||
    /[\s\u0000-\u001f\u007f]/.test(dir)
  ) {
    return null;
  }
  const segments = dir.slice(0, -1).split("/");
  if (segments.length < 2 || segments[0] !== "packs") return null;
  for (const segment of segments) {
    if (!segment || segment === "." || segment === ".." || !DIR_SEGMENT_PATTERN.test(segment)) {
      return null;
    }
  }
  try {
    const resolved = new URL(dir, baseUrl);
    if (
      resolved.origin !== baseUrl.origin ||
      resolved.search !== "" ||
      resolved.hash !== "" ||
      !resolved.href.endsWith("/")
    ) {
      return null;
    }
    return resolved;
  } catch {
    return null;
  }
}

export function resolvePackFileUrl(filePath: string, dirUrl: URL, baseUrl: URL): URL | null {
  if (typeof filePath !== "string" || filePath.length === 0) return null;
  if (
    filePath.startsWith("/") ||
    filePath.includes("?") ||
    filePath.includes("#") ||
    filePath.includes("\\") ||
    filePath.includes("://") ||
    filePath.includes("%") ||
    /[\u0000-\u001f\u007f]/.test(filePath)
  ) {
    return null;
  }
  const segments = filePath.split("/");
  for (const segment of segments) {
    if (!segment || segment === "." || segment === "..") return null;
  }
  try {
    const resolved = new URL(filePath, dirUrl);
    if (
      resolved.origin !== baseUrl.origin ||
      resolved.search !== "" ||
      resolved.hash !== "" ||
      !resolved.href.startsWith(dirUrl.href)
    ) {
      return null;
    }
    return resolved;
  } catch {
    return null;
  }
}

async function discoverDirUrlFromCache(cache: Cache, baseUrl: URL): Promise<string | null> {
  const requests = await cache.keys();
  if (requests.length === 0) return null;
  const urls: string[] = [];
  for (const req of requests) {
    try {
      const parsed = new URL(req.url);
      if (parsed.origin !== baseUrl.origin || parsed.search !== "" || parsed.hash !== "") continue;
      urls.push(parsed.href);
    } catch {
      continue;
    }
  }
  if (urls.length === 0) return null;
  const manifestUrls = urls
    .filter((href) => href.endsWith("/manifest.json"))
    .sort((a, b) => a.length - b.length);
  for (const manifestHref of manifestUrls) {
    const prefix = manifestHref.slice(0, manifestHref.length - "manifest.json".length);
    if (urls.every((href) => href.startsWith(prefix))) {
      return prefix;
    }
  }
  return null;
}

export interface CachePackSourceOptions {
  caches: CacheStorage;
  cacheName: string;
  baseUrl: URL;
  getDirUrl: () => string | undefined;
  setDirUrl?: (dirUrl: string) => void;
}

export function createCachePackSource(opts: CachePackSourceOptions): PackSource {
  const { caches, cacheName, baseUrl, getDirUrl, setDirUrl } = opts;

  async function matchResponse(path: string): Promise<Response> {
    if (!(await caches.has(cacheName))) {
      throw new Error("missing-cache");
    }
    const cache = await caches.open(cacheName);
    let dirHref = getDirUrl();
    if (!dirHref) {
      const discovered = await discoverDirUrlFromCache(cache, baseUrl);
      if (!discovered) throw new Error("missing-entry");
      dirHref = discovered;
      setDirUrl?.(discovered);
    }
    let dirUrl: URL;
    try {
      dirUrl = new URL(dirHref);
    } catch {
      throw new Error("invalid-path");
    }
    if (dirUrl.origin !== baseUrl.origin || !dirUrl.href.endsWith("/")) {
      throw new Error("invalid-path");
    }
    const fileUrl = resolvePackFileUrl(path, dirUrl, baseUrl);
    if (!fileUrl) {
      throw new Error("invalid-path");
    }
    const res = await cache.match(fileUrl.href);
    if (!res) {
      throw new Error("missing-entry");
    }
    return res;
  }

  async function getBytes(path: string): Promise<Uint8Array> {
    const res = await matchResponse(path);
    return new Uint8Array(await res.arrayBuffer());
  }

  async function getRange(path: string, start: number, endExclusive: number): Promise<Uint8Array> {
    if (
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(endExclusive) ||
      start < 0 ||
      endExclusive < start
    ) {
      throw new Error("invalid-range");
    }
    const res = await matchResponse(path);
    if (typeof res.blob === "function") {
      const blob = await res.blob();
      const sliced = blob.slice(start, endExclusive);
      if (typeof sliced.arrayBuffer === "function") {
        return new Uint8Array(await sliced.arrayBuffer());
      }
    }
    const bytes = new Uint8Array(await res.arrayBuffer());
    return bytes.subarray(start, endExclusive);
  }

  return { getBytes, getRange };
}
