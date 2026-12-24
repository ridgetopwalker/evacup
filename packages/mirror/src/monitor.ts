/**
 * Mirror health monitor. Probes listed mirrors and writes a signed mirrors.json
 * health report. Dead, stale, or tampered mirrors are quarantined with a reason.
 * Freshness uses only catalogs whose signatures verify against the pinned root.
 * Signing uses a caller-supplied key; tests pass a test-only key.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import {
  assertCatalogBindings, parseMirrors, sha256Hex, verifyCatalog, verifyDirectory, verifyRevocations,
  walkRootChain,
} from "@evacup/trust";
import type { MirrorHealthEntry, MirrorsReport, RootMetadata, SigningKeyMaterial } from "@evacup/trust";
import { mirrorsPayload, signPayload } from "@evacup/trust";
import { FetchError, fetchHttpsBytes, joinUrl } from "./fetch.js";

export interface MonitorOptions {
  readonly mirrors: readonly string[];
  readonly root: RootMetadata;
  readonly rootPin: string;
  readonly signingKey: SigningKeyMaterial;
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
  await verifyDirectory(JSON.parse(new TextDecoder().decode(directoryBytes)), root, { now });
  await verifyRevocations(JSON.parse(new TextDecoder().decode(revocationBytes)), root, { now });
  const catalog = await verifyCatalog(JSON.parse(new TextDecoder().decode(catalogFetch.bytes)), root, { now });
  await assertCatalogBindings(catalog, directoryBytes, revocationBytes, mirrorsBytes);

  let sampleError: string | undefined;
  for (const area of catalog.areas) {
    const manifest = await fetchHttpsBytes(joinUrl(url, "packs/" + area.packId + "/manifest.json"), fetchImpl, fetchOpts);
    if (await sha256Hex(manifest.bytes) !== area.manifest.sha256.toLowerCase()
      || manifest.bytes.byteLength !== area.manifest.bytes) {
      sampleError = "sampled manifest hash mismatch";
      break;
    }
    const parsed = JSON.parse(new TextDecoder().decode(manifest.bytes)) as { files?: { path: string; sha256: string; bytes: number }[] };
    const sample = parsed.files?.[0];
    if (sample) {
      const file = await fetchHttpsBytes(joinUrl(url, "packs/" + area.packId + "/" + sample.path), fetchImpl, fetchOpts);
      if (await sha256Hex(file.bytes) !== sample.sha256.toLowerCase() || file.bytes.byteLength !== sample.bytes) {
        sampleError = "sampled pack file hash mismatch";
        break;
      }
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
    signatures: [
      { alg: "Ed25519", keyId: options.signingKey.keyId, value: "" },
      ...(options.signingKey.mlDsa65SecretKey
        ? [{ alg: "ML-DSA-65" as const, keyId: options.signingKey.keyId, value: "" }] : []),
    ],
  };
  const signatures = await signPayload(mirrorsPayload(unsigned), [options.signingKey]);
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
