import {
  AREA_NAMES_PATH,
  createEd25519Verifier,
  packSignaturePayload,
  type AreaNames,
  type PackFile,
  type PackManifest,
  type PackSignatureVerifier,
} from "@evacup/core";

const encoder = new TextEncoder();

export function encodeJson(value: unknown): Uint8Array<ArrayBuffer> {
  const bytes = encoder.encode(JSON.stringify(value));
  return new Uint8Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new Uint8Array(bytes));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

export interface TestKeyPair {
  keyId: string;
  keyPair: CryptoKeyPair;
  verifySignature: PackSignatureVerifier;
}

export async function generateTestSigningKey(keyId = "test-ed25519-1"): Promise<TestKeyPair> {
  const keyPair = await crypto.subtle.generateKey("Ed25519", false, ["sign", "verify"]);
  const verifySignature = createEd25519Verifier(new Map([[keyId, keyPair.publicKey]]));
  return { keyId, keyPair, verifySignature };
}

export interface StoredCacheEntry {
  bytes: Uint8Array;
  status: number;
  headers: Record<string, string>;
}

export class FakeCache implements Cache {
  private readonly entries = new Map<string, StoredCacheEntry>();

  constructor(
    readonly name: string,
    private readonly onPut?: (cacheName: string, url: string, response: Response) => void | Promise<void>,
  ) {}

  private normalizeUrl(request: RequestInfo | URL): string {
    if (typeof request === "string") return request;
    if (request instanceof URL) return request.href;
    return request.url;
  }

  async put(request: RequestInfo | URL, response: Response): Promise<void> {
    const url = this.normalizeUrl(request);
    if (response.status === 206) {
      throw new TypeError("Partial response (status code 206) is unsupported");
    }
    if (this.onPut) {
      await this.onPut(this.name, url, response);
    }
    const buf = new Uint8Array(await response.arrayBuffer());
    const headers: Record<string, string> = {};
    response.headers.forEach((value, key) => {
      headers[key] = value;
    });
    this.entries.set(url, { bytes: buf, status: response.status, headers });
  }

  async match(request: RequestInfo | URL): Promise<Response | undefined> {
    const url = this.normalizeUrl(request);
    const entry = this.entries.get(url);
    if (!entry) return undefined;
    return new Response(new Uint8Array(entry.bytes), {
      status: entry.status,
      headers: entry.headers,
    });
  }

  async matchAll(request?: RequestInfo | URL): Promise<readonly Response[]> {
    if (request !== undefined) {
      const hit = await this.match(request);
      return hit ? [hit] : [];
    }
    return [...this.entries.values()].map(
      (entry) =>
        new Response(new Uint8Array(entry.bytes), {
          status: entry.status,
          headers: entry.headers,
        }),
    );
  }

  async delete(request: RequestInfo | URL): Promise<boolean> {
    return this.entries.delete(this.normalizeUrl(request));
  }

  async keys(): Promise<readonly Request[]> {
    return [...this.entries.keys()].map((url) => new Request(url));
  }

  async add(): Promise<void> {
    throw new Error("not-implemented");
  }

  async addAll(): Promise<void> {
    throw new Error("not-implemented");
  }

  /** Test-only helper to inspect stored URL keys. */
  storedUrls(): string[] {
    return [...this.entries.keys()].sort();
  }

  /** Test-only helper to mutate cached bytes directly to simulate tampering. */
  tamper(url: string, mutate: (bytes: Uint8Array) => Uint8Array): void {
    const existing = this.entries.get(url);
    if (!existing) throw new Error(`No cached entry for ${url}`);
    this.entries.set(url, { ...existing, bytes: mutate(existing.bytes.slice()) });
  }
}

export interface FakeCacheStorageHooks {
  onPut?: (cacheName: string, url: string, response: Response) => void | Promise<void>;
  onOpen?: (cacheName: string) => void | Promise<void>;
  onDelete?: (cacheName: string) => boolean | void | Promise<boolean | void>;
}

export class FakeCacheStorage implements CacheStorage {
  private readonly store = new Map<string, FakeCache>();
  readonly deletedNames: string[] = [];
  private readonly hooks: FakeCacheStorageHooks;

  constructor(
    onPutOrHooks?:
      | ((cacheName: string, url: string, response: Response) => void | Promise<void>)
      | FakeCacheStorageHooks,
  ) {
    this.hooks =
      typeof onPutOrHooks === "function" ? { onPut: onPutOrHooks } : (onPutOrHooks ?? {});
  }

  async open(cacheName: string): Promise<FakeCache> {
    if (this.hooks.onOpen) {
      await this.hooks.onOpen(cacheName);
    }
    let cache = this.store.get(cacheName);
    if (!cache) {
      cache = new FakeCache(cacheName, this.hooks.onPut);
      this.store.set(cacheName, cache);
    }
    return cache;
  }

