/**
 * Mirror sync: copy signed files from an upstream host after verifying the
 * root chain, directory, revocations, catalog, every pack, and every overlay.
 * The tool never needs a signing key. The whole snapshot is staged and swapped
 * only after every object verifies. Newer local content is never replaced.
 */
import { createHash } from "node:crypto";
import { mkdir, open, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { createPackReader } from "@evacup/core";
import type { PackManifest } from "@evacup/core";
import {
  assertCatalogBindings, isOverlayReplacementPath, isTrustId, mergeOverlay, parseCatalog, sha256Hex,
  verifyCatalog, verifyDirectory, verifyMirrorsReport, verifyOverlay, verifyRevocations, walkRootChain,
} from "@evacup/trust";
import type { CatalogSnapshot, RootMetadata } from "@evacup/trust";
import { FetchError, fetchHttpsBytes, joinUrl } from "./fetch.js";
import { authorizeMirroredPack, memoryPackSource, openVerifiedPack } from "./pack-auth.js";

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

interface PackFloor {
  readonly schemaVersion: number;
  readonly sequence?: number;
  readonly builtAt: string;
}

interface MirrorState {
  readonly rootVersion: number;
  readonly catalogVersion: number;
  readonly packs: Record<string, PackFloor>;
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
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw new Error("Local file is unreadable: " + path);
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

function decode(bytes: Uint8Array): unknown {
  return JSON.parse(new TextDecoder().decode(bytes));
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1;
}

function parsePackFloor(value: unknown): PackFloor | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  if (!isPositiveInteger(record.schemaVersion) || typeof record.builtAt !== "string" || record.builtAt.length === 0) {
    return null;
  }
  if (record.sequence !== undefined && !isPositiveInteger(record.sequence)) return null;
  return {
    schemaVersion: record.schemaVersion,
    sequence: record.sequence as number | undefined,
    builtAt: record.builtAt,
  };
}

function parseMirrorState(value: unknown): MirrorState | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  if (!isPositiveInteger(record.rootVersion) || !isPositiveInteger(record.catalogVersion)) return null;
  if (!record.packs || typeof record.packs !== "object" || Array.isArray(record.packs)) return null;
  if (!record.overlays || typeof record.overlays !== "object" || Array.isArray(record.overlays)) return null;
  const packs: Record<string, PackFloor> = {};
  for (const [packId, floor] of Object.entries(record.packs as Record<string, unknown>)) {
    if (!isTrustId(packId)) return null;
    const parsed = parsePackFloor(floor);
    if (!parsed) return null;
    packs[packId] = parsed;
  }
  const overlays: Record<string, number> = {};
  for (const [overlayKey, sequence] of Object.entries(record.overlays as Record<string, unknown>)) {
    if (!isPositiveInteger(sequence)) return null;
    overlays[overlayKey] = sequence;
  }
  return {
    rootVersion: record.rootVersion,
    catalogVersion: record.catalogVersion,
    packs,
    overlays,
  };
}

async function loadState(outDir: string): Promise<MirrorState | undefined> {
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(await readFile(join(outDir, "mirror-state.json")));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw new Error("Local mirror-state.json is unreadable; refusing to drop rollback protection");
  }
  try {
    const parsed = parseMirrorState(JSON.parse(new TextDecoder().decode(bytes)));
    if (!parsed) throw new Error("invalid");
    return parsed;
  } catch {
    throw new Error("Local mirror-state.json is unreadable; refusing to drop rollback protection");
  }
}

function assertPackFloor(previous: PackFloor | undefined, manifest: PackManifest): void {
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

async function withMirrorLock<T>(outDir: string, run: () => Promise<T>): Promise<T> {
  const lockPath = outDir + ".lock";
  let handle;
  try {
    handle = await open(lockPath, "wx");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") {
      throw new Error("Another mirror sync holds the publication lock");
    }
    throw error;
  }
  try {
    return await run();
  } finally {
    await handle.close();
    await rm(lockPath, { force: true });
  }
}

