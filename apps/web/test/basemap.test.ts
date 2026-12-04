import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { PMTiles } from "pmtiles";
import { MemorySource } from "../src/map/pmtilesSource";

const here = path.dirname(fileURLToPath(import.meta.url));
const archivePath = path.resolve(here, "../public/packs/seaside-sample/basemap.pmtiles");

describe("bundled basemap.pmtiles", () => {
  it("has no landcover layer (roads only; no ESA WorldCover credit required)", async () => {
    const buf = readFileSync(archivePath);
    const bytes = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    const archive = new PMTiles(new MemorySource("evacup-basemap-test", bytes));
    const metadata = (await archive.getMetadata()) as { vector_layers?: { id: string }[] };
    const ids = (metadata.vector_layers ?? []).map((layer) => layer.id);
    expect(ids).toContain("roads");
    expect(ids).not.toContain("landcover");
    expect(ids.filter((id) => /landcover|worldcover/i.test(id))).toEqual([]);
  });
});
