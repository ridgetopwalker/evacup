/**
 * Mirror sync: copy signed files from an upstream host after verifying the
 * root chain, directory, revocations, catalog, every pack, and every overlay.
 * The tool never needs a signing key. The whole snapshot is staged and swapped
 * only after every object verifies. Newer local content is never replaced.
 */
import { createHash } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { createEd25519Verifier, createPackReader, loadTrustedPackKeys } from "@evacup/core";
import type { PackManifest, PackSource } from "@evacup/core";
import {
  assertCatalogBindings, authorizePack, isTrustId, parseCatalog, parseRoot, sha256Hex,
  verifyCatalog, verifyDirectory, verifyMirrorsReport, verifyOverlay, verifyRevocations, walkRootChain,
} from "@evacup/trust";
import type { CatalogSnapshot, RootMetadata } from "@evacup/trust";
import { FetchError, fetchHttpsBytes, joinUrl } from "./fetch.js";

export interface SyncOptions {
  readonly upstream: string;
  readonly outDir: string;
  readonly rootPin: string;
  readonly fetchImpl?: typeof fetch;
  readonly now?: string;
  readonly allowInsecureLoopback?: boolean;
}

export interface SyncSummary {
  readonly rootVersion: number;
  readonly catalogVersion: number;
  readonly packs: readonly string[];
}

interface MirrorState {
  readonly rootVersion: number;
  readonly catalogVersion: number;
  readonly packs: Record<string, { schemaVersion: number; sequence?: number; builtAt: string }>;
  readonly overlays: Record<string, number>;
}

async function writeAtomic(path: string, bytes: Uint8Array): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temporary = path + ".tmp-" + process.pid;
  await writeFile(temporary, bytes);
  await rename(temporary, path);
}

async function readBytes(path: string): Promise<Uint8Array | undefined> {
  try {
    return new Uint8Array(await readFile(path));
  } catch {
    return undefined;
  }
}

