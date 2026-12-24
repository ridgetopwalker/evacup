/**
 * Same-origin Trust Directory session for schemaVersion 3 packs.
 * Legacy v1/v2 packs, including Long Beach, do not use this path.
 * Hosting the files does not grant trust: every document is verified locally
 * against an independently configured root/1.json fingerprint.
 */
import { createHybridPackVerifier, createPackReader, packFipsCodes } from "@evacup/core";
import type { PackManifest, PackSource, TrustedHybridKey } from "@evacup/core";
import {
  authorizationZones, authorizePack, isExpired, sha256Hex, TrustError, verifyCatalog, verifyDirectory,
  verifyRevocations, walkRootChain,
} from "@evacup/trust";
import type { CatalogSnapshot, RevokedKeys, RootMetadata, TrustDirectory } from "@evacup/trust";
import type { KeyValueStore } from "../adapter/storage";
import { parseBaseUrl } from "./cachePackSource";

const CATALOG_FLOOR_KEY = "evacup.trust.catalogVersion";
const ROOT_FLOOR_KEY = "evacup.trust.rootVersion";
const HYBRID_KEYS_KEY = "evacup.trust.hybridKeys.v1";

/**
 * SHA-256 of the production root/1.json bytes, configured independently of the
 * pack host. Production keys wait for an offline ceremony, so this stays unset
 * and schemaVersion 3 ingestion fails closed until a pin is published.
 */
export const PRODUCTION_ROOT_PIN: string | undefined = undefined;

/** Matches packages/mirror root discovery: versions 1–99, then fail if 100 exists. */
export const ROOT_DISCOVERY_LIMIT = 99;

export interface TrustSession {
  readonly root: RootMetadata;
  readonly directory: TrustDirectory;
  readonly revocations: RevokedKeys;
  readonly catalog: CatalogSnapshot;
}

export interface LoadTrustSessionOptions {
  readonly fetch: typeof fetch;
  readonly baseUrl: string;
  readonly store: KeyValueStore;
  readonly rootPin?: string;
  readonly expectedOrigin?: string;
  readonly now?: string | (() => string);
}

export type TrustSessionCache = (() => Promise<TrustSession>) & {
  /** Drop the cached session and fetch trust metadata again. */
  refresh(): Promise<TrustSession>;
};

function resolveNow(now: LoadTrustSessionOptions["now"]): string {
  if (typeof now === "function") return now();
  return now ?? new Date().toISOString();
}

class TrustFetchError extends Error {
  constructor(readonly status: number) {
    super("Trust metadata fetch failed");
  }
}

function normalizeRootPin(pin: string | undefined): string | undefined {
  if (typeof pin !== "string") return undefined;
  const hex = pin.replace(/^sha256:/i, "").trim().toLowerCase();
  return /^[a-f0-9]{64}$/.test(hex) ? hex : undefined;
}

function readPositiveFloor(store: KeyValueStore, key: string): number | undefined {
  const raw = store.get(key);
  if (raw == null) return undefined;
  if (raw.trim() === "") {
    throw new Error("Trust rollback history is unreadable");
  }
  if (!/^[1-9]\d*$/.test(raw)) {
    throw new Error("Trust rollback history is unreadable");
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new Error("Trust rollback history is unreadable");
  }
  return value;
}

async function fetchTrustBytes(
  fetchImpl: typeof fetch,
  url: string,
  expectedOrigin: string,
): Promise<Uint8Array> {
  const response = await fetchImpl(url, {
    credentials: "same-origin",
    referrerPolicy: "no-referrer",
    cache: "no-store",
  });
  if (response.type === "opaque" || response.type === "opaqueredirect") {
    throw new TrustFetchError(0);
  }
  if (response.url) {
    try {
      const finalUrl = new URL(response.url, url);
      if (finalUrl.origin !== expectedOrigin) {
        throw new TrustFetchError(0);
      }
    } catch (error) {
      if (error instanceof TrustFetchError) throw error;
      throw new TrustFetchError(0);
    }
  }
  // Partial content is not a complete trust document.
  if (response.status !== 200) throw new TrustFetchError(response.status);
  return new Uint8Array(await response.arrayBuffer());
}

function decodeJson(bytes: Uint8Array): unknown {
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
}

async function assertCatalogFileBinding(
  bytes: Uint8Array,
  version: number,
  expected: { readonly sha256: string; readonly bytes: number; readonly version: number },
  label: string,
): Promise<void> {
  if (
    bytes.byteLength !== expected.bytes
    || version !== expected.version
    || await sha256Hex(bytes) !== expected.sha256.toLowerCase()
  ) {
    throw new Error("Catalog " + label + " binding does not match");
  }
}

