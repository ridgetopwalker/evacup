/**
 * Mirror health monitor. Probes listed mirrors and writes a signed mirrors.json
 * health report. Dead, stale, or tampered mirrors are quarantined with a reason.
 * Freshness uses only catalogs whose signatures verify against the pinned root.
 * A sampled pack is accepted only after its publisher signature, directory
 * authorization, file hashes, and schema v3 expiry all verify. The incoming
 * mirrors.json must also verify against the timestamp role.
 * Signing uses caller-supplied keys; tests pass test-only keys.
 */
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { createPackReader } from "@evacup/core";
import {
  assertCatalogBindings, assertThreshold, parseMirrors, sha256Hex, verifyCatalog, verifyDirectory, verifyMirrorsReport,
  trustedKeysFromRoot, verifyRevocations,
} from "@evacup/trust";
import type { MirrorHealthEntry, MirrorsReport, RootMetadata, SigningKeyMaterial } from "@evacup/trust";
import { mirrorsPayload, signPayload, signaturePlaceholders } from "@evacup/trust";
import { discoveryIndex } from "./area-index.js";
import { withPublicationLock, writeReport } from "./publication.js";
import { discoverRoots } from "./roots.js";
import { fetchHttpsBytes, joinUrl } from "./fetch.js";
import { authorizeMirroredPack, memoryPackSource, openVerifiedPack } from "./pack-auth.js";

export interface MonitorOptions {
  readonly mirrors: readonly string[];
  readonly root: RootMetadata;
  readonly rootPin: string;
  readonly signingKey?: SigningKeyMaterial;
  readonly signingKeys?: readonly SigningKeyMaterial[];
  readonly fetchImpl?: typeof fetch;
  readonly now?: string;
  readonly previous?: MirrorsReport;
  readonly version?: number;
  readonly allowInsecureLoopback?: boolean;
  readonly outFile?: string;
}

interface VerifiedProbe {
  readonly url: string;
  readonly catalogVersion: number;
  readonly latencyMs: number;
  readonly sampleError?: string;
}

function signingKeys(options: MonitorOptions): SigningKeyMaterial[] {
  const keys = [...(options.signingKeys ?? []), ...(options.signingKey ? [options.signingKey] : [])];
  const unique = new Map(keys.map((key) => [key.keyId, key]));
  const role = options.root.roles.timestamp;
  if ([...unique.keys()].some((id) => !role.keyIds.includes(id)) || unique.size < role.threshold) {
    throw new Error("Monitor signing requires " + role.threshold + " distinct timestamp role keys");
  }
  return [...unique.values()];
}

async function probeMirror(
  url: string, pinned: RootMetadata, rootPin: string, fetchImpl: typeof fetch, now: string,
  allowInsecureLoopback: boolean,
): Promise<VerifiedProbe> {
  const fetchOpts = { allowInsecureLoopback };
  const started = Date.now();
  const { root } = await discoverRoots(url, rootPin, fetchImpl, now, allowInsecureLoopback);
  if (root.version < pinned.version) throw new Error("root chain is older than the pinned root");
  const directoryBytes = (await fetchHttpsBytes(joinUrl(url, "trust-directory.json"), fetchImpl, fetchOpts)).bytes;
  const revocationBytes = (await fetchHttpsBytes(joinUrl(url, "revoked-keys.json"), fetchImpl, fetchOpts)).bytes;
  const catalogFetch = await fetchHttpsBytes(joinUrl(url, "catalog.json"), fetchImpl, fetchOpts);
  const mirrorsBytes = (await fetchHttpsBytes(joinUrl(url, "mirrors.json"), fetchImpl, fetchOpts)).bytes;
  const directory = await verifyDirectory(JSON.parse(new TextDecoder().decode(directoryBytes)), root, { now });
  const revocations = await verifyRevocations(JSON.parse(new TextDecoder().decode(revocationBytes)), root, { now });
  const catalog = await verifyCatalog(JSON.parse(new TextDecoder().decode(catalogFetch.bytes)), root, { now });
  await assertCatalogBindings(catalog, directoryBytes, revocationBytes, mirrorsBytes);
  await verifyMirrorsReport(JSON.parse(new TextDecoder().decode(mirrorsBytes)), root, { now });

  let sampleError: string | undefined;
  try {
    await discoveryIndex(catalog, async (path) => (await fetchHttpsBytes(joinUrl(url, path), fetchImpl, fetchOpts)).bytes);
    for (const area of catalog.areas) {
      const manifestFetch = await fetchHttpsBytes(
        joinUrl(url, "packs/" + area.packId + "/manifest.json"), fetchImpl, fetchOpts,
      );
      if (await sha256Hex(manifestFetch.bytes) !== area.manifest.sha256.toLowerCase()
        || manifestFetch.bytes.byteLength !== area.manifest.bytes) {
        throw new Error("sampled manifest hash mismatch");
      }
      const files = new Map<string, Uint8Array>([["manifest.json", manifestFetch.bytes]]);
      const preview = await createPackReader(memoryPackSource(files)).readManifest();
      if (preview.packId !== area.packId) throw new Error("sampled packId mismatch");
      for (const file of preview.files) {
        files.set(file.path, (await fetchHttpsBytes(
          joinUrl(url, "packs/" + area.packId + "/" + file.path), fetchImpl, fetchOpts,
        )).bytes);
      }
      const { reader, manifest } = await openVerifiedPack(files, directory);
      const verified = await reader.verifyFiles(manifest);
      if (!verified.ok) throw new Error("sampled pack file hash mismatch");
      await authorizeMirroredPack(reader, manifest, {
        directory, revocations, root, catalogArea: area, now, requireFresh: true,
      });
    }
  } catch (error) {
    sampleError = error instanceof Error ? error.message : "sampled pack verification failed";
  }
  return {
    url,
    catalogVersion: catalog.version,
    latencyMs: Date.now() - started,
    sampleError,
  };
}

