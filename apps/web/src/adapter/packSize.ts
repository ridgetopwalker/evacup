/** Format a pack byte length for the maps row and pack status, e.g. "42 KB". */
export function formatPackSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) {
    const kb = bytes / 1024;
    const n = kb >= 10 ? Math.round(kb) : Math.round(kb * 10) / 10;
    return `${n} KB`;
  }
  const mb = bytes / (1024 * 1024);
  const n = mb >= 10 ? Math.round(mb) : Math.round(mb * 10) / 10;
  return `${n} MB`;
}

/** Bundled sample files whose bytes make up the displayed pack size. */
export const BUNDLED_PACK_SIZE_PATHS = [
  "packs/seaside-sample/manifest.json",
  "packs/seaside-sample/attribution.json",
  "packs/seaside-sample/zones.json",
  "packs/seaside-sample/safe-points.json",
  "packs/seaside-sample/graph.json",
  "packs/seaside-sample/basemap.pmtiles",
  "packs/seaside-sample/contours-synthetic.geojson",
  "packs/hillshade-synthetic.png",
] as const;

/** Preview signed Seaside pack (core 5b94f74). Not committed; copied into public/ for local and Pages deploys. */
export const SIGNED_PACK_DIR = "packs/seaside-or/";

export const SIGNED_PACK_SIZE_PATHS = [
  "packs/seaside-or/manifest.json",
  "packs/seaside-or/attribution.json",
  "packs/seaside-or/zones.json",
  "packs/seaside-or/safe-points.json",
  "packs/seaside-or/graph.json",
  "packs/seaside-or/routes.json",
  "packs/seaside-or/wave-arrival.json",
  "packs/seaside-or/safety-inventory.json",
  "packs/seaside-or/seaside-base.pmtiles",
  "packs/seaside-or/topo.pmtiles",
  "packs/seaside-or/hillshade.pmtiles",
] as const;