export function trustSessionExpired(session: TrustSession, now: string): boolean {
  return isExpired(session.root.expires, now)
    || isExpired(session.directory.expires, now)
    || isExpired(session.catalog.expires, now);
}

export async function loadTrustSession(options: LoadTrustSessionOptions): Promise<TrustSession> {
  const parsedBase = parseBaseUrl(options.baseUrl, options.expectedOrigin);
  if (!parsedBase) throw new Error("Trust metadata base URL is invalid");
  const pin = normalizeRootPin(options.rootPin);
  if (!pin) {
    throw new Error("SchemaVersion 3 packs require an independently configured root fingerprint");
  }

  const now = resolveNow(options.now);
  const origin = parsedBase.origin;
  const root1Bytes = await fetchTrustBytes(
    options.fetch,
    new URL("trust/root/1.json", parsedBase).href,
    origin,
  );
  if (await sha256Hex(root1Bytes) !== pin) {
    throw new Error("Root pin does not match trust/root/1.json");
  }

  const roots: unknown[] = [decodeJson(root1Bytes)];
  for (let version = 2; version <= ROOT_DISCOVERY_LIMIT + 1; version++) {
    try {
      const bytes = await fetchTrustBytes(
        options.fetch,
        new URL("trust/root/" + version + ".json", parsedBase).href,
        origin,
      );
      if (version > ROOT_DISCOVERY_LIMIT) {
        throw new Error("Root chain exceeds the discovery limit of " + ROOT_DISCOVERY_LIMIT);
      }
      roots.push(decodeJson(bytes));
    } catch (error) {
      if (error instanceof TrustFetchError && error.status === 404) break;
      throw error;
    }
  }

  const root = await walkRootChain(roots[0], roots.slice(1), { now });
  const storedRoot = readPositiveFloor(options.store, ROOT_FLOOR_KEY);
  if (storedRoot !== undefined && root.version < storedRoot) {
    throw new Error("Root chain is older than the trusted minimum");
  }

  const directoryBytes = await fetchTrustBytes(
    options.fetch,
    new URL("trust/trust-directory.json", parsedBase).href,
    origin,
  );
  const directory = await verifyDirectory(decodeJson(directoryBytes), root, { now });
  const revocationBytes = await fetchTrustBytes(
    options.fetch,
    new URL("trust/revoked-keys.json", parsedBase).href,
    origin,
  );
  const revocations = await verifyRevocations(decodeJson(revocationBytes), root, { now });
  const minimumVersion = readPositiveFloor(options.store, CATALOG_FLOOR_KEY);
  const catalog = await verifyCatalog(
    decodeJson(await fetchTrustBytes(
      options.fetch,
      new URL("trust/catalog.json", parsedBase).href,
      origin,
    )),
    root,
    { now, minimumVersion },
  );
  // Catalog hashes bind the exact directory and revocation bytes. Revocations
  // have no expiry, so an older signed list must not ride with a newer catalog.
  await assertCatalogFileBinding(directoryBytes, directory.version, catalog.directory, "directory");
  await assertCatalogFileBinding(revocationBytes, revocations.version, catalog.revocations, "revocations");

  options.store.set(ROOT_FLOOR_KEY, String(root.version));
  options.store.set(CATALOG_FLOOR_KEY, String(catalog.version));
  return { root, directory, revocations, catalog };
}

/**
 * Caches a verified session, retries after a rejection, and reloads once the
 * cached root, directory, or catalog has expired.
 */
export function createTrustSessionCache(options: LoadTrustSessionOptions): TrustSessionCache {
  let cached: TrustSession | undefined;
  let inflight: Promise<TrustSession> | undefined;

  const load: TrustSessionCache = (async () => {
    const now = resolveNow(options.now);
    if (cached && !trustSessionExpired(cached, now)) return cached;
    if (inflight) return inflight;
    inflight = loadTrustSession({ ...options, now }).then((session) => {
      cached = session;
      return session;
    }).catch((error: unknown) => {
      cached = undefined;
      throw error;
    }).finally(() => {
      inflight = undefined;
    });
    return inflight;
  }) as TrustSessionCache;

  load.refresh = async () => {
    cached = undefined;
    if (inflight) {
      try {
        await inflight;
      } catch {
        // A failed in-flight load must not block the forced refresh.
      }
      cached = undefined;
    }
    return load();
  };

  return load;
}

export function hybridVerifierFor(session: TrustSession) {
  const keys: TrustedHybridKey[] = session.directory.publishers.flatMap((publisher) =>
    publisher.keys.map((key) => ({ keyId: key.keyId, keys: key.keys })));
  return createHybridPackVerifier(keys);
}

