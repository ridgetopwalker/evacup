import { PMTiles, Protocol, type RangeResponse, type Source } from "pmtiles";

// PMTiles is a file format that holds many map tiles. MapLibre, the browser renderer,
// uses these keys to look up archives through its registered tile protocol.
/** Named archive registered with the pmtiles protocol. Style source url: pmtiles://evacup-basemap/{z}/{x}/{y} */
export const BASEMAP_ARCHIVE_KEY = "evacup-basemap";
export const HILLSHADE_ARCHIVE_KEY = "evacup-hillshade";
export const TOPO_ARCHIVE_KEY = "evacup-topo";

/**
 * PMTiles Source over an ArrayBuffer already in memory.
 * The service worker answers with a full 200 body for cached files, which breaks
 * HTTP Range reads inside the pmtiles decoder. Loading the small pack archive once
 * with a plain GET and slicing it here works online and offline alike.
 */
export class MemorySource implements Source {
  /** Use the protocol key as the identity of this complete archive buffer. */
  constructor(
    private readonly key: string,
    private readonly buffer: ArrayBuffer,
  ) {}

  /** Match the identity used by the protocol registry for lookups. */
  getKey(): string {
    return this.key;
  }

  /** Serve a decoder byte range from memory, bounded by the end of the archive. */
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

/** Download a same-origin PMTiles archive and register it under `key`. */
export async function loadPmtilesArchive(key: string, url: string): Promise<PMTiles> {
  const p = await ensurePmtilesProtocol();
  // The map's archive keys are module constants, one per layer type, shared by every pack and area.
  // Registered archives stay in the protocol. Once a key is registered, tiles still come
  // from the earlier archive without fetching the new pack URL, even after an area switch.
  const existing = p.get(key);
  if (existing) return existing;
  // The request reads the whole pack asset. Tile offsets are resolved locally from those bytes.
  const res = await fetch(url);
  if (!res.ok) throw new Error("PMTiles archive failed: " + res.status + " " + key);
  const buffer = await res.arrayBuffer();
  const archive = new PMTiles(new MemorySource(key, buffer));
  p.add(archive);
  return archive;
}

/** Download the archive (same-origin pack file) and register it under BASEMAP_ARCHIVE_KEY. */
export async function loadBasemapArchive(url: string): Promise<PMTiles> {
  return loadPmtilesArchive(BASEMAP_ARCHIVE_KEY, url);
}
