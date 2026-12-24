/**
 * Mirror sync: copy signed files from an upstream host after verifying the
 * root chain, directory, revocations, catalog, every pack, and every overlay.
 * The tool never needs a signing key. The whole snapshot is staged and swapped
 * only after every object verifies. Newer local content is never replaced.
 */
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { FileNamespace, isRecord, isTimestamp, parsePackManifest } from "@evacup/core";
import {
  assertCatalogBindings, isTrustId, mergeOverlay, parseCatalog, parseOverlay, sha256Hex,
  verifyCatalog, verifyDirectory, verifyMirrorsReport, verifyOverlay, verifyRevocations,
} from "@evacup/trust";
import type { CatalogSnapshot } from "@evacup/trust";
import { discoverRoots } from "./roots.js";
import { discoveryIndex } from "./area-index.js";
import { publishSnapshot, recoverSnapshot, withPublicationLock } from "./publication.js";
import { fetchHttpsBytes, joinUrl } from "./fetch.js";
import { authorizeMirroredPack, openVerifiedPack } from "./pack-auth.js";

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
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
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

function parseMirrorState(record: unknown): MirrorState | null {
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

async function loadState(outDir: string): Promise<MirrorState | undefined> {
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(await readFile(join(outDir, "mirror-state.json")));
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

function assertPackFloor(previous: PackFloor | undefined, manifest: PackFloor): void {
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

function assertNoRollback(latest: MirrorState, next: MirrorState): void {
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

export async function syncMirror(options: SyncOptions): Promise<SyncSummary> {
  const outDir = resolve(options.outDir);
  return withPublicationLock(outDir, async () => {
    await recoverSnapshot(outDir);
    return syncMirrorLocked({ ...options, outDir });
  });
}

async function syncMirrorLocked(options: SyncOptions): Promise<SyncSummary> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? new Date().toISOString();
  const fetchOpts = { allowInsecureLoopback: options.allowInsecureLoopback };
  const get = async (path: string) => (await fetchHttpsBytes(joinUrl(options.upstream, path), fetchImpl, fetchOpts)).bytes;

  const local = await loadState(options.outDir);
  const { root, rootBytes } = await discoverRoots(
    options.upstream, options.rootPin, fetchImpl, now, options.allowInsecureLoopback,
  );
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
  const destinations = new FileNamespace();
  function stage(path: string, bytes: Uint8Array): void {
    if (!destinations.add(path)) throw new Error("Snapshot path collision: " + path);
    staged.set(path, bytes);
  }
  rootBytes.forEach((bytes, i) => stage("root/" + (i + 1) + ".json", bytes));
  stage("trust-directory.json", directoryBytes);
  stage("revoked-keys.json", revocationBytes);
  stage("catalog.json", catalogBytes);
  stage("mirrors.json", mirrorsBytes);
  // Pack floors survive catalog omissions so a dropped pack cannot later return
  // at a lower sequence or an older schema.
  const nextState: MirrorState = {
    rootVersion: root.version,
    catalogVersion: catalog.version,
    packs: Object.assign(Object.create(null), local?.packs),
    overlays: Object.assign(Object.create(null), local?.overlays),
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
    const manifest = parsePackManifest(decode(manifestBytes));
    if (!manifest) throw new Error("Invalid pack manifest for " + area.packId);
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
        const previous = parsePackManifest(decode(localManifestBytes));
        if (!previous || previous.packId !== area.packId) throw new Error("Invalid local pack manifest");
        assertPackFloor(previous, manifest);
      }
    }

    const files = new Map<string, Uint8Array>([["manifest.json", manifestBytes]]);
    for (const file of manifest.files) {
      files.set(file.path, await get("packs/" + area.packId + "/" + file.path));
    }
    const { reader, manifest: loaded } = await openVerifiedPack(files, directory);
    if (loaded.packId !== area.packId) {
      throw new Error("Catalog packId does not match the verified manifest for " + area.packId);
    }
    const verified = await reader.verifyFiles(loaded);
    if (!verified.ok) throw new Error("Pack file verification failed for " + area.packId);
    const contents = await authorizeMirroredPack(reader, loaded, {
      directory, revocations, root, catalogArea: area, now, requireFresh: true,
    });
    const overlayPaths = new FileNamespace();
    for (const [path, bytes] of files) {
      stage("packs/" + area.packId + "/" + path, bytes);
      overlayPaths.add(path);
    }
    const overlayDir = "overlays/" + area.packId + "/";
    for (const ref of area.overlays) {
      if (!overlayPaths.add(ref.overlayId + ".json")) throw new Error("Overlay document path collision");
    }

    for (const overlayRef of area.overlays) {
      if (!isTrustId(overlayRef.overlayId)) throw new Error("Overlay identifier is not a safe path component");
      const overlayBytes = await get("overlays/" + area.packId + "/" + overlayRef.overlayId + ".json");
      if (await sha256Hex(overlayBytes) !== overlayRef.sha256.toLowerCase()
        || overlayBytes.byteLength !== overlayRef.bytes) {
        throw new Error("Overlay hash mismatch for " + overlayRef.overlayId);
      }
      const overlayValue = parseOverlay(decode(overlayBytes));
      if (!overlayValue) throw new Error("Invalid overlay document or replacement path");
      const replacementFiles = new Map<string, Uint8Array>();
      for (const operation of overlayValue.operations) {
        if (operation.op !== "replace-zone") continue;
        const path = operation.file.path;
        if (!overlayPaths.add(path)) throw new Error("Overlay replacement path collision: " + path);
        replacementFiles.set(path, await get(overlayDir + path));
      }
      const previousOverlay = local?.overlays[area.packId + "/" + overlayRef.overlayId];
      const verifiedOverlay = await verifyOverlay(overlayValue, {
        directory, revocations, packId: area.packId, baseSequence: area.sequence,
        minimumOverlaySequence: previousOverlay, root, zones: contents.zones, basePoints: contents.points,
        replacementFiles, sourceIds: loaded.sources.map((source) => source.id), fips: contents.fips, options: { now },
      });
      if (verifiedOverlay.document.overlayId !== overlayRef.overlayId) {
        throw new Error("Catalog overlayId does not match the signed overlay " + overlayRef.overlayId);
      }
      if (verifiedOverlay.document.sequence !== overlayRef.sequence) {
        throw new Error("Catalog overlay sequence does not match " + overlayRef.overlayId);
      }
      mergeOverlay({ points: contents.points, zones: contents.zones }, verifiedOverlay);
      stage(overlayDir + overlayRef.overlayId + ".json", overlayBytes);
      for (const [path, bytes] of replacementFiles) stage(overlayDir + path, bytes);
      nextState.overlays[area.packId + "/" + overlayRef.overlayId] = verifiedOverlay.document.sequence;
    }

    nextState.packs[area.packId] = {
      schemaVersion: loaded.schemaVersion,
      sequence: loaded.sequence,
      builtAt: loaded.builtAt,
    };
    packs.push(area.packId);
  }

  stage("packs/index.json", await discoveryIndex(catalog, get));
  stage("mirror-state.json", new TextEncoder().encode(JSON.stringify(nextState) + "\n"));
  const stagingDir = await mkdtemp(options.outDir + ".snapshot-");
  try {
    for (const [path, bytes] of staged) {
      const target = contained(stagingDir, path);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, bytes, { flag: "wx" });
    }
    const latest = await loadState(options.outDir);
    if (local && !latest) throw new Error("Local mirror state disappeared during publication");
    if (latest) assertNoRollback(latest, nextState);
    await publishSnapshot(options.outDir, stagingDir);
  } catch (error) {
    await rm(stagingDir, { recursive: true, force: true });
    throw error;
  }
  return { rootVersion: root.version, catalogVersion: catalog.version, packs };
}
