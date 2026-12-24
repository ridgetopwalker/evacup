import { isRecord, parseAreasIndex } from "@evacup/core";
import { sha256Hex } from "@evacup/trust";
import type { CatalogSnapshot } from "@evacup/trust";

/** Publish only catalog-authenticated discovery data or a derived single-pack pointer. */
export async function discoveryIndex(
  catalog: CatalogSnapshot, get: (path: string) => Promise<Uint8Array>,
): Promise<Uint8Array> {
  const ref = catalog.areasIndex;
  if (!ref) {
    if (catalog.areas.length > 1) throw new Error("Multi-pack catalogs require a signed areasIndex reference");
    const index = catalog.areas.length
      ? { bundledDir: "packs/" + catalog.areas[0].packId + "/" }
      : { version: 3, areas: [] };
    return new TextEncoder().encode(JSON.stringify(index) + "\n");
  }
  const bytes = await get("packs/index.json");
  if (bytes.byteLength !== ref.bytes || await sha256Hex(bytes) !== ref.sha256.toLowerCase()) {
    throw new Error("Area discovery index hash mismatch");
  }
  const value: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  const index = parseAreasIndex(value);
  if (!isRecord(value) || !index || index.areas.length !== catalog.areas.length) {
    throw new Error("Invalid area discovery index");
  }
  const paths = new Map(catalog.areas.map((area) => [area.areaId, "packs/" + area.packId + "/"]));
  for (const area of index.areas) {
    const dir = "dir" in area ? area.dir : "packs/" + area.areaId + "/";
    if (!paths.has(area.areaId) || dir !== paths.get(area.areaId)) {
      throw new Error("Area discovery directory does not match catalog");
    }
  }
  for (const field of [value.bundledDir, value.dir]) {
    if (field !== undefined && (typeof field !== "string" || ![...paths.values()].includes(field))) {
      throw new Error("Bundled directory does not match catalog");
    }
  }
  return bytes;
}
