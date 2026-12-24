/**
 * Same-origin Trust Directory session for schemaVersion 3 downloads.
 * Legacy v1/v2 packs, including Long Beach, do not use this path.
 * Hosting the files does not grant trust: every document is verified locally.
 */
import { createHybridPackVerifier, createPackReader } from "@evacup/core";
import type { PackManifest, PackSource, TrustedHybridKey } from "@evacup/core";
import {
  authorizePack, verifyCatalog, verifyDirectory, verifyRevocations, walkRootChain,
} from "@evacup/trust";
import type { CatalogSnapshot, RevokedKeys, RootMetadata, TrustDirectory } from "@evacup/trust";
import type { KeyValueStore } from "../adapter/storage";

const CATALOG_FLOOR_KEY = "evacup.trust.catalogVersion";

export interface TrustSession {
  readonly root: RootMetadata;
  readonly directory: TrustDirectory;
  readonly revocations: RevokedKeys;
  readonly catalog: CatalogSnapshot;
}

class TrustFetchError extends Error {
  constructor(readonly status: number) {
    super("Trust metadata fetch failed");
  }
}

async function fetchJson(fetchImpl: typeof fetch, url: string): Promise<unknown> {
  const response = await fetchImpl(url, { credentials: "same-origin", referrerPolicy: "no-referrer", cache: "no-store" });
  if (!response.ok) throw new TrustFetchError(response.status);
  return response.json();
}

export async function loadTrustSession(
  fetchImpl: typeof fetch,
  baseUrl: string,
  store: KeyValueStore,
  now = new Date().toISOString(),
): Promise<TrustSession | undefined> {
  const rootUrl = new URL("trust/root/1.json", baseUrl).href;
  let root1: unknown;
  try {
    root1 = await fetchJson(fetchImpl, rootUrl);
  } catch (error) {
    if (error instanceof TrustFetchError && error.status === 404) return undefined;
    throw error;
  }
  const roots: unknown[] = [root1];
  for (let version = 2; version < 20; version++) {
    try {
      roots.push(await fetchJson(fetchImpl, new URL("trust/root/" + version + ".json", baseUrl).href));
    } catch (error) {
      if (error instanceof TrustFetchError && error.status === 404) break;
      throw error;
    }
  }
  const root = await walkRootChain(roots[0], roots.slice(1), { now });
  const directory = await verifyDirectory(await fetchJson(fetchImpl, new URL("trust/trust-directory.json", baseUrl).href), root, { now });
  const revocations = await verifyRevocations(await fetchJson(fetchImpl, new URL("trust/revoked-keys.json", baseUrl).href), root, { now });
  const floorRaw = store.get(CATALOG_FLOOR_KEY);
  const minimumVersion = floorRaw && /^[1-9]\d*$/.test(floorRaw) ? Number(floorRaw) : undefined;
  const catalog = await verifyCatalog(
    await fetchJson(fetchImpl, new URL("trust/catalog.json", baseUrl).href),
    root,
    { now, minimumVersion },
  );
  store.set(CATALOG_FLOOR_KEY, String(catalog.version));
  return { root, directory, revocations, catalog };
}

export function hybridVerifierFor(session: TrustSession) {
  const keys: TrustedHybridKey[] = session.directory.publishers.flatMap((publisher) =>
    publisher.keys.map((key) => ({ keyId: key.keyId, keys: key.keys })));
  return createHybridPackVerifier(keys);
}

export async function authorizeDownloadedV3(
  session: TrustSession, manifest: PackManifest, source: PackSource,
): Promise<void> {
  const area = session.catalog.areas.find((entry) => entry.packId === manifest.packId);
  if (!area) throw new Error("Pack is not listed in the signed catalog");
  const reader = createPackReader(source);
  const zones = await reader.loadZones();
  const points = await reader.loadSafePoints();
  await authorizePack(manifest, {
    directory: session.directory,
    revocations: session.revocations,
    root: session.root,
    catalogArea: area,
    zones,
    points,
  });
}
