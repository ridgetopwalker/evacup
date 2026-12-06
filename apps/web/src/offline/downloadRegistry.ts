import type { KeyValueStore } from "../adapter/storage";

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

export function isValidAreaId(value: unknown): value is string {
  return typeof value === "string" && AREA_ID_PATTERN.test(value);
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function parseDownloadedArea(value: unknown): DownloadedArea | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const rec = value as Record<string, unknown>;
  if (
    !isValidAreaId(rec.areaId) ||
    !isNonEmptyString(rec.name) ||
    !isNonEmptyString(rec.packId) ||
    !isNonEmptyString(rec.builtAt) ||
    !isNonNegativeInt(rec.bytes) ||
    !isNonNegativeInt(rec.files)
  ) {
    return null;
  }
  return {
    areaId: rec.areaId,
    name: rec.name,
    packId: rec.packId,
    builtAt: rec.builtAt,
    bytes: rec.bytes,
    files: rec.files,
  };
}

export function sortDownloadedAreas(entries: readonly DownloadedArea[]): DownloadedArea[] {
  return entries
    .map((entry) => ({
      areaId: entry.areaId,
      name: entry.name,
      packId: entry.packId,
      builtAt: entry.builtAt,
      bytes: entry.bytes,
      files: entry.files,
    }))
    .sort((a, b) => a.name.localeCompare(b.name, "en") || (a.areaId < b.areaId ? -1 : a.areaId > b.areaId ? 1 : 0));
}

export function readDownloadRegistry(store: KeyValueStore): DownloadedArea[] {
  let raw: string | null;
  try {
    raw = store.get(DOWNLOADS_STORAGE_KEY);
  } catch {
    return [];
  }
  if (raw == null) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const byId = new Map<string, DownloadedArea>();
  for (const item of parsed) {
    const entry = parseDownloadedArea(item);
    if (entry) byId.set(entry.areaId, entry);
  }
  return sortDownloadedAreas([...byId.values()]);
}

export function writeDownloadRegistry(store: KeyValueStore, entries: readonly DownloadedArea[]): void {
  const normalized = sortDownloadedAreas(entries);
  store.set(DOWNLOADS_STORAGE_KEY, JSON.stringify(normalized));
}
