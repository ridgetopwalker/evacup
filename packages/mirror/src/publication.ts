import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { constants, type Stats } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import {
  type FileHandle, chmod, lstat, mkdir, mkdtemp, open, readdir, readFile, readlink, realpath, rename, rm, symlink, writeFile,
} from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { parseCatalog } from "@evacup/trust";
import { assertNoRollback, loadState, type MirrorState } from "./state.js";
import {
  historyPath, identity, readHistory, recordHistory, syncDirectory, unsafeRecovery, type PublicationHistory,
} from "./publication-history.js";

/**
 * flock(2) attaches the lock to the shared open file description. The child
 * inherits descriptor 3 and the parent retains it through publication. A crash
 * releases the lock. Keep the inode in place so contenders always lock the
 * same file, including when a previous process left a stale lock file.
 */
export async function withPublicationLock<T>(
  path: string, run: (newLock: boolean, lock: FileHandle) => Promise<T>,
): Promise<T> {
  await mkdir(dirname(path), { recursive: true });
  let newLock = true;
  const lock = await open(path + ".lock", "wx").catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "EEXIST") throw error;
    newLock = false;
    return open(path + ".lock", constants.O_WRONLY | constants.O_NOFOLLOW);
  });
  try {
    const result = spawnSync("flock", ["-n", "3"], { stdio: ["ignore", "ignore", "inherit", lock.fd] });
    if (result.error) throw result.error;
    if (result.status === 1) throw new Error("Another process holds the publication lock");
    if (result.status !== 0) throw new Error("Could not acquire the publication lock");
    return await run(newLock, lock);
  } finally {
    await lock.close();
  }
}

/** Mark managed locks so losing the journal cannot re-enable legacy recovery. */
export async function withSnapshot<T>(
  outDir: string, run: (state: MirrorState | undefined) => Promise<T>,
): Promise<T> {
  return withPublicationLock(outDir, async (newLock, lock) => {
    const info = await lock.stat();
    if (!info.isFile() || info.nlink !== 1 || (info.size && !(await entry(historyPath(outDir))))) unsafeRecovery();
    const state = await recoverSnapshot(outDir, newLock);
    if (!info.size) {
      await lock.writeFile("evacup-mirror publication journal required\n");
      await lock.sync();
    }
    return run(state);
  });
}

