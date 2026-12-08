/**
 * Minimal PMTiles v3 header and metadata reader, used only to list an archive's
 * vector layers (for example, to detect a landcover layer that needs the ESA
 * WorldCover credit). Any problem yields an empty result instead of an error;
 * the caller then treats the layer list as unknown.
 */
import type { FileHandle } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import { isRecord } from "@evacup/core";

// Fixed PMTiles v3 header size; the metadata JSON is capped at 4 MiB.
const headerBytes = 127;
const maxMetadataBytes = 4 * 1024 * 1024;

/** Reads exactly `length` bytes at `position`, or undefined if the file ends early. */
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

/**
 * Returns `raster: true` for image tile archives, or the `vector_layers` IDs from
 * the metadata JSON for vector archives.
 * Header offsets used: 24 = metadata offset, 32 = metadata length,
 * 97 = internal compression (1 none, 2 gzip), 99 = tile type.
 */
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
