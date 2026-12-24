import {
  createEd25519Verifier,
  createPackReader,
  loadTrustedPackKeys,
  type PackManifest,
  type PackSignatureVerifier,
  type PackSource,
} from "@evacup/core";
import type { AreaDownloads } from "../offline/areaDownloads";
import { asset } from "../ui/html";
import { testToolsEnabled } from "../testing/testBuild";
import { createCoreAdapter } from "./coreAdapter";
import {
  bundledDirFromEnv,
  findPackFile,
  packSizeBytesFromManifest,
  packSizePaths,
  parseBundledPackIndex,
  parsePackCatalog,
  type PackCatalog,
} from "./packAssets";
import { httpPackSource } from "./packSource";
import type { KeyValueStore } from "./storage";
import type { EvacCoreAdapter, GeoJsonFeatureCollection } from "./types";

/** Well-known pointer to the bundled pack directory. The directory name is data, not UI code. */
export const PACKS_INDEX_PATH = "packs/index.json";

/** Shared synthetic hillshade image used only when the pack itself has no hillshade file. */
const FALLBACK_HILLSHADE = "packs/hillshade-synthetic.png";

export interface AlertFixtureTexts {
  warningXml: string;
  advisoryXml: string;
  exerciseXml: string;
  flashFloodXml: string;
}

const PACK_FETCH_INIT: RequestInit = {
  credentials: "same-origin",
  referrerPolicy: "no-referrer",
};

export class AreaNotDownloadedError extends Error {
  readonly areaId: string;
  constructor(areaId: string) {
    super(`Area pack is not downloaded: ${areaId}`);
    this.name = "AreaNotDownloadedError";
    this.areaId = areaId;
  }
}

function normalizePackDir(dir: string): string {
  return dir.endsWith("/") ? dir : `${dir}/`;
}

async function text(url: string, fetchImpl: typeof fetch = fetch): Promise<string> {
  const res = await fetchImpl(url, PACK_FETCH_INIT);
  if (!res.ok) throw new Error("Failed to load " + url + ": " + res.status);
  return res.text();
}

async function maybeBytes(url: string, fetchImpl: typeof fetch = fetch): Promise<number | undefined> {
  const res = await fetchImpl(url, PACK_FETCH_INIT);
  if (!res.ok) return undefined;
  return (await res.arrayBuffer()).byteLength;
}

async function json<T>(url: string, fetchImpl: typeof fetch = fetch): Promise<T> {
  return JSON.parse(await text(url, fetchImpl)) as T;
}

/**
 * Fetch the area catalog from the fixed static path `packs/index.json`.
 * Privacy: plain GET with no coordinates, no query parameters, no area IDs, no custom headers.
 */
export async function fetchPackCatalog(
  fetchImpl: typeof fetch = fetch,
  baseUrl?: string,
): Promise<PackCatalog> {
  const path = asset(PACKS_INDEX_PATH);
  const url = baseUrl ? new URL(path, baseUrl).href : path;
  const res = await fetchImpl(url, {
    method: "GET",
    credentials: "same-origin",
    referrerPolicy: "no-referrer",
  });
  if (!res.ok) throw new Error("Failed to load catalog: " + res.status);
  return parsePackCatalog(await res.json());
}

function assetUrl(rel: string, baseUrl?: string): string {
  const p = asset(rel);
  return baseUrl ? new URL(p, baseUrl).href : p;
}

export async function loadAlertFixtures(
  fetchImpl: typeof fetch = fetch,
  baseUrl?: string,
): Promise<AlertFixtureTexts | undefined> {
  if (!testToolsEnabled()) return undefined;
  const [warningXml, advisoryXml, exerciseXml, flashFloodXml] = await Promise.all([
    text(assetUrl("packs/alerts/warning.xml", baseUrl), fetchImpl),
    text(assetUrl("packs/alerts/advisory.xml", baseUrl), fetchImpl),
    text(assetUrl("packs/alerts/exercise.xml", baseUrl), fetchImpl),
    text(assetUrl("packs/alerts/flash-flood-warning.xml", baseUrl), fetchImpl),
  ]);
  return { warningXml, advisoryXml, exerciseXml, flashFloodXml };
}

async function measurePackSize(
  packDir: string,
  manifest: PackManifest,
  fetchImpl: typeof fetch = fetch,
  baseUrl?: string,
): Promise<number> {
  const extras: Record<string, number> = {};
  for (const rel of packSizePaths(manifest)) {
    const listed = manifest.files?.find((f) => f.path === rel);
    if (rel === "manifest.json" || listed?.bytes == null) {
      const n = await maybeBytes(assetUrl(packDir + rel, baseUrl), fetchImpl);
      if (n != null) extras[rel] = n;
    }
  }
  const attributionListed = manifest.files?.some((f) => f.path === "attribution.json");
  if (!attributionListed) {
    const n = await maybeBytes(assetUrl(packDir + "attribution.json", baseUrl), fetchImpl);
    if (n) extras["attribution.json"] = n;
  }
  return packSizeBytesFromManifest(manifest, extras);
}

