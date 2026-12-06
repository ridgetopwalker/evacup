import type { PackSource } from "@evacup/core";

export const AREA_CACHE_PREFIX = "evacup-area-";
export const AREA_STAGING_CACHE_PREFIX = "evacup-area-staging-";

const DIR_SEGMENT_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/;

export function areaCacheName(areaId: string): string {
  return `${AREA_CACHE_PREFIX}${areaId}`;
}

export function areaStagingCacheName(areaId: string): string {
  return `${AREA_STAGING_CACHE_PREFIX}${areaId}`;
}

export function parseBaseUrl(baseUrl: unknown): URL | null {
  if (typeof baseUrl !== "string" || baseUrl.trim().length === 0) return null;
  try {
    const parsed = new URL(baseUrl);
    if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || parsed.origin === "null") {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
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

  async function getBytes(path: string): Promise<Uint8Array> {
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
    const bytes = await getBytes(path);
    return bytes.slice(start, endExclusive);
  }

  return { getBytes, getRange };
}
