import { asset } from "../ui/html";
import { createCoreAdapter } from "./coreAdapter";
import { httpPackSource } from "./packSource";
import type { GeoJsonFeatureCollection } from "./types";
import type { EvacCoreAdapter } from "./types";

/**
 * Bundled synthetic sample pack (copy of fixtures/packs/seaside-sample) plus bundled
 * synthetic CAP fixtures. STUB: T3 pack builder and T5 poller will replace these.
 */
export const SAMPLE_PACK_DIR = "packs/seaside-sample/";

async function text(url: string): Promise<string> {
  const res = await fetch(url);
  if (!res.ok) throw new Error("Failed to load " + url + ": " + res.status);
  return res.text();
}

async function json<T>(url: string): Promise<T> {
  return JSON.parse(await text(url)) as T;
}

export async function createBrowserCoreAdapter(): Promise<EvacCoreAdapter> {
  const packBase = new URL(asset(SAMPLE_PACK_DIR), document.baseURI).href;
  const [warningXml, advisoryXml, exerciseXml, contours] = await Promise.all([
    text(asset("packs/alerts/warning.xml")),
    text(asset("packs/alerts/advisory.xml")),
    text(asset("packs/alerts/exercise.xml")),
    json<GeoJsonFeatureCollection>(asset(SAMPLE_PACK_DIR + "contours-synthetic.geojson")),
  ]);
  return createCoreAdapter({
    pack: httpPackSource(packBase),
    alerts: { warningXml, advisoryXml, exerciseXml },
    contours,
    pmtilesUrl: asset(SAMPLE_PACK_DIR + "basemap.pmtiles"),
    hillshadeUrl: asset("packs/hillshade-synthetic.png"),
  });
}