/** Last verified publisher keys, so an installed v3 pack can still open offline. */
export function persistHybridKeys(store: KeyValueStore, session: TrustSession): void {
  const keys: TrustedHybridKey[] = session.directory.publishers.flatMap((publisher) =>
    publisher.keys.map((key) => ({ keyId: key.keyId, keys: key.keys })));
  store.set(HYBRID_KEYS_KEY, JSON.stringify(keys));
}

function parseTrustedHybridKey(value: unknown): TrustedHybridKey | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const rec = value as Record<string, unknown>;
  if (typeof rec.keyId !== "string" || rec.keyId.trim().length === 0) return undefined;
  if (!Array.isArray(rec.keys) || rec.keys.length === 0) return undefined;
  const keys: TrustedHybridKey["keys"][number][] = [];
  for (const item of rec.keys) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return undefined;
    const key = item as Record<string, unknown>;
    if ((key.alg !== "Ed25519" && key.alg !== "ML-DSA-65") || typeof key.publicKey !== "string" || key.publicKey.length === 0) {
      return undefined;
    }
    keys.push({ alg: key.alg, publicKey: key.publicKey });
  }
  return { keyId: rec.keyId, keys };
}

export function readPersistedHybridKeys(store: KeyValueStore): TrustedHybridKey[] | undefined {
  const raw = store.get(HYBRID_KEYS_KEY);
  if (!raw) return undefined;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.length === 0) return undefined;
    const keys: TrustedHybridKey[] = [];
    for (const item of parsed) {
      const key = parseTrustedHybridKey(item);
      if (!key) return undefined;
      keys.push(key);
    }
    return keys;
  } catch {
    return undefined;
  }
}

/** Live trust verification for an online download. Never uses persisted keys. */
export async function verifyHybridOnline(
  store: KeyValueStore,
  loadSession: () => Promise<TrustSession>,
  payload: Uint8Array,
  manifest: PackManifest,
): Promise<boolean> {
  const session = await loadSession();
  persistHybridKeys(store, session);
  return hybridVerifierFor(session)(payload, manifest);
}

export async function verifyHybridWithTrustFallback(
  store: KeyValueStore,
  loadSession: () => Promise<TrustSession>,
  payload: Uint8Array,
  manifest: PackManifest,
): Promise<boolean> {
  try {
    return await verifyHybridOnline(store, loadSession, payload, manifest);
  } catch (error) {
    const keys = readPersistedHybridKeys(store);
    if (!keys) throw error;
    return createHybridPackVerifier(keys)(payload, manifest);
  }
}

function trustErrorCode(error: unknown): string | undefined {
  if (!error || typeof error !== "object") return undefined;
  if ("code" in error && typeof (error as { code?: unknown }).code === "string") {
    return (error as { code: string }).code;
  }
  if ("cause" in error) return trustErrorCode((error as { cause?: unknown }).cause);
  return undefined;
}

/** True when a cached catalog no longer matches the pack being authorized. */
export function isCatalogBindingMismatch(error: unknown): boolean {
  const code = trustErrorCode(error);
  return code === "catalog-sequence" || code === "catalog-manifest";
}

export async function authorizeDownloadedV3(
  session: TrustSession, manifest: PackManifest, source: PackSource, now?: string,
): Promise<void> {
  const area = session.catalog.areas.find((entry) => entry.packId === manifest.packId);
  if (!area) throw new Error("Pack is not listed in the signed catalog");
  const manifestBytes = await source.getBytes("manifest.json");
  if (
    manifestBytes.byteLength !== area.manifest.bytes
    || await sha256Hex(manifestBytes) !== area.manifest.sha256.toLowerCase()
  ) {
    throw new TrustError("catalog-manifest", "Catalog manifest hash does not match");
  }
  const reader = createPackReader(source);
  const zones = await reader.loadZones();
  const floodZones = reader.loadFloodZones ? await reader.loadFloodZones() : undefined;
  const points = await reader.loadSafePoints();
  const areaNames = await reader.loadAreaNames();
  await authorizePack(manifest, {
    directory: session.directory,
    revocations: session.revocations,
    root: session.root,
    catalogArea: area,
    zones: authorizationZones(zones, floodZones),
    points,
    fips: packFipsCodes(areaNames),
    options: now ? { now } : undefined,
  });
}

/**
 * Authorize against the cached session, then refresh once if the cached catalog
 * is stale relative to the pack. A second mismatch fails closed.
 */
export async function authorizeDownloadedV3Refreshing(
  cache: TrustSessionCache,
  store: KeyValueStore,
  manifest: PackManifest,
  source: PackSource,
  now?: string,
): Promise<void> {
  const run = async (session: TrustSession) => {
    persistHybridKeys(store, session);
    await authorizeDownloadedV3(session, manifest, source, now);
  };
  try {
    await run(await cache());
  } catch (error) {
    if (!isCatalogBindingMismatch(error)) throw error;
    await run(await cache.refresh());
  }
}