  async has(cacheName: string): Promise<boolean> {
    return this.store.has(cacheName);
  }

  async delete(cacheName: string): Promise<boolean> {
    this.deletedNames.push(cacheName);
    if (this.hooks.onDelete) {
      const override = await this.hooks.onDelete(cacheName);
      if (typeof override === "boolean") {
        if (override) this.store.delete(cacheName);
        return override;
      }
    }
    return this.store.delete(cacheName);
  }

  async keys(): Promise<string[]> {
    return [...this.store.keys()];
  }

  async match(request: RequestInfo | URL): Promise<Response | undefined> {
    for (const cache of this.store.values()) {
      const hit = await cache.match(request);
      if (hit) return hit;
    }
    return undefined;
  }

  /** Test-only accessor for inspecting a specific fake cache without creating it. */
  peek(cacheName: string): FakeCache | undefined {
    return this.store.get(cacheName);
  }
}

export interface BuildTestPackOptions {
  packId: string;
  region: string;
  builtAt: string;
  townName: string;
  state: "OR" | "WA";
  countyName: string;
  signingKey?: TestKeyPair;
  unsigned?: boolean;
  /** Extra padding bytes added to basemap.pmtiles so packs have distinct sizes. */
  basemapSize?: number;
  /** When set, includes attribution.json in the pack files map (unlisted in manifest unless listAttribution=true). */
  attributionJson?: Record<string, unknown>;
  listAttribution?: boolean;
}

export interface BuiltTestPack {
  manifest: PackManifest;
  files: Record<string, Uint8Array>;
  manifestBytes: number;
}

export async function buildSignedTestPack(opts: BuildTestPackOptions): Promise<BuiltTestPack> {
  const zonesBytes = encodeJson({
    zones: [
      {
        id: "z-local",
        hazard: "tsunami",
        sourceId: "src-1",
        tsunamiSource: "local",
        geometry: {
          type: "Polygon",
          coordinates: [
            [
              [-124.0, 45.8],
              [-123.95, 45.8],
              [-123.95, 45.85],
              [-124.0, 45.85],
              [-124.0, 45.8],
            ],
          ],
        },
      },
    ],
  });

  const safePointsBytes = encodeJson({
    safePoints: [
      {
        id: "sp-1",
        sourceId: "src-1",
        kind: "assembly-area",
        name: `${opts.townName} High Ground`,
        coordinates: [-123.94, 45.82],
      },
    ],
  });

  const graphBytes = encodeJson({
    nodes: [
      { id: "n1", coordinates: [-123.98, 45.82], elevationM: 5 },
      { id: "n2", coordinates: [-123.94, 45.82], elevationM: 35 },
    ],
    edges: [
      {
        id: "e1",
        from: "n1",
        to: "n2",
        lengthM: 250,
        modes: ["walk"],
        flags: [],
        name: "Main St",
      },
    ],
  });

  const areaNames: AreaNames = {
    schemaVersion: 1,
    source: {
      id: "census",
      gazetteer: "2026-gaz",
      counties: "2026-counties",
      attribution: "Test Census",
    },
    radiusMi: 15,
    places: [
      {
        geoid: "4165950",
        name: opts.townName,
        state: opts.state,
        kind: "city",
        lat: 45.82,
        lon: -123.97,
      },
    ],
    counties: [
      {
        geoid: "41007",
        name: opts.countyName,
        state: opts.state,
        geometry: {
          type: "Polygon",
          coordinates: [
            [
              [-124.1, 45.7],
              [-123.8, 45.7],
              [-123.8, 45.95],
              [-124.1, 45.95],
              [-124.1, 45.7],
            ],
          ],
        },
      },
    ],
  };
  const areaNamesBytes = encodeJson(areaNames);

  const basemapLen = opts.basemapSize ?? 32;
  const basemapBytes = new Uint8Array(basemapLen);
  for (let i = 0; i < basemapLen; i++) {
    basemapBytes[i] = (i * 17 + 3) & 0xff;
  }

  const fileEntries: { path: string; bytes: Uint8Array; fileClass: "S" | "H" }[] = [
    { path: "zones.json", bytes: zonesBytes, fileClass: "S" },
    { path: "safe-points.json", bytes: safePointsBytes, fileClass: "S" },
    { path: "graph.json", bytes: graphBytes, fileClass: "S" },
    { path: AREA_NAMES_PATH, bytes: areaNamesBytes, fileClass: "H" },
    { path: "basemap.pmtiles", bytes: basemapBytes, fileClass: "H" },
  ];

  const filesMap: Record<string, Uint8Array> = {};
  for (const item of fileEntries) {
    filesMap[item.path] = item.bytes;
  }

  let attrBytes: Uint8Array | undefined;
  if (opts.attributionJson) {
    attrBytes = encodeJson(opts.attributionJson);
    filesMap["attribution.json"] = attrBytes;
    if (opts.listAttribution) {
      fileEntries.push({ path: "attribution.json", bytes: attrBytes, fileClass: "H" });
    }
  }

  const manifestFiles: PackFile[] = [];
  for (const item of fileEntries) {
    manifestFiles.push({
      path: item.path,
      sha256: await sha256Hex(item.bytes),
      bytes: item.bytes.byteLength,
      class: item.fileClass,
    });
  }

  const unsignedManifest: PackManifest = {
    schemaVersion: 2,
    packId: opts.packId,
    region: opts.region,
    builtAt: opts.builtAt,
    sources: [
      {
        id: "src-1",
        dataset: "Test Dataset",
        version: "1",
        license: "Apache-2.0",
        attribution: "Test Agency",
      },
    ],
    files: manifestFiles,
    areaNames: AREA_NAMES_PATH,
    signature: {
      algorithm: "Ed25519",
      keyId: opts.signingKey?.keyId ?? "unsigned-test",
      value: "",
    },
  };

  let manifest: PackManifest = unsignedManifest;
  if (!opts.unsigned && opts.signingKey) {
    const payload = Uint8Array.from(packSignaturePayload(unsignedManifest));
    const sig = new Uint8Array(
      await crypto.subtle.sign("Ed25519", opts.signingKey.keyPair.privateKey, payload),
    );
    manifest = {
      ...unsignedManifest,
      signature: {
        ...unsignedManifest.signature,
        value: btoa(String.fromCharCode(...sig)),
      },
    };
  }

  const manifestBytes = encodeJson(manifest);
  filesMap["manifest.json"] = manifestBytes;

  return {
    manifest,
    files: filesMap,
    manifestBytes: manifestBytes.byteLength,
  };
}