function contained(outDir: string, ...parts: string[]): string {
  const root = resolve(outDir);
  const target = resolve(root, ...parts);
  if (target !== root && !target.startsWith(root + sep)) {
    throw new Error("Refusing to write outside the mirror output directory");
  }
  return target;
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

function decode(bytes: Uint8Array): unknown {
  return JSON.parse(new TextDecoder().decode(bytes));
}

async function loadState(outDir: string): Promise<MirrorState | undefined> {
  const bytes = await readBytes(join(outDir, "mirror-state.json"));
  if (!bytes) return undefined;
  try {
    return JSON.parse(new TextDecoder().decode(bytes)) as MirrorState;
  } catch {
    throw new Error("Local mirror-state.json is unreadable; refusing to drop rollback protection");
  }
}

export async function syncMirror(options: SyncOptions): Promise<SyncSummary> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? new Date().toISOString();
  const fetchOpts = { allowInsecureLoopback: options.allowInsecureLoopback };
  const get = async (path: string) => (await fetchHttpsBytes(joinUrl(options.upstream, path), fetchImpl, fetchOpts)).bytes;
  const getOptional = async (path: string) => {
    try {
      return await get(path);
    } catch (error) {
      if (error instanceof FetchError && error.status === 404) return undefined;
      throw error;
    }
  };

  const local = await loadState(options.outDir);
  const root1Bytes = await get("root/1.json");
  const pin = createHash("sha256").update(root1Bytes).digest("hex");
  const expectedPin = options.rootPin.replace(/^sha256:/, "").toLowerCase();
  if (pin !== expectedPin) throw new Error("Root pin does not match upstream root/1.json");

  const rootBytes: Uint8Array[] = [root1Bytes];
  const roots: unknown[] = [decode(root1Bytes)];
  for (let version = 2; version < 100; version++) {
    const bytes = await getOptional("root/" + version + ".json");
    if (!bytes) break;
    rootBytes.push(bytes);
    roots.push(decode(bytes));
  }
  const root: RootMetadata = await walkRootChain(roots[0], roots.slice(1), { now });
  if (local && root.version < local.rootVersion) {
    throw new Error("Refusing to replace a newer local root chain with an older upstream chain");
  }

  const directoryBytes = await get("trust-directory.json");
  const revocationBytes = await get("revoked-keys.json");
  const catalogBytes = await get("catalog.json");
  const mirrorsBytes = await get("mirrors.json");
  const directory = await verifyDirectory(decode(directoryBytes), root, { now });
  const revocations = await verifyRevocations(decode(revocationBytes), root, { now });
  const catalog: CatalogSnapshot = await verifyCatalog(decode(catalogBytes), root, {
    now, minimumVersion: local?.catalogVersion,
  });
  await assertCatalogBindings(catalog, directoryBytes, revocationBytes, mirrorsBytes);
  await verifyMirrorsReport(decode(mirrorsBytes), root, { now });

  const localCatalogBytes = await readBytes(join(options.outDir, "catalog.json"));
  if (localCatalogBytes) {
    const parsedLocal = parseCatalog(decode(localCatalogBytes));
    if (!parsedLocal) throw new Error("Local catalog.json is unreadable; refusing to drop rollback protection");
    if (catalog.version < parsedLocal.version) {
      throw new Error("Refusing to replace a newer local catalog with an older upstream catalog");
    }
  }

  const staged = new Map<string, Uint8Array>();
  const nextState: MirrorState = {
    rootVersion: root.version,
    catalogVersion: catalog.version,
    packs: {},
    overlays: { ...(local?.overlays ?? {}) },
  };
  const packs: string[] = [];

  for (const area of catalog.areas) {
    if (!isTrustId(area.packId) || !isTrustId(area.areaId)) {
      throw new Error("Catalog identifier is not a safe path component");
    }
    const manifestBytes = await get("packs/" + area.packId + "/manifest.json");
    if (await sha256Hex(manifestBytes) !== area.manifest.sha256.toLowerCase()
      || manifestBytes.byteLength !== area.manifest.bytes) {
      throw new Error("Manifest hash mismatch for " + area.packId);
    }
    const manifest = decode(manifestBytes) as PackManifest;
    if (manifest.schemaVersion === 3) {
      if (manifest.publisherId !== area.publisherId || manifest.sequence !== area.sequence) {
        throw new Error("Catalog publisher or sequence does not match the manifest for " + area.packId);
      }
    }
    const previous = local?.packs[area.packId];
    if (previous) {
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
    } else {
      const localManifestBytes = await readBytes(join(options.outDir, "packs", area.packId, "manifest.json"));
      if (localManifestBytes) {
        const localManifest = decode(localManifestBytes) as PackManifest;
        if (localManifest.schemaVersion === 3 && manifest.schemaVersion !== 3) {
          throw new Error("Refusing to replace a schemaVersion 3 pack with an older schema");
        }
        if (localManifest.schemaVersion === 3 && manifest.schemaVersion === 3
          && (manifest.sequence ?? 0) < (localManifest.sequence ?? 0)) {
          throw new Error("Refusing to replace a newer local pack with an older sequence");
        }
        if (Date.parse(manifest.builtAt) < Date.parse(localManifest.builtAt)) {
          throw new Error("Refusing to replace a newer local pack with an older build");
        }
      }
    }

    const files = new Map<string, Uint8Array>([["manifest.json", manifestBytes]]);
    const preview = await createPackReader(memorySource(files)).readManifest();
    for (const file of preview.files) {
      files.set(file.path, await get("packs/" + area.packId + "/" + file.path));
    }
    const reader = createPackReader(memorySource(files), preview.schemaVersion === 3
      ? {}
      : { verifySignature: createEd25519Verifier(await loadTrustedPackKeys()), allowUnsigned: false });
    const loaded = await reader.readManifest();
    const verified = await reader.verifyFiles(loaded);
    if (!verified.ok) throw new Error("Pack file verification failed for " + area.packId);
    if (loaded.schemaVersion === 3) {
      const zones = await reader.loadZones();
      const points = await reader.loadSafePoints();
      await authorizePack(loaded, {
        directory, revocations, root, catalogArea: area, zones, points, options: { now },
      });
    }
    for (const [path, bytes] of files) staged.set("packs/" + area.packId + "/" + path, bytes);

    for (const overlayRef of area.overlays) {
      if (!isTrustId(overlayRef.overlayId)) throw new Error("Overlay identifier is not a safe path component");
      const overlayBytes = await get("overlays/" + area.packId + "/" + overlayRef.overlayId + ".json");
      if (await sha256Hex(overlayBytes) !== overlayRef.sha256.toLowerCase()
        || overlayBytes.byteLength !== overlayRef.bytes) {
        throw new Error("Overlay hash mismatch for " + overlayRef.overlayId);
      }
      const overlayValue = decode(overlayBytes);
      const previousOverlay = local?.overlays[area.packId + "/" + overlayRef.overlayId];
      const zones = loaded.schemaVersion >= 1 ? await reader.loadZones() : { zones: [] };
      const points = await reader.loadSafePoints();
      const replacementFiles = new Map<string, Uint8Array>();
      const overlayDoc = overlayValue as { operations?: { op: string; file?: { path: string } }[] };
      for (const operation of overlayDoc.operations ?? []) {
        if (operation.op === "replace-zone" && operation.file?.path) {
          replacementFiles.set(operation.file.path, await get("overlays/" + area.packId + "/" + operation.file.path));
        }
      }
      const verifiedOverlay = await verifyOverlay(overlayValue, {
        directory, revocations, packId: area.packId, baseSequence: area.sequence,
        minimumOverlaySequence: previousOverlay, root, zones, points, replacementFiles, options: { now },
      });
      if (verifiedOverlay.sequence !== overlayRef.sequence) {
        throw new Error("Catalog overlay sequence does not match " + overlayRef.overlayId);
      }
      staged.set("overlays/" + area.packId + "/" + overlayRef.overlayId + ".json", overlayBytes);
      for (const [path, bytes] of replacementFiles) staged.set("overlays/" + area.packId + "/" + path, bytes);
      nextState.overlays[area.packId + "/" + overlayRef.overlayId] = verifiedOverlay.sequence;
    }

    nextState.packs[area.packId] = {
      schemaVersion: loaded.schemaVersion,
      sequence: loaded.sequence,
      builtAt: loaded.builtAt,
    };
    packs.push(area.packId);
  }

  const stagingDir = options.outDir + ".staging-" + process.pid;
  await rm(stagingDir, { recursive: true, force: true });
  await mkdir(stagingDir, { recursive: true });
  try {
    for (let i = 0; i < rootBytes.length; i++) {
      await writeAtomic(contained(stagingDir, "root", (i + 1) + ".json"), rootBytes[i]);
    }
    await writeAtomic(contained(stagingDir, "trust-directory.json"), directoryBytes);
    await writeAtomic(contained(stagingDir, "revoked-keys.json"), revocationBytes);
    await writeAtomic(contained(stagingDir, "catalog.json"), catalogBytes);
    await writeAtomic(contained(stagingDir, "mirrors.json"), mirrorsBytes);
    for (const [path, bytes] of staged) await writeAtomic(contained(stagingDir, path), bytes);
    await writeAtomic(
      contained(stagingDir, "mirror-state.json"),
      new TextEncoder().encode(JSON.stringify(nextState) + "\n"),
    );
    const backup = options.outDir + ".previous-" + process.pid;
    await rm(backup, { recursive: true, force: true });
    try {
      await rename(options.outDir, backup);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    await rename(stagingDir, options.outDir);
    await rm(backup, { recursive: true, force: true });
  } catch (error) {
    await rm(stagingDir, { recursive: true, force: true });
    throw error;
  }
  return { rootVersion: root.version, catalogVersion: catalog.version, packs };
}