async function readReport(path: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw new Error("Previous mirrors report is unreadable");
  }
}

export async function monitorMirrors(options: MonitorOptions): Promise<MirrorsReport> {
  if (!options.outFile) return createReport(options);
  const outFile = resolve(options.outFile);
  return withPublicationLock(outFile, () => createReport({ ...options, outFile }));
}

async function createReport(options: MonitorOptions): Promise<MirrorsReport> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? new Date().toISOString();
  const keys = signingKeys(options);
  let previousVersion = 0;
  let highestSeen = 0;
  const stored = options.outFile ? await readReport(options.outFile) : undefined;
  for (const value of [stored, options.previous]) {
    if (value === undefined) continue;
    const previous = parseMirrors(value);
    if (!previous) throw new Error("Previous mirrors report is invalid");
    // Expiry ends a report's use as live health data. Its authenticated floors survive.
    await assertThreshold(mirrorsPayload(previous), previous.signatures,
      trustedKeysFromRoot(options.root), options.root.roles.timestamp);
    previousVersion = Math.max(previousVersion, previous.version);
    highestSeen = Math.max(highestSeen, previous.newestCatalogVersion ?? 0);
    for (const entry of previous.mirrors) highestSeen = Math.max(highestSeen, entry.catalogVersion ?? 0);
  }
  const version = options.version ?? previousVersion + 1;
  if (!Number.isSafeInteger(version) || version <= previousVersion) throw new Error("Report version must increase");
  const probes: { url: string; probe?: VerifiedProbe; error?: string }[] = [];
  for (const url of options.mirrors) {
    try {
      probes.push({
        url,
        probe: await probeMirror(url, options.root, options.rootPin, fetchImpl, now, options.allowInsecureLoopback === true),
      });
    } catch (error) {
      probes.push({ url, error: error instanceof Error ? error.message : "probe failed" });
    }
  }
  const newest = probes.reduce((max, entry) => Math.max(max, entry.probe?.catalogVersion ?? 0), highestSeen);
  const mirrors: MirrorHealthEntry[] = probes.map((entry) => {
    if (!entry.probe) {
      return { url: entry.url, status: "quarantined", reason: entry.error ?? "probe failed", checkedAt: now };
    }
    if (entry.probe.sampleError) {
      return {
        url: entry.url, status: "quarantined", reason: entry.probe.sampleError,
        catalogVersion: entry.probe.catalogVersion, checkedAt: now, latencyMs: entry.probe.latencyMs,
      };
    }
    if (newest > 0 && entry.probe.catalogVersion < newest) {
      return {
        url: entry.url, status: "quarantined", reason: "stale catalog",
        catalogVersion: entry.probe.catalogVersion, checkedAt: now, latencyMs: entry.probe.latencyMs,
      };
    }
    return {
      url: entry.url, status: "healthy", catalogVersion: entry.probe.catalogVersion,
      checkedAt: now, latencyMs: entry.probe.latencyMs,
    };
  });
  const unsigned: MirrorsReport = {
    _type: "evacup-mirrors",
    specVersion: 1,
    version,
    publishedAt: now,
    expires: new Date(Date.parse(now) + 24 * 60 * 60 * 1000).toISOString(),
    newestCatalogVersion: newest || undefined,
    mirrors,
    signatures: signaturePlaceholders(keys),
  };
  const signatures = await signPayload(mirrorsPayload(unsigned), keys);
  const report = await verifyMirrorsReport({ ...unsigned, signatures }, options.root, { now });
  if (options.outFile) await writeReport(options.outFile, JSON.stringify(report, null, 2) + "\n");
  return report;
}

export function parseExistingMirrors(value: unknown): MirrorsReport | null {
  return parseMirrors(value);
}
