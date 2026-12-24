import type { KeyValueStore } from "../adapter/storage";
import {
  AREA_CACHE_PREFIX,
  areaCacheName,
  isValidLiveCacheNameForArea,
} from "./cachePackSource";

export const DOWNLOADS_STORAGE_KEY = "evacup.downloads.v1";

export const AREA_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;

export interface DownloadedArea {
  areaId: string;
  name: string;
  packId: string;
  builtAt: string;
  bytes: number;
  files: number;
}

export interface StoredDownloadedArea extends DownloadedArea {
  cacheName: string;
  /** Schema v3 sequence. Absent for v1/v2 packs; never copied from a legacy manifest. */
  sequence?: number;
}

export function isValidAreaId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    AREA_ID_PATTERN.test(value) &&
    value !== "staging" &&
    !value.startsWith("staging-")
  );
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isValidTimestampString(value: unknown): value is string {
  return isNonEmptyString(value) && Number.isFinite(Date.parse(value));
}

function parseStoredDownloadedArea(value: unknown): StoredDownloadedArea | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const rec = value as Record<string, unknown>;
  if (
    !isValidAreaId(rec.areaId) ||
    !isNonEmptyString(rec.name) ||
    !isNonEmptyString(rec.packId) ||
    !isValidTimestampString(rec.builtAt) ||
    !isNonNegativeInt(rec.bytes) ||
    !isNonNegativeInt(rec.files)
  ) {
    return null;
  }
  let cacheName: string;
  if (rec.cacheName === undefined) {
    cacheName = areaCacheName(rec.areaId);
  } else if (
    typeof rec.cacheName === "string" &&
    rec.cacheName.startsWith(AREA_CACHE_PREFIX) &&
    isValidLiveCacheNameForArea(rec.cacheName, rec.areaId)
  ) {
    cacheName = rec.cacheName;
  } else {
    return null;
  }
  const sequence = rec.sequence;
  if (sequence !== undefined && (!Number.isSafeInteger(sequence) || (sequence as number) < 1)) {
    return null;
  }
  return {
    areaId: rec.areaId,
    name: rec.name,
    packId: rec.packId,
    builtAt: rec.builtAt,
    bytes: rec.bytes,
    files: rec.files,
    cacheName,
    ...(typeof sequence === "number" ? { sequence } : {}),
  };
}

export function toPublicDownloadedArea(entry: DownloadedArea): DownloadedArea {
  return {
    areaId: entry.areaId,
    name: entry.name,
    packId: entry.packId,
    builtAt: entry.builtAt,
    bytes: entry.bytes,
    files: entry.files,
  };
}

export function sortDownloadedAreas(entries: readonly DownloadedArea[]): DownloadedArea[] {
  return entries
    .map(toPublicDownloadedArea)
    .sort(
      (a, b) =>
        a.name.localeCompare(b.name, "en") ||
        (a.areaId < b.areaId ? -1 : a.areaId > b.areaId ? 1 : 0),
    );
}

export function sortStoredDownloadedAreas(
  entries: readonly StoredDownloadedArea[],
): StoredDownloadedArea[] {
  return entries
    .map((entry) => ({
      areaId: entry.areaId,
      name: entry.name,
      packId: entry.packId,
      builtAt: entry.builtAt,
      bytes: entry.bytes,
      files: entry.files,
      cacheName: entry.cacheName,
      ...(entry.sequence !== undefined ? { sequence: entry.sequence } : {}),
    }))
    .sort(
      (a, b) =>
        a.name.localeCompare(b.name, "en") ||
        (a.areaId < b.areaId ? -1 : a.areaId > b.areaId ? 1 : 0),
    );
}

export interface StoredDownloadRegistryReadResult {
  readonly ok: boolean;
  readonly entries: StoredDownloadedArea[];
}

export function readStoredDownloadRegistryWithStatus(
  store: KeyValueStore,
): StoredDownloadRegistryReadResult {
  let raw: string | null;
  try {
    raw = store.get(DOWNLOADS_STORAGE_KEY);
  } catch {
    return { ok: false, entries: [] };
  }
  if (raw == null) return { ok: true, entries: [] };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, entries: [] };
  }
  if (!Array.isArray(parsed)) return { ok: false, entries: [] };
  const byId = new Map<string, StoredDownloadedArea>();
  for (const item of parsed) {
    const entry = parseStoredDownloadedArea(item);
    if (entry) byId.set(entry.areaId, entry);
  }
  return { ok: true, entries: sortStoredDownloadedAreas([...byId.values()]) };
}

export function readStoredDownloadRegistry(store: KeyValueStore): StoredDownloadedArea[] {
  return readStoredDownloadRegistryWithStatus(store).entries;
}

export function writeStoredDownloadRegistry(
  store: KeyValueStore,
  entries: readonly StoredDownloadedArea[],
): void {
  const normalized = sortStoredDownloadedAreas(entries);
  store.set(DOWNLOADS_STORAGE_KEY, JSON.stringify(normalized));
}

export function readDownloadRegistry(store: KeyValueStore): DownloadedArea[] {
  return readStoredDownloadRegistry(store).map(toPublicDownloadedArea);
}

export function writeDownloadRegistry(
  store: KeyValueStore,
  entries: readonly DownloadedArea[],
): void {
  writeStoredDownloadRegistry(
    store,
    entries.map((entry) => ({
      ...toPublicDownloadedArea(entry),
      cacheName:
        "cacheName" in entry &&
        typeof (entry as Partial<StoredDownloadedArea>).cacheName === "string"
          ? (entry as StoredDownloadedArea).cacheName
          : areaCacheName(entry.areaId),
    })),
  );
}
