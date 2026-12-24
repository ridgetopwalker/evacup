import { randomUUID } from "node:crypto";
import { constants, type Stats } from "node:fs";
import { lstat, open, readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { isRecord } from "@evacup/core";
import { assertNoRollback, parseMirrorState, type MirrorState } from "./state.js";

export interface PublicationHistory {
  readonly committed: MirrorState | null;
  readonly pending?: {
    readonly snapshot: string;
    readonly link: string;
    readonly predecessor: string | null;
    readonly firstDigest?: string;
    readonly next: MirrorState;
  };
}

export function identity(info: Stats): string {
  return [info.dev, info.ino, info.birthtimeMs].join(":");
}

export function historyPath(outDir: string): string {
  return join(dirname(outDir), "." + basename(outDir) + ".publication");
}

export function unsafeRecovery(): never {
  throw new Error("Cannot safely recover mirror output or establish its rollback floors");
}

export async function readHistory(outDir: string): Promise<PublicationHistory | undefined> {
  let value: unknown;
  try {
    const path = historyPath(outDir);
    if (!(await lstat(path)).isFile()) unsafeRecovery();
    const data = await readFile(path, { flag: constants.O_RDONLY | constants.O_NOFOLLOW });
    value = JSON.parse(data.toString("utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    unsafeRecovery();
  }
  if (!isRecord(value)) unsafeRecovery();
  const committed = parseMirrorState(value.committed);
  if (!committed && value.committed !== null) unsafeRecovery();
  const pending = value.pending;
  if (pending === undefined) return { committed };
  if (!isRecord(pending)) unsafeRecovery();
  const { snapshot, link, predecessor, firstDigest } = pending;
  const next = parseMirrorState(pending.next);
  if (!next || typeof snapshot !== "string" || typeof link !== "string"
    || (firstDigest !== undefined && typeof firstDigest !== "string")
    || !(typeof predecessor === "string" || (predecessor === null && !committed && firstDigest))) unsafeRecovery();
  if (committed) assertNoRollback(committed, next);
  return { committed, pending: { snapshot, link, predecessor, firstDigest, next } };
}

export async function syncDirectory(path: string): Promise<void> {
  const handle = await open(path, "r");
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

// Keep the lock inode stable. Replace the journal atomically and persist the
// directory entry before moving the predecessor or committing the staged link.
export async function recordHistory(outDir: string, history: PublicationHistory): Promise<void> {
  const path = historyPath(outDir);
  const temp = path + ".tmp-" + randomUUID();
  await writeFile(temp, JSON.stringify(history) + "\n", { flag: "wx", flush: true, mode: 0o600 });
  try {
    await rename(temp, path);
    await syncDirectory(dirname(outDir));
  } finally {
    await rm(temp, { force: true });
  }
}
