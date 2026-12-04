import type { PackSource } from "@evacup/core";

export function memoryPackSource(files: Record<string, Uint8Array>): PackSource {
  return {
    async getBytes(path: string) {
      const bytes = files[path];
      if (!bytes) throw new Error("Missing pack entry " + path);
      return bytes;
    },
    async getRange(path: string, start: number, endExclusive: number) {
      return (await this.getBytes(path)).slice(start, endExclusive);
    },
  };
}

export function httpPackSource(baseUrl: string): PackSource {
  const base = baseUrl.endsWith("/") ? baseUrl : baseUrl + "/";
  return {
    async getBytes(path: string) {
      const res = await fetch(new URL(path, base));
      if (!res.ok) throw new Error("Pack file " + path + " failed: " + res.status);
      return new Uint8Array(await res.arrayBuffer());
    },
    async getRange(path: string, start: number, endExclusive: number) {
      const res = await fetch(new URL(path, base), {
        headers: { Range: `bytes=${start}-${endExclusive - 1}` },
      });
      if (!res.ok && res.status !== 206) throw new Error("Pack range " + path + " failed: " + res.status);
      const buf = new Uint8Array(await res.arrayBuffer());
      if (res.status === 200 && buf.byteLength > endExclusive - start) {
        return buf.slice(start, endExclusive);
      }
      return buf;
    },
  };
}
