/**
 * Mirror sync: copy signed files from an upstream host after verifying the
 * root chain, directory, revocations, and catalog. The tool never needs a
 * signing key. Newer local content is never replaced with older content.
 */
import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { createPackReader } from "@evacup/core";
import type { PackManifest, PackSource } from "@evacup/core";
import {
  assertCatalogBindings, parseCatalog, parseDirectory, parseRevocations, parseRoot, sha256Hex,
  verifyCatalog, verifyDirectory, verifyRevocations, walkRootChain,
} from "@evacup/trust";
import { fetchHttpsBytes, joinUrl } from "./fetch.js";

export interface SyncOptions {
  readonly upstream: string;
  readonly outDir: string;
  readonly rootPin: string;
  readonly fetchImpl?: typeof fetch;
  readonly now?: string;
}

export interface SyncSummary {
  readonly rootVersion: number;
  readonly catalogVersion: number;
  readonly packs: readonly string[];
}

async function writeAtomic(path: string, bytes: Uint8Array): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temporary = path + ".tmp-" + process.pid;
  await writeFile(temporary, bytes);
  await rename(temporary, path);
}

async function readLocalJson(path: string): Promise<unknown | undefined> {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch {
    return undefined;
  }
}

function memorySource(files: Map<string, Uint8Array>): PackSource {
  return {
    async getBytes(path) {
      const bytes = files.get(path);
      if (!bytes) throw new Error("Missing " + path);
      return bytes;
    },
    async getRange(path, start, endExclusive) {
      return (await this.getBytes(path)).slice(start, endExclusive);
    },
  };
}

export async function syncMirror(options: SyncOptions): Promise<SyncSummary> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? new Date().toISOString();
  const get = async (path: string) => (await fetchHttpsBytes(joinUrl(options.upstream, path), fetchImpl)).bytes;

  const root1Bytes = await get("root/1.json");
  const root1 = parseRoot(JSON.parse(new TextDecoder().decode(root1Bytes)));
  if (!root1) throw new Error("Upstream root/1.json is invalid");
  const pin = createHash("sha256").update(root1Bytes).digest("hex");
  if (pin !== options.rootPin.toLowerCase() && pin !== options.rootPin.replace(/^sha256:/, "").toLowerCase()) {
    throw new Error("Root pin does not match upstream root/1.json");
  }

  const roots: unknown[] = [JSON.parse(new TextDecoder().decode(root1Bytes))];
  for (let version = 2; version < 100; version++) {
    try {
      const bytes = await get("root/" + version + ".json");
      roots.push(JSON.parse(new TextDecoder().decode(bytes)));
    } catch {
      break;
    }
  }
  const root = await walkRootChain(roots[0], roots.slice(1), { now });

  const directoryBytes = await get("trust-directory.json");
  const revocationBytes = await get("revoked-keys.json");
  const catalogBytes = await get("catalog.json");
  const mirrorsBytes = await get("mirrors.json");
  const directory = await verifyDirectory(JSON.parse(new TextDecoder().decode(directoryBytes)), root, { now });
  const revocations = await verifyRevocations(JSON.parse(new TextDecoder().decode(revocationBytes)), root, { now });
  const catalog = await verifyCatalog(JSON.parse(new TextDecoder().decode(catalogBytes)), root, { now });
  await assertCatalogBindings(catalog, directoryBytes, revocationBytes, mirrorsBytes);

  const localCatalog = await readLocalJson(join(options.outDir, "catalog.json"));
  const parsedLocal = localCatalog ? parseCatalog(localCatalog) : null;
  if (parsedLocal && catalog.version < parsedLocal.version) {
    throw new Error("Refusing to replace a newer local catalog with an older upstream catalog");
  }

  const packs: string[] = [];
  for (const area of catalog.areas) {
    const manifestBytes = await get("packs/" + area.packId + "/manifest.json");
    if (await sha256Hex(manifestBytes) !== area.manifest.sha256.toLowerCase()
      || manifestBytes.byteLength !== area.manifest.bytes) {
      throw new Error("Manifest hash mismatch for " + area.packId);
    }
    const files = new Map<string, Uint8Array>([["manifest.json", manifestBytes]]);
    const manifest = JSON.parse(new TextDecoder().decode(manifestBytes)) as PackManifest;
    const localManifest = await readLocalJson(join(options.outDir, "packs", area.packId, "manifest.json")) as
      PackManifest | undefined;
    if (localManifest?.schemaVersion === 3 && manifest.schemaVersion === 3
      && (manifest.sequence ?? 0) < (localManifest.sequence ?? 0)) {
      throw new Error("Refusing to replace a newer local pack with an older sequence");
    }
    for (const file of manifest.files) {
      files.set(file.path, await get("packs/" + area.packId + "/" + file.path));
    }
    const reader = createPackReader(memorySource(files));
    const verified = await reader.verifyFiles(await reader.readManifest());
    if (!verified.ok) throw new Error("Pack file verification failed for " + area.packId);
    void directory;
    void revocations;
    for (const [path, bytes] of files) {
      await writeAtomic(join(options.outDir, "packs", area.packId, path), bytes);
    }
    for (const overlay of area.overlays) {
      const overlayBytes = await get("overlays/" + area.packId + "/" + overlay.overlayId + ".json");
      if (await sha256Hex(overlayBytes) !== overlay.sha256.toLowerCase()
        || overlayBytes.byteLength !== overlay.bytes) {
        throw new Error("Overlay hash mismatch for " + overlay.overlayId);
      }
      await writeAtomic(join(options.outDir, "overlays", area.packId, overlay.overlayId + ".json"), overlayBytes);
    }
    packs.push(area.packId);
  }

  await writeAtomic(join(options.outDir, "root", "1.json"), root1Bytes);
  for (let i = 1; i < roots.length; i++) {
    await writeAtomic(
      join(options.outDir, "root", (i + 1) + ".json"),
      new TextEncoder().encode(JSON.stringify(roots[i])),
    );
  }
  await writeAtomic(join(options.outDir, "trust-directory.json"), directoryBytes);
  await writeAtomic(join(options.outDir, "revoked-keys.json"), revocationBytes);
  await writeAtomic(join(options.outDir, "catalog.json"), catalogBytes);
  await writeAtomic(join(options.outDir, "mirrors.json"), mirrorsBytes);
  return { rootVersion: root.version, catalogVersion: catalog.version, packs };
}
