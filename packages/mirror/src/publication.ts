import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  chmod, lstat, mkdir, mkdtemp, open, readdir, readFile, readlink, realpath, rename, rm, stat, symlink, writeFile,
} from "node:fs/promises";
import { basename, dirname, join } from "node:path";

/**
 * flock(2) attaches the lock to the shared open file description. The child
 * inherits descriptor 3 and the parent retains it through publication. A crash
 * releases the lock. Keep the inode in place so contenders always lock the
 * same file, including when a previous process left a stale lock file.
 */
export async function withPublicationLock<T>(path: string, run: () => Promise<T>): Promise<T> {
  await mkdir(dirname(path), { recursive: true });
  const lock = await open(path + ".lock", "a");
  try {
    const result = spawnSync("flock", ["-n", "3"], { stdio: ["ignore", "ignore", "inherit", lock.fd] });
    if (result.error) throw result.error;
    if (result.status === 1) throw new Error("Another process holds the publication lock");
    if (result.status !== 0) throw new Error("Could not acquire the publication lock");
    return await run();
  } finally {
    await lock.close();
  }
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

const SNAPSHOT_SUFFIX = /^[A-Za-z0-9]{6}$/;

interface Siblings {
  /** Interrupted migration backups: <out>.previous or older <out>.previous-<pid>. */
  readonly backups: string[];
  /** Snapshot directories <out>.snapshot-XXXXXX. */
  readonly snapshots: string[];
  /** Staged links <out>.snapshot-XXXXXX.current from a publish that has not committed. */
  readonly staged: string[];
}

async function siblings(outDir: string): Promise<Siblings> {
  const name = basename(outDir);
  const result = { backups: [] as string[], snapshots: [] as string[], staged: [] as string[] };
  for (const item of await readdir(dirname(outDir), { withFileTypes: true })) {
    if (item.name === name + ".previous" || (item.name.startsWith(name + ".previous-")
      && /^\d+$/.test(item.name.slice(name.length + ".previous-".length)))) {
      result.backups.push(item.name);
    } else if (item.name.startsWith(name + ".snapshot-")) {
      const rest = item.name.slice(name.length + ".snapshot-".length);
      if (SNAPSHOT_SUFFIX.test(rest)) result.snapshots.push(item.name);
      else if (rest.endsWith(".current") && SNAPSHOT_SUFFIX.test(rest.slice(0, -8))) result.staged.push(item.name);
    }
  }
  return result;
}

async function removeSiblings(outDir: string, names: readonly string[]): Promise<void> {
  for (const name of names) {
    await rm(join(dirname(outDir), name), { recursive: true, force: true }).catch(() => {});
  }
}

/** Follow the live path and report whether it resolves to a directory. */
async function resolvesToDirectory(outDir: string): Promise<boolean> {
  try {
    if ((await stat(outDir)).isDirectory()) return true;
    throw new Error("Mirror output must be a directory");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

/**
 * Remove leftovers beside a live output: migration and older .previous-<pid>
 * backups, staged .current links, and snapshots other than the live one. A
 * backup beside a live output is stale because the live tree is at least as new.
 */
async function cleanLeftovers(outDir: string, liveSnapshot: string | undefined): Promise<void> {
  const found = await siblings(outDir);
  for (const backup of found.backups) await retireBackup(join(dirname(outDir), backup));
  await removeSiblings(outDir, [...found.staged,
    ...found.snapshots.filter((name) => name !== liveSnapshot)]);
}

/**
 * Recover interrupted publications before reading any floors.
 *
 * A publish creates its staged <out>.snapshot-XXXXXX.current link before it
 * moves a real output directory to <out>.previous, and the commit renames that
 * link over the live path. So a .previous backup is restored only while its
 * staged link still exists. Once the publish has committed, a backup left by a
 * failed cleanup is stale and is never restored, even if the live symlink is
 * later lost. A lone staged link whose snapshot is complete is committed by
 * finishing the interrupted rename. When the live path is lost and nothing
 * uncommitted explains it, recovery fails closed instead of letting sync start
 * from empty rollback floors.
 */
export async function recoverSnapshot(outDir: string): Promise<void> {
  const live = await entry(outDir);
  if (live && !live.isDirectory() && !live.isSymbolicLink()) throw new Error("Mirror output must be a directory");
  if (live && (!live.isSymbolicLink() || await resolvesToDirectory(outDir))) {
    await cleanLeftovers(outDir, live.isSymbolicLink() ? await readlink(outDir) : undefined);
    return;
  }
  const found = await siblings(outDir);
  const parent = dirname(outDir);
  if (found.backups.length > 1 || (found.backups.length === 1
    && !(await entry(join(parent, found.backups[0])))?.isDirectory())) {
    throw new Error("Cannot safely identify the previous mirror snapshot");
  }
  const migrationBackup = basename(outDir) + ".previous";
  if (found.backups.length === 1 && (found.backups[0] !== migrationBackup
    || (found.staged.length > 0 && found.snapshots.includes(found.staged[0].slice(0, -".current".length))))) {
    if (live) await rm(outDir);
    await rename(join(parent, found.backups[0]), outDir);
    await removeSiblings(outDir, [...found.staged, ...found.snapshots]);
    return;
  }
  if (found.backups.length === 0 && found.staged.length === 1
    && (await entry(join(parent, found.staged[0])))?.isSymbolicLink()) {
    const staged = join(parent, found.staged[0]);
    const target = await readlink(staged);
    if (target === found.staged[0].slice(0, -".current".length) && (await entry(join(parent, target)))?.isDirectory()) {
      await rename(staged, outDir);
      await removeSiblings(outDir, found.snapshots.filter((name) => name !== target));
      return;
    }
  }
  // Nothing was ever published here, so a first sync may start with empty floors.
  if (!live && !found.backups.length && !found.staged.length && !found.snapshots.length) return;
  throw new Error("Mirror output is missing or its snapshot was deleted; refusing to continue without its rollback floors");
}

export async function publishSnapshot(outDir: string, snapshot: string): Promise<void> {
  const live = await entry(outDir);
  const previous = live?.isSymbolicLink() ? await readlink(outDir) : undefined;
  const link = snapshot + ".current";
  await chmod(snapshot, 0o755);
  await symlink(basename(snapshot), link, "dir");
  let backup: string | undefined;
  try {
    // A one-time migration for pre-symlink installs. Never overwrite a recovery directory.
    if (live?.isDirectory()) {
      const path = outDir + ".previous";
      if (await entry(path)) throw new Error("Previous mirror backup already exists");
      await rename(outDir, path);
      backup = path;
      await syncDirectory(dirname(outDir));
    }
    await rename(link, outDir);
  } catch (error) {
    if (backup) await rename(backup, outDir);
    await rm(link, { force: true });
    throw error;
  }
  // Publication has committed. Cleanup errors must never remove the live snapshot.
  const prefix = basename(outDir) + ".snapshot-";
  if (previous?.startsWith(prefix) && /^[A-Za-z0-9]{6}$/.test(previous.slice(prefix.length))) {
    await rm(join(dirname(outDir), previous), { recursive: true, force: true }).catch(() => {});
  }
  // A stale migration backup must not survive beside the live symlink, or a later
  // loss of that symlink could be mistaken for an interrupted migration.
  if (backup) await retireBackup(backup);
  await retireBackup(outDir + ".previous");
}

async function syncDirectory(path: string): Promise<void> {
  const handle = await open(path, "r");
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

/** Delete a migration backup, or move it out of the recovery namespace when deletion fails. */
async function retireBackup(path: string): Promise<void> {
  if (!(await entry(path))) return;
  try {
    await rm(path, { recursive: true });
  } catch {
    await rename(path, path + ".retired-" + randomUUID()).catch(() => {});
  }
}

/**
 * Copy the resolved live snapshot into a new directory for hosts without symlink
 * support, such as S3, Cloudflare R2 and GitHub Pages. The copy is staged beside
 * the destination and renamed into place. It excludes the local
 * mirror-state.json rollback floors and every sibling working file.
 */
export async function exportSnapshot(outDir: string, toDir: string): Promise<void> {
  return withPublicationLock(outDir, async () => {
    await recoverSnapshot(outDir);
    if (!(await entry(outDir)) || !(await resolvesToDirectory(outDir))) {
      throw new Error("Mirror output does not exist; run sync first");
    }
    if (await entry(toDir)) throw new Error("Export destination already exists");
    const staging = await mkdtemp(join(dirname(toDir), "." + basename(toDir) + ".export-"));
    try {
      await copyTree(await realpath(outDir), staging);
      await rm(join(staging, "mirror-state.json"), { force: true });
      await rename(staging, toDir);
    } catch (error) {
      await rm(staging, { recursive: true, force: true });
      throw error;
    }
  });
}

async function copyTree(from: string, to: string): Promise<void> {
  await mkdir(to, { recursive: true });
  for (const item of await readdir(from, { withFileTypes: true })) {
    const source = join(from, item.name);
    const target = join(to, item.name);
    const info = item.isSymbolicLink() ? await stat(source) : item;
    if (info.isDirectory()) await copyTree(source, target);
    else if (info.isFile()) await writeFile(target, await readFile(source), { flag: "wx" });
    else throw new Error("Mirror snapshot contains an unsupported file: " + item.name);
  }
}
