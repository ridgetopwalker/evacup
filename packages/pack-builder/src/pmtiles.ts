import type { FileHandle } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import { isRecord } from "@evacup/core";

const headerBytes = 127;
const maxMetadataBytes = 4 * 1024 * 1024;

async function readRange(file: FileHandle, position: number, length: number): Promise<Buffer | undefined> {
  const buffer = Buffer.alloc(length);
  let offset = 0;
  while (offset < length) {
    const { bytesRead } = await file.read(buffer, offset, length - offset, position + offset);
    if (!bytesRead) return undefined;
    offset += bytesRead;
  }
  return buffer;
}

export async function readPmtilesMetadata(file: FileHandle): Promise<{ layers?: readonly string[]; raster?: boolean }> {
  try {
    const header = await readRange(file, 0, headerBytes);
    if (!header || header.toString("latin1", 0, 7) !== "PMTiles" || header[7] !== 3) return {};

    // PMTiles v3 tile types 2–5 are PNG, JPEG, WebP and AVIF.
    if (header[99] >= 2 && header[99] <= 5) return { raster: true };
    const offset = header.readBigUInt64LE(24);
    const length = header.readBigUInt64LE(32);
    const compression = header[97];
    const end = offset + length;
    if ((compression !== 1 && compression !== 2) || offset < headerBytes
      || length === 0n || length > maxMetadataBytes || end > Number.MAX_SAFE_INTEGER
      || end > (await file.stat({ bigint: true })).size) return {};

    const metadata = await readRange(file, Number(offset), Number(length));
    if (!metadata) return {};
    const bytes = compression === 2 ? gunzipSync(metadata, { maxOutputLength: maxMetadataBytes }) : metadata;
    const data: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    if (!isRecord(data) || !Array.isArray(data.vector_layers)) return {};
    const layers: string[] = [];
    for (const layer of data.vector_layers) {
      if (!isRecord(layer) || typeof layer.id !== "string" || !layer.id.trim()) return {};
      layers.push(layer.id.trim());
    }
    return { layers };
  } catch {
    return {};
  }
}
