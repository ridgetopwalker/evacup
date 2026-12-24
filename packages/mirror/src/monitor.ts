/**
 * Mirror health monitor. Probes listed mirrors and writes a signed mirrors.json
 * health report. Dead, stale, or tampered mirrors are quarantined with a reason.
 * Freshness uses only catalogs whose signatures verify against the pinned root.
 * A sampled pack is accepted only after its publisher signature, directory
 * authorization, file hashes, and schema v3 expiry all verify. The incoming
 * mirrors.json must also verify against the timestamp role.
 * Signing uses caller-supplied keys; tests pass test-only keys.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { createPackReader } from "@evacup/core";
import type { PackManifest } from "@evacup/core";
import {
  assertCatalogBindings, parseMirrors, sha256Hex, verifyCatalog, verifyDirectory, verifyMirrorsReport,
  verifyRevocations, walkRootChain,
} from "@evacup/trust";
import type { MirrorHealthEntry, MirrorsReport, RootMetadata, SigningKeyMaterial } from "@evacup/trust";
import { mirrorsPayload, signPayload, signaturePlaceholders } from "@evacup/trust";
import { FetchError, fetchHttpsBytes, joinUrl } from "./fetch.js";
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
  if (unique.size === 0) throw new Error("Monitor signing requires at least one timestamp key");
  return [...unique.values()];
}

async function probeMirror(
  url: string, pinned: RootMetadata, rootPin: string, fetchImpl: typeof fetch, now: string,
  allowInsecureLoopback: boolean,
): Promise<VerifiedProbe> {
  const fetchOpts = { allowInsecureLoopback };
  const started = Date.now();
  const rootBytes = (await fetchHttpsBytes(joinUrl(url, "root/1.json"), fetchImpl, fetchOpts)).bytes;
  const pin = await sha256Hex(rootBytes);
  if (pin !== rootPin.replace(/^sha256:/, "").toLowerCase()) {
    throw new Error("root pin mismatch");
  }
  const roots: unknown[] = [JSON.parse(new TextDecoder().decode(rootBytes))];
  for (let version = 2; version < 100; version++) {
    try {
      const bytes = (await fetchHttpsBytes(joinUrl(url, "root/" + version + ".json"), fetchImpl, fetchOpts)).bytes;
      roots.push(JSON.parse(new TextDecoder().decode(bytes)));
    } catch (error) {
      if (error instanceof FetchError && error.status === 404) break;
      throw error;
    }
  }
  const root = await walkRootChain(roots[0], roots.slice(1), { now });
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
  for (const area of catalog.areas) {
    try {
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
      await authorizeMirroredPack(reader, manifest as PackManifest, {
        directory, revocations, root, catalogArea: area, now, requireFresh: true,
      });
    } catch (error) {
      sampleError = error instanceof Error ? error.message : "sampled pack verification failed";
      break;
    }
  }
  return {
    url,
    catalogVersion: catalog.version,
    latencyMs: Date.now() - started,
    sampleError,
  };
}

export async function monitorMirrors(options: MonitorOptions): Promise<MirrorsReport> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? new Date().toISOString();
  const keys = signingKeys(options);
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
  const newest = probes.reduce((max, entry) => Math.max(max, entry.probe?.catalogVersion ?? 0), 0);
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
    version: options.version ?? ((options.previous?.version ?? 0) + 1),
    publishedAt: now,
    expires: new Date(Date.parse(now) + 24 * 60 * 60 * 1000).toISOString(),
    mirrors,
    signatures: signaturePlaceholders(keys),
  };
  const signatures = await signPayload(mirrorsPayload(unsigned), keys);
  const report = { ...unsigned, signatures };
  if (options.outFile) {
    await mkdir(dirname(options.outFile), { recursive: true });
    await writeFile(options.outFile, JSON.stringify(report, null, 2) + "\n");
  }
  return report;
}

export function parseExistingMirrors(value: unknown): MirrorsReport | null {
  return parseMirrors(value);
}
