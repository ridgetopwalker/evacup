import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { packSizeBytesFromManifest, parseBundledPackIndex } from "../src/adapter/packAssets";
import { formatPackSize } from "../src/adapter/packSize";
import type { PackManifest } from "@evacup/core";

const pub = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../public");

function sizeFromManifestFile(manifestPath: string): number {
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as PackManifest;
  const dir = path.dirname(manifestPath);
  return packSizeBytesFromManifest(manifest, {
    "manifest.json": statSync(path.join(dir, "manifest.json")).size,
  });
}

describe("formatPackSize", () => {
  it("sums pack size from the manifest file list, not a hardcoded path table", () => {
    const manifestPath = path.join(pub, "packs/seaside-sample/manifest.json");
    const bytes = sizeFromManifestFile(manifestPath);
    expect(bytes).toBeGreaterThan(0);
    expect(formatPackSize(bytes)).toMatch(/^\d+(\.\d)? KB$/);
    expect(formatPackSize(512)).toBe("512 B");
    expect(formatPackSize(1024 * 1024)).toBe("1 MB");
  });

  it("uses listed bytes for a second pack with a different total", () => {
    const manifest: PackManifest = {
      schemaVersion: 1,
      packId: "bay-sample",
      region: "Bay City, CA",
      builtAt: "2026-06-01T00:00:00Z",
      files: [
        { path: "zones.json", sha256: "a", bytes: 1000 },
        { path: "graph.json", sha256: "b", bytes: 4000 },
      ],
      sources: [],
      signature: { algorithm: "Ed25519", keyId: "unsigned-synthetic", value: "" },
    };
    expect(packSizeBytesFromManifest(manifest, { "manifest.json": 200 })).toBe(5200);
    expect(formatPackSize(5200)).toBe("5.1 KB");
  });
});

describe("parseBundledPackIndex", () => {
  it("reads the bundled directory from packs/index.json", () => {
    const index = parseBundledPackIndex(JSON.parse(readFileSync(path.join(pub, "packs/index.json"), "utf8")));
    expect(index.bundledDir.endsWith("/")).toBe(true);
    expect(index.bundledDir.startsWith("packs/")).toBe(true);
  });
});
