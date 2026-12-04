import { createEd25519Verifier, loadTrustedPackKeys } from "@evacup/core";
import { asset } from "../ui/html";
import { createCoreAdapter } from "./coreAdapter";
import { httpPackSource } from "./packSource";
import type { EvacCoreAdapter } from "./types";
import { SIGNED_PACK_DIR, SIGNED_PACK_SIZE_PATHS } from "./packSize";

/**
 * Preview build: load and verify the signed Seaside pack (core tip 5b94f74)
 * from the same-origin pack directory. Alert XML fixtures remain bundled until
 * the live Worker snapshot is wired in the UI.
 */
export const SAMPLE_PACK_DIR = "packs/seaside-sample/";

async function text(url: string): Promise<string> {
  const res = await fetch(url);
  if (!res.ok) throw new Error("Failed to load " + url + ": " + res.status);
  return res.text();
}

export async function createBrowserCoreAdapter(): Promise<EvacCoreAdapter> {
  const packDir = SIGNED_PACK_DIR;
  const packBase = new URL(asset(packDir), document.baseURI).href;
  const [warningXml, advisoryXml, exerciseXml, flashFloodXml, keys] = await Promise.all([
    text(asset("packs/alerts/warning.xml")),
    text(asset("packs/alerts/advisory.xml")),
    text(asset("packs/alerts/exercise.xml")),
    text(asset("packs/alerts/flash-flood-warning.xml")),
    loadTrustedPackKeys(),
  ]);
  const sizeBufs = await Promise.all(
    SIGNED_PACK_SIZE_PATHS.map(async (rel) => {
      const res = await fetch(asset(rel));
      if (!res.ok) return 0;
      return (await res.arrayBuffer()).byteLength;
    }),
  );
  return createCoreAdapter({
    pack: httpPackSource(packBase),
    alerts: { warningXml, advisoryXml, exerciseXml, flashFloodXml },
    pmtilesUrl: asset(packDir + "seaside-base.pmtiles"),
    hillshadePmtilesUrl: asset(packDir + "hillshade.pmtiles"),
    topoPmtilesUrl: asset(packDir + "topo.pmtiles"),
    packSizeBytes: sizeBufs.reduce((sum, n) => sum + n, 0),
    verifySignature: createEd25519Verifier(keys),
    allowUnsigned: false,
  });
}