export async function writeReport(path: string, bytes: string): Promise<void> {
  const temporary = path + ".tmp-" + randomUUID();
  await writeFile(temporary, bytes, { flag: "wx" });
  try {
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}

async function entry(path: string) {
  try {
    return await lstat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

function isSnapshot(outDir: string, name: string): boolean {
  const prefix = basename(outDir) + ".snapshot-";
  return name.startsWith(prefix) && /^[A-Za-z0-9]{6}$/.test(name.slice(prefix.length));
}

interface Siblings {
  backups: string[];
  snapshots: string[];
  staged: string[];
  otherEvidence: boolean;
}

async function siblings(outDir: string): Promise<Siblings> {
  const found: Siblings = { backups: [], snapshots: [], staged: [], otherEvidence: false };
  const backup = basename(outDir) + ".previous";
  for (const item of await readdir(dirname(outDir), { withFileTypes: true })) {
    const name = item.name;
    if (name === backup || (name.startsWith(backup + "-") && /^\d+$/.test(name.slice(backup.length + 1)))) {
      if (!item.isDirectory()) unsafeRecovery();
      found.backups.push(name);
    } else if (isSnapshot(outDir, name)) {
      if (!item.isDirectory()) unsafeRecovery();
      found.snapshots.push(name);
    } else if (name.endsWith(".current") && isSnapshot(outDir, name.slice(0, -8))) {
      if (!item.isSymbolicLink() || await readlink(join(dirname(outDir), name)) !== name.slice(0, -8)) unsafeRecovery();
      found.staged.push(name);
    } else if (name.startsWith(backup) || name.startsWith(basename(outDir) + ".snapshot-")
      || name.startsWith(basename(outDir) + ".staging-") || name.startsWith(basename(historyPath(outDir)) + ".tmp-")) {
      found.otherEvidence = true;
    }
  }
  return found;
}

/** Only direct links to a real sibling are safe to retain through sibling cleanup. */
async function liveSnapshot(outDir: string, live: Stats | undefined): Promise<string | undefined> {
  if (!live || live.isDirectory()) return undefined;
  if (!live.isSymbolicLink()) throw new Error("Mirror output must be a directory");
  const parent = await realpath(dirname(outDir));
  const link = await readlink(outDir);
  const name = basename(link);
  const target = join(parent, name);
  if (!isSnapshot(outDir, name) || ![name, "./" + name, target, join(dirname(outDir), name)].includes(link)
    || !(await entry(target))?.isDirectory() || await realpath(outDir) !== target) unsafeRecovery();
  return name;
}

async function catalogVersion(path: string): Promise<number | undefined> {
  const file = join(path, "catalog.json");
  const info = await entry(file);
  if (!info) return undefined;
  if (!info.isFile()) unsafeRecovery();
  const bytes = await readFile(file, { flag: constants.O_RDONLY | constants.O_NOFOLLOW });
  const catalog = parseCatalog(JSON.parse(bytes.toString("utf8")));
  if (!catalog) unsafeRecovery();
  return catalog.version;
}

async function checkFloors(path: string, committed: MirrorState | null): Promise<MirrorState | undefined> {
  const state = await loadState(path);
  const catalog = await catalogVersion(path);
  if (catalog !== undefined && catalog !== state?.catalogVersion) unsafeRecovery();
  if (committed) {
    if (!state) unsafeRecovery();
    assertNoRollback(committed, state);
  }
  return state;
}

/** Validate every competing floor before removing even the first leftover. */
async function cleanLeftovers(
  outDir: string, found: Siblings, current: string | undefined, state: MirrorState | undefined, uncommitted?: string,
): Promise<void> {
  const parent = dirname(outDir);
  const unused = found.snapshots.filter((name) => name !== current);
  for (const name of [...found.backups, ...unused]) {
    if (name === uncommitted) continue;
    const path = join(parent, name);
    const other = await loadState(path);
    if (!other) {
      if ((await readdir(path)).length) unsafeRecovery();
      continue;
    }
    if (!state || (await catalogVersion(path) ?? 0) > state.catalogVersion) unsafeRecovery();
    assertNoRollback(other, state);
  }
  for (const name of found.backups) await retireBackup(join(parent, name));
  for (const name of [...found.staged, ...unused]) {
    await rm(join(parent, name), { recursive: true, force: true }).catch(() => {});
  }
}

async function validateStage(outDir: string, found: Siblings, pending: NonNullable<PublicationHistory["pending"]>) {
  const name = pending.snapshot;
  if (found.staged.length !== 1 || found.staged[0] !== name + ".current"
    || !found.snapshots.includes(name)) unsafeRecovery();
  const snapshot = join(dirname(outDir), name);
  const link = snapshot + ".current";
  if (identity(await lstat(link)) !== pending.link || !isDeepStrictEqual(await loadState(snapshot), pending.next)) {
    unsafeRecovery();
  }
  if (await catalogVersion(snapshot) !== pending.next.catalogVersion) unsafeRecovery();
  return link;
}

/** No live pointer. A staged name alone is never evidence of a transaction. */
async function recoverMissing(
  outDir: string, found: Siblings, history: PublicationHistory | undefined, newLock: boolean,
): Promise<MirrorState | undefined> {
  const { backups, staged, snapshots } = found;
  const pending = history?.pending;
  if (pending) {
    if (snapshots.length !== 1 || found.otherEvidence) unsafeRecovery();
    const link = await validateStage(outDir, found, pending);
    if (pending.predecessor === null) {
      // First publication, interrupted after the durable prepare and before rename.
      if (backups.length || await snapshotDigest(join(dirname(outDir), pending.snapshot)) !== pending.firstDigest) {
        unsafeRecovery();
      }
      await rename(link, outDir);
    } else {
      // Only the original directory moved by this transaction can be restored.
      const backup = outDir + ".previous";
      if (backups.length !== 1 || backups[0] !== basename(backup)
        || identity(await lstat(backup)) !== pending.predecessor
        || !isDeepStrictEqual((await checkFloors(backup, history.committed)) ?? null, history.committed)) unsafeRecovery();
      await rename(backup, outDir);
    }
    await syncDirectory(dirname(outDir));
    return recoverSnapshot(outDir, false);
  }
  if (history?.committed || snapshots.length || staged.length || found.otherEvidence) unsafeRecovery();
  if (backups.length) {
    // Legacy PID swaps predate journals. Only a sole, strictly validated floor
    // with no competing evidence can be adopted from that layout.
    if (history || backups.length !== 1 || backups[0] === basename(outDir) + ".previous") unsafeRecovery();
    const backup = join(dirname(outDir), backups[0]);
    const committed = await checkFloors(backup, null);
    if (!committed) unsafeRecovery();
    await rename(backup, outDir);
    await recordHistory(outDir, { committed });
    return committed;
  }
  if (!history) {
    // An empty, pre-existing lock with no other evidence may be a lost legacy installation.
    if (!newLock) unsafeRecovery();
    await recordHistory(outDir, { committed: null });
  }
  return undefined;
}

export async function recoverSnapshot(outDir: string, newLock = false): Promise<MirrorState | undefined> {
  const live = await entry(outDir);
  const current = await liveSnapshot(outDir, live);
  const found = await siblings(outDir);
  const history = await readHistory(outDir);
  if (!live) return recoverMissing(outDir, found, history, newLock);

  const state = await checkFloors(outDir, history?.committed ?? null);
  const pending = history?.pending;
  let uncommitted: string | undefined;
  if (pending && current === pending.snapshot) {
    if (identity(live) !== pending.link || !isDeepStrictEqual(state, pending.next)) unsafeRecovery();
  } else if (pending) {
    if (identity(live) !== pending.predecessor || !isDeepStrictEqual(state ?? null, history.committed)) unsafeRecovery();
    await validateStage(outDir, found, pending);
    uncommitted = pending.snapshot;
  }
  if (!state && (current || (!newLock && !history) || (await readdir(outDir)).length
    || found.otherEvidence || found.backups.length || (found.staged.length && !uncommitted)
    || found.snapshots.some((name) => name !== uncommitted))) unsafeRecovery();

  await cleanLeftovers(outDir, found, current, state, uncommitted);
  if (identity(await lstat(outDir)) !== identity(live) || await liveSnapshot(outDir, live) !== current
    || !isDeepStrictEqual(await loadState(outDir), state)) unsafeRecovery();
  if (pending || !isDeepStrictEqual(history?.committed, state ?? null)) {
    await recordHistory(outDir, { committed: state ?? null });
  }
  return state;
}

export async function publishSnapshot(
  outDir: string, snapshot: string, previous: MirrorState | undefined, next: MirrorState,
): Promise<void> {
  const link = snapshot + ".current";
  const backup = outDir + ".previous";
  const committed = previous ?? null;
  let oldSnapshot: string | undefined;
  let moved = false;
  let prepared = false;
  try {
    const live = await entry(outDir);
    oldSnapshot = await liveSnapshot(outDir, live);
    if (previous && !live) unsafeRecovery();
    if (live?.isDirectory() && await entry(backup)) throw new Error("Previous mirror backup already exists");
    await chmod(snapshot, 0o755);
    await symlink(basename(snapshot), link, "dir");
    await recordHistory(outDir, {
      committed,
      pending: {
        snapshot: basename(snapshot), link: identity(await lstat(link)),
        predecessor: live ? identity(live) : null, next,
        firstDigest: live ? undefined : await snapshotDigest(snapshot),
      },
    });
    prepared = true;
    if (live?.isDirectory()) {
      await rename(outDir, backup);
      moved = true;
      await syncDirectory(dirname(outDir));
    }
    await rename(link, outDir);
  } catch (error) {
    // Keep the journal, link and snapshot if restoring the predecessor fails.
    if (moved) await rename(backup, outDir);
    if (prepared) await recordHistory(outDir, { committed });
    await rm(link, { force: true });
    await rm(snapshot, { recursive: true, force: true });
    throw error;
  }

  // The live rename committed. No error past this point may discard its target.
  await syncDirectory(dirname(outDir));
  await recordHistory(outDir, { committed: next });
  if (oldSnapshot) await rm(join(dirname(outDir), oldSnapshot), { recursive: true, force: true }).catch(() => {});
  await retireBackup(backup);
}

async function retireBackup(path: string): Promise<void> {
  try {
    if (!(await entry(path))) return;
    await rm(path, { recursive: true });
  } catch {
    await rename(path, path + ".retired-" + randomUUID()).catch(() => {});
  }
}

function contains(parent: string, path: string): boolean {
  const child = relative(parent, path);
  return !isAbsolute(child) && child !== ".." && !child.startsWith(".." + sep);
}

function checkDestination(outDir: string, toDir: string): void {
  if (contains(outDir, toDir) || contains(toDir, outDir)) {
    throw new Error("Export destination overlaps the mirror output");
  }
  const name = basename(outDir);
  const sibling = relative(dirname(outDir), toDir).split(sep)[0];
  if (sibling === name + ".lock" || sibling.startsWith(name + ".previous")
    || sibling.startsWith(name + ".snapshot-") || sibling.startsWith(name + ".export-")
    || sibling.startsWith(basename(historyPath(outDir)))
    || toDir.split(sep).some((part) => /^\..+\.export-/.test(part))) {
    throw new Error("Export destination uses a reserved publication path");
  }
}

/** Validate both spellings before recovery can move or remove any sibling. */
export async function exportSnapshot(outDir: string, toDir: string): Promise<void> {
  outDir = resolve(outDir);
  toDir = resolve(toDir);
  checkDestination(outDir, toDir);
  const output = join(await realpath(dirname(outDir)), basename(outDir));
  const destination = join(await realpath(dirname(toDir)), basename(toDir));
  checkDestination(output, destination);
  if (await entry(destination)) throw new Error("Export destination already exists");

  return withSnapshot(outDir, async (state) => {
    if (!state) throw new Error("Mirror output does not exist; run sync first");
    const staging = await mkdtemp(join(dirname(destination), "." + basename(destination) + ".export-"));
    try {
      for await (const { path, bytes } of publicTree(await realpath(output))) {
        const target = join(staging, path);
        if (bytes) await writeFile(target, bytes, { flag: "wx" });
        else await mkdir(target);
      }
      // Node's rename can replace an empty directory. GNU mv -nT uses
      // RENAME_NOREPLACE on Linux and leaves the source on a skipped move.
      const move = spawnSync("mv", ["--no-copy", "-nT", "--", staging, destination], {
        stdio: ["ignore", "ignore", "inherit"],
      });
      if (move.error) throw move.error;
      if (move.status !== 0 || await entry(staging)) {
        if (await entry(destination)) throw new Error("Export destination already exists");
        throw new Error("Could not install export");
      }
    } catch (error) {
      await rm(staging, { recursive: true, force: true });
      throw error;
    }
  });
}

// A first publication has no predecessor to restore. Check the complete
// public tree against the prepared contents before finishing its rename.
async function snapshotDigest(root: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const { path, bytes } of publicTree(root)) {
    hash.update(JSON.stringify([path, bytes?.length]));
    if (bytes) hash.update(bytes);
  }
  return hash.digest("hex");
}

async function* publicTree(root: string, dir = ""): AsyncGenerator<{ path: string; bytes?: Buffer }> {
  for (const name of (await readdir(join(root, dir))).sort()) {
    if (!dir && name === "mirror-state.json") continue;
    const path = join(dir, name);
    const source = join(root, path);
    const info = await lstat(source);
    if (info.isDirectory()) {
      yield { path };
      yield* publicTree(root, path);
    } else if (info.isFile() && info.nlink === 1) {
      const bytes = await readFile(source, { flag: constants.O_RDONLY | constants.O_NOFOLLOW });
      yield { path, bytes };
    } else {
      throw new Error("Mirror snapshot contains an unsupported file: " + name);
    }
  }
}
