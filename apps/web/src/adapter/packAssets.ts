import { parseAreasIndex, type AreaIndexEntry, type PackFile, type PackManifest } from "@evacup/core";

export type PackAssetKind = "basemap" | "hillshade" | "contours" | "topo";

/**
 * Pick a pack file by role from manifest.files paths.
 * Core PackFile has no role field today, so this uses filename conventions
 * (*.pmtiles, *base*, *hillshade*, *topo*, *contour*). Prefer a future
 * core file role if one is added.
 */
export function findPackFile(files: readonly Pick<PackFile, "path">[] | undefined, kind: PackAssetKind): string | undefined {
  const paths = (files ?? []).map((f) => f.path).filter(Boolean);
  const match = (re: RegExp) => paths.find((p) => re.test(p));
  if (kind === "hillshade") return match(/hillshade/i);
  if (kind === "topo") return match(/topo/i) && match(/\.pmtiles$/i) ? paths.find((p) => /topo/i.test(p) && /\.pmtiles$/i.test(p)) : match(/topo/i);
  if (kind === "contours") return paths.find((p) => /contour/i.test(p) && /\.(geo)?json$/i.test(p));
  if (kind === "basemap") {
    const pmtiles = paths.filter((p) => /\.pmtiles$/i.test(p) && !/hillshade/i.test(p) && !/topo/i.test(p));
    return pmtiles.find((p) => /base/i.test(p)) ?? pmtiles[0];
  }
  return undefined;
}

export interface BundledPackIndex {
  /** Directory of the bundled pack, relative to the web root, e.g. "packs/<pack-id>/". */
  bundledDir: string;
}

export interface CatalogArea extends AreaIndexEntry {
  /** Relative pack directory, e.g. "packs/<areaId>/". */
  readonly dir: string;
}

export type PackCatalog =
  | {
      readonly version: 3;
      readonly areas: readonly CatalogArea[];
      readonly bundledDir?: string;
    }
  | {
      readonly version: 1;
      readonly bundledDir: string;
      readonly areas: readonly [];
    };

function normalizeCatalogDir(rawDir: unknown, areaId: string): string {
  if (typeof rawDir === "string") {
    const trimmed = rawDir.trim();
    if (trimmed.startsWith("packs/") && !trimmed.includes("..") && !trimmed.includes("?") && !trimmed.includes("#")) {
      return trimmed.endsWith("/") ? trimmed : `${trimmed}/`;
    }
  }
  return `packs/${areaId}/`;
}

export function parseBundledPackIndex(raw: unknown): BundledPackIndex {
  const rec = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : undefined;
  const dirRaw = rec && (typeof rec.bundledDir === "string" ? rec.bundledDir : typeof rec.dir === "string" ? rec.dir : "");
  const trimmed = (dirRaw ?? "").trim();
  if (!trimmed) {
    const v3 = parseAreasIndex(raw);
    if (v3 && v3.areas.length > 0) {
      const firstRaw = Array.isArray(rec?.areas) ? (rec.areas[0] as Record<string, unknown> | undefined) : undefined;
      return { bundledDir: normalizeCatalogDir(firstRaw?.dir, v3.areas[0]!.areaId) };
    }
    throw new Error("packs/index.json is missing bundledDir");
  }
  return { bundledDir: trimmed.endsWith("/") ? trimmed : `${trimmed}/` };
}

/**
 * Parse packs/index.json in either v3 AreasIndex format (`{ version: 3, areas: [...] }`)
 * or legacy single-pack format (`{ bundledDir: "packs/<id>/" }`).
 */
export function parsePackCatalog(raw: unknown): PackCatalog {
  const v3 = parseAreasIndex(raw);
  if (v3) {
    const rec = raw as { areas?: readonly Record<string, unknown>[]; bundledDir?: unknown };
    const areas: CatalogArea[] = v3.areas.map((entry, idx) => ({
      ...entry,
      dir: normalizeCatalogDir(rec.areas?.[idx]?.dir, entry.areaId),
    }));
    const bundledDir =
      typeof rec.bundledDir === "string" && rec.bundledDir.trim()
        ? (rec.bundledDir.trim().endsWith("/") ? rec.bundledDir.trim() : `${rec.bundledDir.trim()}/`)
        : undefined;
    return { version: 3, areas, ...(bundledDir ? { bundledDir } : {}) };
  }
  const legacy = parseBundledPackIndex(raw);
  return { version: 1, bundledDir: legacy.bundledDir, areas: [] };
}

/** Paths that make up the displayed pack size: manifest.files plus manifest.json itself. */
export function packSizePaths(manifest: Pick<PackManifest, "files">): string[] {
  const listed = (manifest.files ?? []).map((f) => f.path).filter(Boolean);
  const paths = ["manifest.json", ...listed];
  return [...new Set(paths)];
}

/**
 * Byte length of a pack from manifest.files[].bytes, plus any extra measured
 * files (typically manifest.json, or a file whose bytes field is missing).
 */
export function packSizeBytesFromManifest(
  manifest: Pick<PackManifest, "files">,
  extraBytes: Readonly<Record<string, number>> = {},
): number {
  const listed = new Map((manifest.files ?? []).map((f) => [f.path, f.bytes ?? 0]));
  let total = 0;
  for (const path of packSizePaths(manifest)) {
    if (path in extraBytes) total += extraBytes[path];
    else total += listed.get(path) ?? 0;
  }
  for (const [path, bytes] of Object.entries(extraBytes)) {
    if (!packSizePaths(manifest).includes(path) && bytes > 0) total += bytes;
  }
  return total;
}

/**
 * Production/preview pack directory from the build environment.
 * Tests and a default `vite build` leave public/packs/index.json alone
 * (the fixture pack). A preview build sets VITE_PACK_DIR so dist gets
 * the same packs/index.json as the deployed preview.
 */
export function bundledDirFromEnv(env: Record<string, string | undefined> = {}): string | undefined {
  const raw = (env.VITE_PACK_DIR ?? env.EVACUP_PACK_DIR ?? "").trim();
  if (!raw) return undefined;
  let dir = raw.replaceAll("\\", "/").replace(/^\.?\//, "");
  if (!dir.startsWith("packs/")) dir = `packs/${dir}`;
  if (!dir.endsWith("/")) dir += "/";
  if (dir.includes("..") || dir.startsWith("/") || dir.includes("//") || dir !== `packs/${dir.slice("packs/".length)}`) {
    throw new Error("VITE_PACK_DIR must be a packs/<id>/ path");
  }
  const id = dir.slice("packs/".length, -1);
  if (!id || id.includes("/")) throw new Error("VITE_PACK_DIR must be a packs/<id>/ path");
  return dir;
}

export function packIndexFileContents(bundledDir: string): string {
  const dir = parseBundledPackIndex({ bundledDir }).bundledDir;
  return `${JSON.stringify({ bundledDir: dir }, null, 2)}\n`;
}
