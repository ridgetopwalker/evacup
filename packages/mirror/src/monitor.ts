/**
 * Mirror health monitor. Probes listed mirrors and writes a signed mirrors.json
 * report. Dead, stale, or tampered mirrors are quarantined with a reason.
 * Signing uses a caller-supplied key; tests pass a test-only key.
 */
import {
  parseCatalog, parseMirrors, verifyCatalog, verifyDirectory, verifyRevocations, walkRootChain,
} from "@evacup/trust";
import type { MirrorHealthEntry, MirrorsReport, RootMetadata, SigningKeyMaterial } from "@evacup/trust";
import { mirrorsPayload, signPayload } from "@evacup/trust";
import { fetchHttpsBytes, joinUrl } from "./fetch.js";

export interface MonitorOptions {
  readonly mirrors: readonly string[];
  readonly root: RootMetadata;
  readonly signingKey: SigningKeyMaterial;
  readonly fetchImpl?: typeof fetch;
  readonly now?: string;
  readonly previous?: MirrorsReport;
  readonly version?: number;
}

async function probeMirror(
  url: string, root: RootMetadata, newestCatalog: number, fetchImpl: typeof fetch, now: string,
): Promise<MirrorHealthEntry> {
  const checkedAt = now;
  try {
    const started = Date.now();
    const rootBytes = (await fetchHttpsBytes(joinUrl(url, "root/1.json"), fetchImpl)).bytes;
    await walkRootChain(JSON.parse(new TextDecoder().decode(rootBytes)), [], { now });
    const directoryBytes = (await fetchHttpsBytes(joinUrl(url, "trust-directory.json"), fetchImpl)).bytes;
    const revocationBytes = (await fetchHttpsBytes(joinUrl(url, "revoked-keys.json"), fetchImpl)).bytes;
    const catalogFetch = await fetchHttpsBytes(joinUrl(url, "catalog.json"), fetchImpl);
    await verifyDirectory(JSON.parse(new TextDecoder().decode(directoryBytes)), root, { now });
    await verifyRevocations(JSON.parse(new TextDecoder().decode(revocationBytes)), root, { now });
    const catalog = await verifyCatalog(JSON.parse(new TextDecoder().decode(catalogFetch.bytes)), root, { now });
    if (catalog.areas[0]) {
      const sample = catalog.areas[0];
      const manifest = await fetchHttpsBytes(joinUrl(url, "packs/" + sample.packId + "/manifest.json"), fetchImpl);
      const digest = await crypto.subtle.digest("SHA-256", Uint8Array.from(manifest.bytes));
      const hex = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
      if (hex !== sample.manifest.sha256.toLowerCase()) {
        return { url, status: "quarantined", reason: "sampled manifest hash mismatch", checkedAt, latencyMs: Date.now() - started };
      }
    }
    if (catalog.version < newestCatalog) {
      return {
        url, status: "quarantined", reason: "stale catalog", catalogVersion: catalog.version,
        checkedAt, latencyMs: catalogFetch.latencyMs,
      };
    }
    return {
      url, status: "healthy", catalogVersion: catalog.version, checkedAt, latencyMs: catalogFetch.latencyMs,
    };
  } catch (error) {
    return {
      url, status: "quarantined",
      reason: error instanceof Error ? error.message : "probe failed",
      checkedAt,
    };
  }
}

export async function monitorMirrors(options: MonitorOptions): Promise<MirrorsReport> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? new Date().toISOString();
  let newest = 0;
  for (const url of options.mirrors) {
    try {
      const catalogBytes = (await fetchHttpsBytes(joinUrl(url, "catalog.json"), fetchImpl)).bytes;
      const catalog = parseCatalog(JSON.parse(new TextDecoder().decode(catalogBytes)));
      if (catalog && catalog.version > newest) newest = catalog.version;
    } catch {
      // Freshness uses the newest catalog that could be read.
    }
  }
  const mirrors: MirrorHealthEntry[] = [];
  for (const url of options.mirrors) {
    mirrors.push(await probeMirror(url, options.root, newest, fetchImpl, now));
  }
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
  return { ...unsigned, signatures };
}

export function parseExistingMirrors(value: unknown): MirrorsReport | null {
  return parseMirrors(value);
}
