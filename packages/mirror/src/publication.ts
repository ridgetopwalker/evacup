import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  chmod, lstat, mkdir, open, readdir, readlink, rename, rm, stat, symlink, writeFile,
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

/** Recover interrupted migrations and the former .previous-<pid> swap before reading any floors. */
export async function recoverSnapshot(outDir: string): Promise<void> {
  const live = await entry(outDir);
  if (live) {
    if (!(await stat(outDir)).isDirectory()) throw new Error("Mirror output must be a directory");
    return;
  }
  const prefix = basename(outDir) + ".previous";
  const backups = (await readdir(dirname(outDir), { withFileTypes: true }))
    .filter((item) => item.name === prefix || (item.name.startsWith(prefix + "-")
      && /^\d+$/.test(item.name.slice(prefix.length + 1))));
  if (!backups.length) return;
  if (backups.length !== 1 || !backups[0].isDirectory()) {
    throw new Error("Cannot safely identify the previous mirror snapshot");
  }
  await rename(join(dirname(outDir), backups[0].name), outDir);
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
  if (backup) await rm(backup, { recursive: true, force: true }).catch(() => {});
}
