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
import { httpPackSource, resolveAreaPackSource } from "./packSource";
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

async function text(url: string, fetchImpl: typeof fetch = fetch): Promise<string> {
  const res = await fetchImpl(url);
  if (!res.ok) throw new Error("Failed to load " + url + ": " + res.status);
  return res.text();
}

async function maybeBytes(url: string, fetchImpl: typeof fetch = fetch): Promise<number | undefined> {
  const res = await fetchImpl(url);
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
    credentials: "omit",
    referrerPolicy: "no-referrer",
  });
  if (!res.ok) throw new Error("Failed to load catalog: " + res.status);
  return parsePackCatalog(await res.json());
}

async function measurePackSize(packDir: string, manifest: PackManifest): Promise<number> {
  const extras: Record<string, number> = {};
  for (const rel of packSizePaths(manifest)) {
    const listed = manifest.files?.find((f) => f.path === rel);
    if (rel === "manifest.json" || listed?.bytes == null) {
      const n = await maybeBytes(asset(packDir + rel));
      if (n != null) extras[rel] = n;
    }
  }
  const attributionListed = manifest.files?.some((f) => f.path === "attribution.json");
  if (!attributionListed) {
    const n = await maybeBytes(asset(packDir + "attribution.json"));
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
  alerts: AlertFixtureTexts;
  baseUrl?: string;
  store?: KeyValueStore;
  packSizeBytes?: number;
}

/**
 * Load a single area pack using A3 `downloads.packSource(areaId)` when cached offline,
 * verifying the Ed25519 manifest signature and per-file SHA-256 hashes via `createPackReader`
 * on every load. Works with the network completely off once cached.
 */
export async function createAreaPackAdapter(opts: AreaPackAdapterOpts): Promise<EvacCoreAdapter> {
  const verifySignature = opts.verifySignature ?? createEd25519Verifier(await loadTrustedPackKeys());
  const normalizedDir = opts.dir.endsWith("/") ? opts.dir : `${opts.dir}/`;
  const fallbackBase =
    opts.baseUrl !== undefined
      ? new URL(normalizedDir, opts.baseUrl).href
      : typeof document !== "undefined"
        ? new URL(asset(normalizedDir), document.baseURI).href
        : undefined;
  const pack = resolveAreaPackSource(opts.areaId, opts.downloads, fallbackBase);

  // Verify manifest signature and per-file hashes on every load before exposing the adapter.
  const reader = createPackReader(pack, {
    verifySignature,
    allowUnsigned: false,
  });
  const manifest = await reader.readManifest();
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
    allowUnsigned: false,
  });
}

export async function createBrowserCoreAdapter(opts?: {
  downloads?: Pick<AreaDownloads, "packSource">;
  areaId?: string;
  env?: Record<string, string | undefined>;
}): Promise<EvacCoreAdapter> {
  const envDir = bundledDirFromEnv(opts?.env ?? (import.meta.env as Record<string, string | undefined>));
  const rawIndex = envDir ? { bundledDir: envDir } : await json<unknown>(asset(PACKS_INDEX_PATH));
  const catalog = parsePackCatalog(rawIndex);

  let packDir: string;
  let selectedAreaId = opts?.areaId;
  if (catalog.version === 3 && catalog.areas.length > 0) {
    const matched = selectedAreaId ? catalog.areas.find((a) => a.areaId === selectedAreaId) : undefined;
    const chosen = matched ?? catalog.areas[0]!;
    selectedAreaId = chosen.areaId;
    packDir = chosen.dir;
  } else {
    packDir = parseBundledPackIndex(rawIndex).bundledDir;
  }

  const cachedSource = selectedAreaId ? opts?.downloads?.packSource(selectedAreaId) : undefined;
  const packBase = new URL(asset(packDir), document.baseURI).href;
  const packSource = cachedSource ?? httpPackSource(packBase);

  const [warningXml, advisoryXml, exerciseXml, flashFloodXml, keys] = await Promise.all([
    text(asset("packs/alerts/warning.xml")),
    text(asset("packs/alerts/advisory.xml")),
    text(asset("packs/alerts/exercise.xml")),
    text(asset("packs/alerts/flash-flood-warning.xml")),
    loadTrustedPackKeys(),
  ]);
  const verifySignature = createEd25519Verifier(keys);

  if (cachedSource && selectedAreaId) {
    return createAreaPackAdapter({
      areaId: selectedAreaId,
      dir: packDir,
      downloads: opts?.downloads,
      verifySignature,
      alerts: { warningXml, advisoryXml, exerciseXml, flashFloodXml },
    });
  }

  const manifest = await json<PackManifest>(asset(packDir + "manifest.json"));
  const basemapFile = findPackFile(manifest.files, "basemap") ?? "basemap.pmtiles";
  const contoursFile = findPackFile(manifest.files, "contours");
  const hillshadeFile = findPackFile(manifest.files, "hillshade");
  const topoFile = findPackFile(manifest.files, "topo");
  const [contours, packSizeBytes] = await Promise.all([
    contoursFile
      ? json<GeoJsonFeatureCollection>(asset(packDir + contoursFile))
      : Promise.resolve({ type: "FeatureCollection" as const, features: [] }),
    measurePackSize(packDir, manifest),
  ]);
  const hillshadeIsPmtiles = Boolean(hillshadeFile && /\.pmtiles$/i.test(hillshadeFile));
  return createCoreAdapter({
    pack: packSource,
    alerts: { warningXml, advisoryXml, exerciseXml, flashFloodXml },
    contours,
    pmtilesUrl: asset(packDir + basemapFile),
    hillshadeUrl: hillshadeFile && !hillshadeIsPmtiles ? asset(packDir + hillshadeFile) : asset(FALLBACK_HILLSHADE),
    hillshadePmtilesUrl: hillshadeIsPmtiles && hillshadeFile ? asset(packDir + hillshadeFile) : undefined,
    topoPmtilesUrl: topoFile ? asset(packDir + topoFile) : undefined,
    packSizeBytes,
    verifySignature,
    allowUnsigned: false,
  });
}
