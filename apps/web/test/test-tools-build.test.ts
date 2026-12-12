// @vitest-environment node
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { build } from "vite";
import { driveCopy } from "../src/testing/driveCopy";

type PreviewScript = {
  resolvePreviewPackDir: (env?: Record<string, string | undefined>, indexPath?: string) => string;
};

const markers = [
  driveCopy.C47, driveCopy.C48, driveCopy.C49, driveCopy.C50, driveCopy.C52, driveCopy.C53,
  driveCopy.C60, driveCopy.C62, driveCopy.C63, driveCopy.C64, driveCopy.C65, driveCopy.C66,
  "practice-drive-marker", "data-drive-panel", "data-practice-demo", ".drive-tools-card", ".drive-panel-compact",
];

it("compiles drive UI, CSS, feeder and fake GPS out of production and includes them in a test build", async () => {
  const folder = mkdtempSync(join(tmpdir(), "evacup-test-tools-"));
  try {
    for (const test of [false, true]) {
      const dir = join(folder, test ? "test" : "production");
      vi.stubEnv("VITE_TEST_TOOLS", test ? "1" : undefined);
      vi.stubEnv("VITE_PACK_DIR", "packs/seaside-sample/");
      await build({ logLevel: "silent", build: { outDir: dir, sourcemap: "hidden" } });
      const assets = join(dir, "assets");
      const worker = readFileSync(join(dir, "sw.js"), "utf8");
      expect(worker.includes("/packs/alerts/warning.xml")).toBe(test);
      const names = readdirSync(assets);
      const code = names.filter((name) => /\.(js|css)$/.test(name))
        .map((name) => readFileSync(join(assets, name), "utf8")).join("\n");
      for (const marker of markers) expect(code.includes(marker), marker).toBe(test);
      const sourceMaps = names.filter((name) => name.endsWith(".js.map"))
        .flatMap((name) => (JSON.parse(readFileSync(join(assets, name), "utf8")) as { sources: string[] }).sources);
      for (const filename of ["driveFeeder.ts", "fakeGeolocation.ts", "practiceTools.ts", "driveRoads.ts"]) {
        expect(sourceMaps.some((source) => source.endsWith("/testing/" + filename)), filename).toBe(test);
      }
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
