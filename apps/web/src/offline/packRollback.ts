/**
 * Durable per-pack rollback floors. These high-water marks live outside the
 * downloaded-area registry so removing and reinstalling an area cannot erase
 * the last accepted builtAt or schemaVersion 3 sequence.
 */
import type { KeyValueStore } from "../adapter/storage";

export const PACK_ROLLBACK_STORAGE_KEY = "evacup.pack.rollback.v1";

export interface PackRollbackFloor {
  readonly builtAt: string;
  readonly schemaVersion: 1 | 2 | 3;
  /** Present only after a schemaVersion 3 pack was accepted. */
  readonly sequence?: number;
}

export interface PackRollbackReadResult {
  readonly ok: boolean;
  readonly floors: Readonly<Record<string, PackRollbackFloor>>;
}

function isPositiveSequence(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1;
}

function parseFloor(value: unknown): PackRollbackFloor | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const rec = value as Record<string, unknown>;
  if (typeof rec.builtAt !== "string" || !Number.isFinite(Date.parse(rec.builtAt))) return null;
  if (rec.schemaVersion !== 1 && rec.schemaVersion !== 2 && rec.schemaVersion !== 3) return null;
  if (rec.sequence !== undefined && !isPositiveSequence(rec.sequence)) return null;
  // Sequence is a v3 field. A stored sequence on a legacy floor is unreadable.
  if (rec.schemaVersion !== 3 && rec.sequence !== undefined) return null;
  if (rec.schemaVersion === 3 && rec.sequence === undefined) return null;
  return {
    builtAt: rec.builtAt,
    schemaVersion: rec.schemaVersion,
    ...(typeof rec.sequence === "number" ? { sequence: rec.sequence } : {}),
  };
}

export function readPackRollbackFloors(store: KeyValueStore): PackRollbackReadResult {
  let raw: string | null;
  try {
    raw = store.get(PACK_ROLLBACK_STORAGE_KEY);
  } catch {
    return { ok: false, floors: {} };
  }
  if (raw == null) return { ok: true, floors: {} };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, floors: {} };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, floors: {} };
  }
  const floors: Record<string, PackRollbackFloor> = Object.create(null);
  for (const [packId, value] of Object.entries(parsed as Record<string, unknown>)) {
    const floor = parseFloor(value);
    if (!packId || !floor) return { ok: false, floors: {} };
    floors[packId] = floor;
  }
  return { ok: true, floors };
}

export function readPackRollbackFloor(
  store: KeyValueStore,
  packId: string,
): PackRollbackFloor | undefined {
  const result = readPackRollbackFloors(store);
  if (!result.ok) {
    throw new Error("Pack rollback history is unreadable");
  }
  return result.floors[packId];
}

/** Raises the floor for packId. Never lowers builtAt or sequence, and never stores a legacy sequence. */
export function acceptPackRollbackFloor(
  store: KeyValueStore,
  packId: string,
  next: PackRollbackFloor,
): void {
  const parsed = parseFloor(next);
  if (!packId || !parsed) {
    throw new Error("Pack rollback floor is invalid");
  }
  const current = readPackRollbackFloor(store, packId);
  if (current) {
    if (Date.parse(parsed.builtAt) < Date.parse(current.builtAt)) {
      throw new Error("Pack build predates the trusted minimum");
    }
    if (current.sequence !== undefined) {
      if (parsed.schemaVersion !== 3 || parsed.sequence === undefined || parsed.sequence < current.sequence) {
        throw new Error("Pack sequence predates the trusted minimum");
      }
    }
  }
  const floors = { ...readPackRollbackFloors(store).floors, [packId]: parsed };
  store.set(PACK_ROLLBACK_STORAGE_KEY, JSON.stringify(floors));
}
