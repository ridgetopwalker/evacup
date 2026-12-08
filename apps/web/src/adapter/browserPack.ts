import { createEd25519Verifier, loadTrustedPackKeys, type PackManifest } from "@evacup/core";
import { asset } from "../ui/html";
import { createCoreAdapter } from "./coreAdapter";
import { findPackFile, parseBundledPackIndex, packSizeBytesFromManifest, packSizePaths } from "./packAssets";
import { httpPackSource } from "./packSource";
import type { EvacCoreAdapter, GeoJsonFeatureCollection } from "./types";

/** Well-known pointer to the bundled pack directory. The directory name is data, not UI code. */
export const PACKS_INDEX_PATH = "packs/index.json";

/** Shared synthetic hillshade image used only when the pack itself has no hillshade file. */
const FALLBACK_HILLSHADE = "packs/hillshade-synthetic.png";

async function text(url: string): Promise<string> {
  const res = await fetch(url);
  if (!res.ok) throw new Error("Failed to load " + url + ": " + res.status);
  return res.text();
}

async function maybeBytes(url: string): Promise<number | undefined> {
  const res = await fetch(url);
  if (!res.ok) return undefined;
  return (await res.arrayBuffer()).byteLength;
}

async function json<T>(url: string): Promise<T> {
  return JSON.parse(await text(url)) as T;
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

export async function createBrowserCoreAdapter(): Promise<EvacCoreAdapter> {
  const index = parseBundledPackIndex(await json(asset(PACKS_INDEX_PATH)));
  const packDir = index.bundledDir;
  const packBase = new URL(asset(packDir), document.baseURI).href;
  const manifest = await json<PackManifest>(asset(packDir + "manifest.json"));
  const basemapFile = findPackFile(manifest.files, "basemap") ?? "basemap.pmtiles";
  const contoursFile = findPackFile(manifest.files, "contours");
  const hillshadeFile = findPackFile(manifest.files, "hillshade");
  const topoFile = findPackFile(manifest.files, "topo");
  const [warningXml, advisoryXml, exerciseXml, flashFloodXml, contours, packSizeBytes, keys] = await Promise.all([
    text(asset("packs/alerts/warning.xml")),
    text(asset("packs/alerts/advisory.xml")),
    text(asset("packs/alerts/exercise.xml")),
    text(asset("packs/alerts/flash-flood-warning.xml")),
    contoursFile
      ? json<GeoJsonFeatureCollection>(asset(packDir + contoursFile))
      : Promise.resolve({ type: "FeatureCollection" as const, features: [] }),
    measurePackSize(packDir, manifest),
    loadTrustedPackKeys(),
  ]);
  const hillshadeIsPmtiles = Boolean(hillshadeFile && /\.pmtiles$/i.test(hillshadeFile));
  return createCoreAdapter({
    pack: httpPackSource(packBase),
    alerts: { warningXml, advisoryXml, exerciseXml, flashFloodXml },
    contours,
    pmtilesUrl: asset(packDir + basemapFile),
    hillshadeUrl: hillshadeFile && !hillshadeIsPmtiles ? asset(packDir + hillshadeFile) : asset(FALLBACK_HILLSHADE),
    hillshadePmtilesUrl: hillshadeIsPmtiles && hillshadeFile ? asset(packDir + hillshadeFile) : undefined,
    topoPmtilesUrl: topoFile ? asset(packDir + topoFile) : undefined,
    packSizeBytes,
    verifySignature: createEd25519Verifier(keys),
    allowUnsigned: false,
  });
}
