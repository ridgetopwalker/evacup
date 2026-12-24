// @vitest-environment node
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { build } from "vite";

type PreviewScript = {
  resolvePreviewPackDir: (env?: Record<string, string | undefined>, indexPath?: string) => string;
};

// Debug-only Practice tools that Sean asked to remove (2026-12-20): the "Test tools" card,
// demo location, Simulate drive and its panels. None of them may be in any build.
const markers = [
  "Test tools · test build only", "Simulate drive", "Simulated drive", "Use demo location",
  "Demo location. This is not where you are.", "practice-drive-marker", "data-drive-panel",
  "data-drive-action", "data-practice-tools", ".drive-tools-card", ".drive-panel-compact",
];

it("bundles no debug-only Practice tools in a production build or a test-tools build", async () => {
  const folder = mkdtempSync(join(tmpdir(), "evacup-test-tools-"));
  try {
    for (const test of [false, true]) {
      const dir = join(folder, test ? "test" : "production");
      vi.stubEnv("VITE_TEST_TOOLS", test ? "1" : undefined);
      await build({ logLevel: "silent", build: { outDir: dir, sourcemap: "hidden" } });
      const assets = join(dir, "assets");
      const names = readdirSync(assets);
      const code = names.filter((name) => /\.(js|css)$/.test(name))
        .map((name) => readFileSync(join(assets, name), "utf8")).join("\n");
      for (const marker of markers) expect(code.includes(marker), marker).toBe(false);
      expect(names.some((name) => name.startsWith("practiceTools"))).toBe(false);
    }
  } finally {
    vi.unstubAllEnvs();
    rmSync(folder, { recursive: true, force: true });
  }
}, 110_000);

describe("preview pack directory resolution (A11)", () => {
  it("uses VITE_PACK_DIR when set, falls back to bundledDir in index.json, and fails closed if neither exists", async () => {
    const previewModuleUrl = new URL("../scripts/build-preview.mjs", import.meta.url).href;
    const { resolvePreviewPackDir } = (await import(previewModuleUrl)) as PreviewScript;
    const dir = mkdtempSync(join(tmpdir(), "evacup-preview-dir-"));
    try {
      const indexFile = join(dir, "index.json");
      writeFileSync(indexFile, JSON.stringify({ bundledDir: "packs/bay-sample/" }));

      expect(resolvePreviewPackDir({ VITE_PACK_DIR: "packs/custom-area/" }, indexFile)).toBe("packs/custom-area/");
      expect(resolvePreviewPackDir({}, indexFile)).toBe("packs/bay-sample/");

      writeFileSync(indexFile, JSON.stringify({}));
      expect(() => resolvePreviewPackDir({}, indexFile)).toThrow(/VITE_PACK_DIR.*bundledDir/);
      expect(() => resolvePreviewPackDir({}, join(dir, "missing.json"))).toThrow(/VITE_PACK_DIR.*bundledDir/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