export interface RecordedFetchCall {
  url: string;
  init?: RequestInit;
}

export function createFakeFetch(
  routes: Map<string, Uint8Array>,
  opts?: {
    onRequest?: (url: string, init?: RequestInit) => Response | undefined | Promise<Response | undefined>;
  },
): { fetch: typeof fetch; calls: RecordedFetchCall[] } {
  const calls: RecordedFetchCall[] = [];
  const fakeFetch: typeof fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    calls.push({ url, init });
    if (init?.signal?.aborted) {
      throw new DOMException("The operation was aborted.", "AbortError");
    }
    if (opts?.onRequest) {
      const override = await opts.onRequest(url, init);
      if (override) return override;
    }
    const bytes = routes.get(url);
    if (!bytes) {
      return new Response(null, { status: 404 });
    }
    const contentType = url.endsWith(".json") ? "application/json" : "application/octet-stream";
    return new Response(new Uint8Array(bytes), {
      status: 200,
      headers: { "content-type": contentType },
    });
  };
  return { fetch: fakeFetch, calls };
}

export function mountPackRoutes(
  routes: Map<string, Uint8Array>,
  baseUrl: string,
  dir: string,
  pack: BuiltTestPack,
): void {
  for (const [path, bytes] of Object.entries(pack.files)) {
    routes.set(new URL(dir + path, baseUrl).href, bytes);
  }
}

/**
 * Minimal in-memory LockManager implementing exclusive Web Locks and
 * `{ ifAvailable: true }` for cross-tab concurrency tests.
 */
export class FakeLockManager {
  private readonly held = new Set<string>();
  private readonly queues = new Map<string, (() => void)[]>();
  readonly requestedNames: string[] = [];

  async request<T>(
    name: string,
    optionsOrCallback: LockOptions | ((lock: Lock | null) => Promise<T> | T),
    maybeCallback?: (lock: Lock | null) => Promise<T> | T,
  ): Promise<T> {
    this.requestedNames.push(name);
    const opts = typeof optionsOrCallback === "function" ? {} : optionsOrCallback;
    const callback =
      typeof optionsOrCallback === "function" ? optionsOrCallback : maybeCallback!;

    if (opts.ifAvailable && this.held.has(name)) {
      return await callback(null);
    }

    if (this.held.has(name)) {
      await new Promise<void>((resolve) => {
        const q = this.queues.get(name) ?? [];
        q.push(resolve);
        this.queues.set(name, q);
      });
    }

    this.held.add(name);
    const lock: Lock = { name, mode: opts.mode ?? "exclusive" };
    try {
      return await callback(lock);
    } finally {
      const q = this.queues.get(name);
      if (q && q.length > 0) {
        const next = q.shift()!;
        if (q.length === 0) this.queues.delete(name);
        next();
      } else {
        this.held.delete(name);
      }
    }
  }

  /** Test helper to simulate holding a lock from another live tab until released. */
  holdExternal(name: string): () => void {
    this.held.add(name);
    return () => {
      const q = this.queues.get(name);
      if (q && q.length > 0) {
        const next = q.shift()!;
        if (q.length === 0) this.queues.delete(name);
        next();
      } else {
        this.held.delete(name);
      }
    };
  }
}