async function publishSnapshot(outDir: string, stagingDir: string): Promise<void> {
  const backup = outDir + ".previous-" + process.pid;
  await rm(backup, { recursive: true, force: true });
  let movedLive = false;
  try {
    await rename(outDir, backup);
    movedLive = true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  try {
    await rename(stagingDir, outDir);
  } catch (error) {
    if (movedLive) {
      try {
        await rename(backup, outDir);
      } catch {
        throw new Error("Mirror publication failed and the previous snapshot could not be restored");
      }
    }
    throw error;
  }
  await rm(backup, { recursive: true, force: true });
}

export async function syncMirror(options: SyncOptions): Promise<SyncSummary> {
  await mkdir(resolve(options.outDir, ".."), { recursive: true });
  return withMirrorLock(options.outDir, () => syncMirrorLocked(options));
}

async function syncMirrorLocked(options: SyncOptions): Promise<SyncSummary> {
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
  // Pack floors survive catalog omissions so a dropped pack cannot later return
  // at a lower sequence or an older schema.
  const nextState: MirrorState = {
    rootVersion: root.version,
    catalogVersion: catalog.version,
    packs: { ...(local?.packs ?? {}) },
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
    if (manifest.packId !== area.packId) {
      throw new Error("Catalog packId does not match the manifest for " + area.packId);
    }
    if (manifest.schemaVersion === 3) {
      if (manifest.publisherId !== area.publisherId || manifest.sequence !== area.sequence) {
        throw new Error("Catalog publisher or sequence does not match the manifest for " + area.packId);
      }
    }
    assertPackFloor(local?.packs[area.packId], manifest);
    if (!local?.packs[area.packId]) {
      const localManifestBytes = await readBytes(join(options.outDir, "packs", area.packId, "manifest.json"));
      if (localManifestBytes) {
        assertPackFloor(parsePackFloor(decode(localManifestBytes)) ?? undefined, manifest);
        const localManifest = decode(localManifestBytes) as PackManifest;
        assertPackFloor({
          schemaVersion: localManifest.schemaVersion,
          sequence: localManifest.sequence,
          builtAt: localManifest.builtAt,
        }, manifest);
      }
    }

    const files = new Map<string, Uint8Array>([["manifest.json", manifestBytes]]);
    const preview = await createPackReader(memoryPackSource(files)).readManifest();
    for (const file of preview.files) {
      files.set(file.path, await get("packs/" + area.packId + "/" + file.path));
    }
    const { reader, manifest: loaded } = await openVerifiedPack(files, directory);
    if (loaded.packId !== area.packId) {
      throw new Error("Catalog packId does not match the verified manifest for " + area.packId);
    }
    const verified = await reader.verifyFiles(loaded);
    if (!verified.ok) throw new Error("Pack file verification failed for " + area.packId);
    const contents = await authorizeMirroredPack(reader, loaded, {
      directory, revocations, root, catalogArea: area, now,
    });
    for (const [path, bytes] of files) staged.set("packs/" + area.packId + "/" + path, bytes);

    for (const overlayRef of area.overlays) {
      if (!isTrustId(overlayRef.overlayId)) throw new Error("Overlay identifier is not a safe path component");
      const overlayBytes = await get("overlays/" + area.packId + "/" + overlayRef.overlayId + ".json");
      if (await sha256Hex(overlayBytes) !== overlayRef.sha256.toLowerCase()
        || overlayBytes.byteLength !== overlayRef.bytes) {
        throw new Error("Overlay hash mismatch for " + overlayRef.overlayId);
      }
      const overlayValue = decode(overlayBytes);
      const overlayPreview = overlayValue as { operations?: { op: string; file?: { path: string } }[] };
      const replacementFiles = new Map<string, Uint8Array>();
      for (const operation of overlayPreview.operations ?? []) {
        if (operation.op !== "replace-zone") continue;
        const path = operation.file?.path;
        if (!isOverlayReplacementPath(path)) {
          throw new Error("Overlay replacement path is not contained in the overlay directory");
        }
        if (path === overlayRef.overlayId + ".json"
          || area.overlays.some((other) => path === other.overlayId + ".json")
          || loaded.files.some((file) => file.path === path)
          || path === "manifest.json") {
          throw new Error("Overlay replacement path collides with a snapshot file");
        }
        const stagedPath = "overlays/" + area.packId + "/" + path;
        if (staged.has(stagedPath)) {
          throw new Error("Overlay replacement path collides with another overlay file");
        }
        replacementFiles.set(path, await get("overlays/" + area.packId + "/" + path));
      }
      const previousOverlay = local?.overlays[area.packId + "/" + overlayRef.overlayId];
      const verifiedOverlay = await verifyOverlay(overlayValue, {
        directory, revocations, packId: area.packId, baseSequence: area.sequence,
        minimumOverlaySequence: previousOverlay, root, zones: contents.zones, basePoints: contents.points,
        replacementFiles, fips: contents.fips, options: { now },
      });
      if (verifiedOverlay.document.overlayId !== overlayRef.overlayId) {
        throw new Error("Catalog overlayId does not match the signed overlay " + overlayRef.overlayId);
      }
      if (verifiedOverlay.document.sequence !== overlayRef.sequence) {
        throw new Error("Catalog overlay sequence does not match " + overlayRef.overlayId);
      }
      mergeOverlay({ points: contents.points, zones: contents.zones }, verifiedOverlay);
      staged.set("overlays/" + area.packId + "/" + overlayRef.overlayId + ".json", overlayBytes);
      for (const [path, bytes] of replacementFiles) staged.set("overlays/" + area.packId + "/" + path, bytes);
      nextState.overlays[area.packId + "/" + overlayRef.overlayId] = verifiedOverlay.document.sequence;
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
    const latest = await loadState(options.outDir);
    if (latest) {
      if (root.version < latest.rootVersion || catalog.version < latest.catalogVersion) {
        throw new Error("Refusing to publish after a newer local snapshot appeared");
      }
      for (const [packId, floor] of Object.entries(latest.packs)) {
        const incoming = nextState.packs[packId];
        if (!incoming) continue;
        assertPackFloor(floor, {
          schemaVersion: incoming.schemaVersion,
          sequence: incoming.sequence,
          builtAt: incoming.builtAt,
        } as PackManifest);
      }
    }
    await publishSnapshot(options.outDir, stagingDir);
  } catch (error) {
    await rm(stagingDir, { recursive: true, force: true });
    throw error;
  }
  return { rootVersion: root.version, catalogVersion: catalog.version, packs };
}