async function readContoursFromSource(source: PackSource, contoursFile: string | undefined): Promise<GeoJsonFeatureCollection> {
  if (!contoursFile) return { type: "FeatureCollection", features: [] };
  try {
    const bytes = await source.getBytes(contoursFile);
    return JSON.parse(new TextDecoder().decode(bytes)) as GeoJsonFeatureCollection;
  } catch {
    return { type: "FeatureCollection", features: [] };
  }
}

export interface AreaPackAdapterOpts {
  areaId: string;
  dir: string;
  downloads?: Pick<AreaDownloads, "packSource">;
  verifySignature?: PackSignatureVerifier;
  /** Required to open a downloaded schemaVersion 3 pack. */
  verifyHybrid?: (payload: Uint8Array, manifest: PackManifest) => Promise<boolean>;
  now?: string;
  alerts?: AlertFixtureTexts;
  baseUrl?: string;
  store?: KeyValueStore;
  packSizeBytes?: number;
  fetch?: typeof fetch;
}

/**
 * Load a single area pack using A3 `downloads.packSource(areaId)` when cached offline,
 * verifying the Ed25519 manifest signature and per-file SHA-256 hashes via `createPackReader`
 * on every load. Works with the network completely off once cached, and never falls back to HTTP.
 */
export async function createAreaPackAdapter(opts: AreaPackAdapterOpts): Promise<EvacCoreAdapter> {
  const pack = opts.downloads?.packSource(opts.areaId);
  if (!pack) {
    throw new AreaNotDownloadedError(opts.areaId);
  }
  const verifySignature = opts.verifySignature ?? createEd25519Verifier(await loadTrustedPackKeys());
  const normalizedDir = normalizePackDir(opts.dir);

  // Verify manifest signature and per-file hashes on every load before exposing the adapter.
  const reader = createPackReader(pack, {
    verifySignature,
    verifyHybrid: opts.verifyHybrid,
    allowUnsigned: false,
    ...(opts.now ? { now: opts.now } : {}),
  });
  const manifest = await reader.readManifest();
  if (manifest.schemaVersion === 3 && !opts.verifyHybrid) {
    throw new Error("SchemaVersion 3 packs require a hybrid verifier");
  }
  const sigOk = await reader.verifySignature(manifest);
  if (!sigOk) {
    throw new Error("Pack manifest signature is invalid");
  }
  const filesCheck = await reader.verifyFiles(manifest);
  if (!filesCheck.ok) {
    const first = filesCheck.errors[0];
    throw new Error(`Pack file ${first?.path ?? "unknown"} failed verification (${first?.reason ?? "invalid"})`);
  }

  const basemapFile = findPackFile(manifest.files, "basemap") ?? "basemap.pmtiles";
  const contoursFile = findPackFile(manifest.files, "contours");
  const hillshadeFile = findPackFile(manifest.files, "hillshade");
  const topoFile = findPackFile(manifest.files, "topo");
  const contours = await readContoursFromSource(pack, contoursFile);
  const hillshadeIsPmtiles = Boolean(hillshadeFile && /\.pmtiles$/i.test(hillshadeFile));

  return createCoreAdapter({
    pack,
    alerts: opts.alerts,
    contours,
    pmtilesUrl: asset(normalizedDir + basemapFile),
    hillshadeUrl: hillshadeFile && !hillshadeIsPmtiles ? asset(normalizedDir + hillshadeFile) : asset(FALLBACK_HILLSHADE),
    hillshadePmtilesUrl: hillshadeIsPmtiles && hillshadeFile ? asset(normalizedDir + hillshadeFile) : undefined,
    topoPmtilesUrl: topoFile ? asset(normalizedDir + topoFile) : undefined,
    packSizeBytes: opts.packSizeBytes ?? packSizeBytesFromManifest(manifest),
    store: opts.store,
    verifySignature,
    verifyHybrid: opts.verifyHybrid,
    allowUnsigned: false,
    ...(opts.now ? { now: opts.now } : {}),
  });
}

