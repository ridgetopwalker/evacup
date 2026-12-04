import { PMTiles, Protocol, type RangeResponse, type Source } from "pmtiles";

/** Named archive registered with the pmtiles protocol. Style source url: pmtiles://evacup-basemap/{z}/{x}/{y} */
export const BASEMAP_ARCHIVE_KEY = "evacup-basemap";

/**
 * PMTiles Source over an ArrayBuffer already in memory.
 * The service worker answers with a full 200 body for cached files, which breaks
 * HTTP Range reads inside the pmtiles decoder. Loading the small pack archive once
 * with a plain GET and slicing it here works online and offline alike.
 */
export class MemorySource implements Source {
  constructor(
    private readonly key: string,
    private readonly buffer: ArrayBuffer,
  ) {}

  getKey(): string {
    return this.key;
  }

  async getBytes(offset: number, length: number): Promise<RangeResponse> {
    const end = Math.min(offset + length, this.buffer.byteLength);
    return { data: this.buffer.slice(offset, Math.max(offset, end)) };
  }
}

let protocol: Protocol | null = null;
let registered = false;

/** Register the pmtiles:// protocol with MapLibre once. */
export async function ensurePmtilesProtocol(): Promise<Protocol> {
  if (!protocol) protocol = new Protocol();
  if (!registered) {
    const maplibre = await import("maplibre-gl");
    maplibre.addProtocol("pmtiles", protocol.tile);
    registered = true;
  }
  return protocol;
}

/** Download the archive (same-origin pack file) and register it under BASEMAP_ARCHIVE_KEY. */
export async function loadBasemapArchive(url: string): Promise<PMTiles> {
  const p = await ensurePmtilesProtocol();
  const existing = p.get(BASEMAP_ARCHIVE_KEY);
  if (existing) return existing;
  const res = await fetch(url);
  if (!res.ok) throw new Error("Basemap archive failed: " + res.status);
  const buffer = await res.arrayBuffer();
  const archive = new PMTiles(new MemorySource(BASEMAP_ARCHIVE_KEY, buffer));
  p.add(archive);
  return archive;
}
