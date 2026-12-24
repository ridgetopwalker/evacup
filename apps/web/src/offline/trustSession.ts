/**
 * Same-origin Trust Directory session for schemaVersion 3 packs.
 * Legacy v1/v2 packs, including Long Beach, do not use this path.
 * Hosting the files does not grant trust: every document is verified locally
 * against an independently configured root/1.json fingerprint.
 */
import { createHybridPackVerifier, createPackReader, packFipsCodes } from "@evacup/core";
import type { PackManifest, PackSource, TrustedHybridKey } from "@evacup/core";
import {
  authorizationZones, authorizePack, isExpired, sha256Hex, verifyCatalog, verifyDirectory,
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
  if (raw == null || raw === "") return undefined;
  if (!/^[1-9]\d*$/.test(raw)) {
    throw new Error("Trust rollback history is unreadable");
  }
  return Number(raw);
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
  if (!response.ok) throw new TrustFetchError(response.status);
  return new Uint8Array(await response.arrayBuffer());
}

function decodeJson(bytes: Uint8Array): unknown {
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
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

  const directory = await verifyDirectory(
    decodeJson(await fetchTrustBytes(
      options.fetch,
      new URL("trust/trust-directory.json", parsedBase).href,
      origin,
    )),
    root,
    { now },
  );
  const revocations = await verifyRevocations(
    decodeJson(await fetchTrustBytes(
      options.fetch,
      new URL("trust/revoked-keys.json", parsedBase).href,
      origin,
    )),
    root,
    { now },
  );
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

  options.store.set(ROOT_FLOOR_KEY, String(root.version));
  options.store.set(CATALOG_FLOOR_KEY, String(catalog.version));
  return { root, directory, revocations, catalog };
}

/**
 * Caches a verified session, retries after a rejection, and reloads once the
 * cached root, directory, or catalog has expired.
 */
export function createTrustSessionCache(options: LoadTrustSessionOptions): () => Promise<TrustSession> {
  let cached: TrustSession | undefined;
  let inflight: Promise<TrustSession> | undefined;

  return async () => {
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
  };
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

export function readPersistedHybridKeys(store: KeyValueStore): TrustedHybridKey[] | undefined {
  const raw = store.get(HYBRID_KEYS_KEY);
  if (!raw) return undefined;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.length === 0) return undefined;
    return parsed as TrustedHybridKey[];
  } catch {
    return undefined;
  }
}

export async function verifyHybridWithTrustFallback(
  store: KeyValueStore,
  loadSession: () => Promise<TrustSession>,
  payload: Uint8Array,
  manifest: PackManifest,
): Promise<boolean> {
  try {
    const session = await loadSession();
    persistHybridKeys(store, session);
    return hybridVerifierFor(session)(payload, manifest);
  } catch (error) {
    const keys = readPersistedHybridKeys(store);
    if (!keys) throw error;
    return createHybridPackVerifier(keys)(payload, manifest);
  }
}

export async function authorizeDownloadedV3(
  session: TrustSession, manifest: PackManifest, source: PackSource, now?: string,
): Promise<void> {
  const area = session.catalog.areas.find((entry) => entry.packId === manifest.packId);
  if (!area) throw new Error("Pack is not listed in the signed catalog");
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
