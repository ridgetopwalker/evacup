import { constants } from "node:fs";
import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import { isRecord, isTimestamp } from "@evacup/core";
import { isTrustId } from "@evacup/trust";

interface PackFloor {
  readonly schemaVersion: number;
  readonly sequence?: number;
  readonly builtAt: string;
}

export interface MirrorState {
  readonly rootVersion: number;
  readonly catalogVersion: number;
  readonly packs: Record<string, PackFloor>;
  readonly overlays: Record<string, number>;
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1;
}

function parsePackFloor(value: unknown): PackFloor | null {
  if (!isRecord(value) || !isTimestamp(value.builtAt)
    || Object.keys(value).some((field) => !["schemaVersion", "sequence", "builtAt"].includes(field))) return null;
  const { schemaVersion, builtAt, sequence } = value;
  if (schemaVersion === 3 && isPositiveInteger(sequence)) return { schemaVersion, builtAt, sequence };
  if ((schemaVersion === 1 || schemaVersion === 2) && sequence === undefined) return { schemaVersion, builtAt };
  return null;
}

export function parseMirrorState(record: unknown): MirrorState | null {
  if (!isRecord(record) || !isPositiveInteger(record.rootVersion) || !isPositiveInteger(record.catalogVersion)
    || !isRecord(record.packs) || !isRecord(record.overlays)
    || Object.keys(record).some((field) => !["rootVersion", "catalogVersion", "packs", "overlays"].includes(field))) {
    return null;
  }
  const packs: Record<string, PackFloor> = Object.create(null);
  for (const [packId, floor] of Object.entries(record.packs)) {
    if (!isTrustId(packId)) return null;
    const parsed = parsePackFloor(floor);
    if (!parsed) return null;
    packs[packId] = parsed;
  }
  const overlays: Record<string, number> = Object.create(null);
  for (const [overlayKey, sequence] of Object.entries(record.overlays)) {
    const parts = overlayKey.split("/");
    if (parts.length !== 2 || !parts.every(isTrustId) || !Object.hasOwn(packs, parts[0])
      || !isPositiveInteger(sequence)) return null;
    overlays[overlayKey] = sequence;
  }
  return {
    rootVersion: record.rootVersion,
    catalogVersion: record.catalogVersion,
    packs,
    overlays,
  };
}

export async function loadState(outDir: string): Promise<MirrorState | undefined> {
  let bytes: Uint8Array;
  try {
    const path = join(outDir, "mirror-state.json");
    if (!(await lstat(path)).isFile()) throw new Error("invalid state file");
    bytes = await readFile(path, { flag: constants.O_RDONLY | constants.O_NOFOLLOW });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw new Error("Local mirror-state.json is unreadable; refusing to drop rollback protection");
  }
  try {
    const parsed = parseMirrorState(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)));
    if (!parsed) throw new Error("invalid");
    return parsed;
  } catch {
    throw new Error("Local mirror-state.json is unreadable; refusing to drop rollback protection");
  }
}

export function assertPackFloor(previous: PackFloor | undefined, manifest: PackFloor): void {
  if (!previous) return;
  if (previous.schemaVersion === 3 && manifest.schemaVersion !== 3) {
    throw new Error("Refusing to replace a schemaVersion 3 pack with an older schema");
  }
  if (manifest.schemaVersion === 3 && previous.sequence !== undefined
    && (manifest.sequence ?? 0) < previous.sequence) {
    throw new Error("Refusing to replace a newer local pack with an older sequence");
  }
  if (Date.parse(manifest.builtAt) < Date.parse(previous.builtAt)) {
    throw new Error("Refusing to replace a newer local pack with an older build");
  }
}

export function assertNoRollback(latest: MirrorState, next: MirrorState): void {
  if (next.rootVersion < latest.rootVersion || next.catalogVersion < latest.catalogVersion) {
    throw new Error("Refusing to publish after a newer local snapshot appeared");
  }
  for (const [id, floor] of Object.entries(latest.packs)) {
    if (!Object.hasOwn(next.packs, id)) throw new Error("Refusing to lose a newly discovered pack floor");
    assertPackFloor(floor, next.packs[id]);
  }
  for (const [id, floor] of Object.entries(latest.overlays)) {
    if ((next.overlays[id] ?? 0) < floor) throw new Error("Refusing to lower a local overlay sequence");
  }
}