export async function createBrowserCoreAdapter(opts?: {
  downloads?: Pick<AreaDownloads, "packSource">;
  areaId?: string;
  env?: Record<string, string | undefined>;
  catalog?: PackCatalog;
  alerts?: AlertFixtureTexts;
  verifySignature?: PackSignatureVerifier;
  verifyHybrid?: (payload: Uint8Array, manifest: PackManifest) => Promise<boolean>;
  now?: string;
  fetch?: typeof fetch;
  baseUrl?: string;
  store?: KeyValueStore;
}): Promise<EvacCoreAdapter> {
  const fetchImpl = opts?.fetch ?? fetch;
  const baseUrl = opts?.baseUrl;
  const envDir = bundledDirFromEnv(opts?.env ?? (import.meta.env as Record<string, string | undefined>));
  const catalog =
    opts?.catalog ??
    parsePackCatalog(envDir ? { bundledDir: envDir } : await json<unknown>(assetUrl(PACKS_INDEX_PATH, baseUrl), fetchImpl));

  const bundledDir = envDir ?? catalog.bundledDir;
  let packDir: string;
  let selectedAreaId = opts?.areaId;
  let allowBundledHttp = false;
  if (catalog.version === 3 && catalog.areas.length > 0) {
    if (selectedAreaId) {
      const matched = catalog.areas.find((a) => a.areaId === selectedAreaId);
      if (!matched) {
        throw new Error(`Unknown areaId: ${selectedAreaId}`);
      }
      packDir = matched.dir;
      allowBundledHttp = Boolean(bundledDir && normalizePackDir(matched.dir) === normalizePackDir(bundledDir));
    } else if (bundledDir) {
      packDir = bundledDir;
      const matchedBundled = catalog.areas.find((a) => normalizePackDir(a.dir) === normalizePackDir(bundledDir));
      selectedAreaId = matchedBundled?.areaId;
      allowBundledHttp = true;
    } else {
      throw new AreaNotDownloadedError("");
    }
  } else {
    packDir = bundledDir ?? parseBundledPackIndex({ bundledDir: envDir }).bundledDir;
    allowBundledHttp = true;
  }

  const cachedSource = selectedAreaId ? opts?.downloads?.packSource(selectedAreaId) : undefined;
  if (!cachedSource && !allowBundledHttp) {
    throw new AreaNotDownloadedError(selectedAreaId ?? "");
  }
  const resolvedBase = baseUrl ?? (typeof document !== "undefined" ? document.baseURI : "http://localhost/");
  const packBase = new URL(asset(packDir), resolvedBase).href;
  const packSource = cachedSource ?? httpPackSource(packBase, fetchImpl);

  const [alerts, verifySignature] = await Promise.all([
    opts?.alerts ? Promise.resolve(opts.alerts) : loadAlertFixtures(fetchImpl, baseUrl),
    opts?.verifySignature
      ? Promise.resolve(opts.verifySignature)
      : loadTrustedPackKeys().then((keys) => createEd25519Verifier(keys)),
  ]);

  if (cachedSource && selectedAreaId) {
    return createAreaPackAdapter({
      areaId: selectedAreaId,
      dir: packDir,
      downloads: opts?.downloads,
      verifySignature,
      verifyHybrid: opts?.verifyHybrid,
      now: opts?.now,
      alerts,
      baseUrl: resolvedBase,
      store: opts?.store,
      fetch: fetchImpl,
    });
  }

  const manifest = await json<PackManifest>(assetUrl(packDir + "manifest.json", baseUrl), fetchImpl);
  const basemapFile = findPackFile(manifest.files, "basemap") ?? "basemap.pmtiles";
  const contoursFile = findPackFile(manifest.files, "contours");
  const hillshadeFile = findPackFile(manifest.files, "hillshade");
  const topoFile = findPackFile(manifest.files, "topo");
  const [contours, packSizeBytes] = await Promise.all([
    contoursFile
      ? json<GeoJsonFeatureCollection>(assetUrl(packDir + contoursFile, baseUrl), fetchImpl)
      : Promise.resolve({ type: "FeatureCollection" as const, features: [] }),
    measurePackSize(packDir, manifest, fetchImpl, baseUrl),
  ]);
  const hillshadeIsPmtiles = Boolean(hillshadeFile && /\.pmtiles$/i.test(hillshadeFile));
  return createCoreAdapter({
    pack: packSource,
    alerts,
    contours,
    pmtilesUrl: asset(packDir + basemapFile),
    hillshadeUrl: hillshadeFile && !hillshadeIsPmtiles ? asset(packDir + hillshadeFile) : asset(FALLBACK_HILLSHADE),
    hillshadePmtilesUrl: hillshadeIsPmtiles && hillshadeFile ? asset(packDir + hillshadeFile) : undefined,
    topoPmtilesUrl: topoFile ? asset(packDir + topoFile) : undefined,
    packSizeBytes,
    store: opts?.store,
    verifySignature,
    verifyHybrid: opts?.verifyHybrid,
    allowUnsigned: false,
    ...(opts?.now ? { now: opts.now } : {}),
  });
}
