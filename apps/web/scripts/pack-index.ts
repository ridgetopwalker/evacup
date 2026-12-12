import fs from "node:fs";
import path from "node:path";
import { loadEnv, type Plugin } from "vite";
import { bundledDirFromEnv, packIndexFileContents } from "../src/adapter/packAssets";

/**
 * Load all variables so both pack directory variables are available. Process values win over
 * env file values for the same name. Selection checks VITE_PACK_DIR before EVACUP_PACK_DIR.
 */
function envForPackDir(mode: string, root: string): Record<string, string | undefined> {
  const fromFile = loadEnv(mode, root, "");
  return { ...fromFile, ...(process.env as Record<string, string | undefined>) };
}

/**
 * After the public tree is copied, overwrite dist/packs/index.json when
 * VITE_PACK_DIR (or EVACUP_PACK_DIR) is set. Must run before the service
 * worker precache hook so the rewritten index is hashed.
 */
export function packIndexPlugin(): Plugin {
  let outDir = "dist";
  let mode = "production";
  let root = process.cwd();
  return {
    name: "evacup-pack-index",
    apply: "build",
    configResolved(c) {
      outDir = path.resolve(c.root, c.build.outDir);
      mode = c.mode;
      root = c.root;
    },
    /** Use the copied index as-is unless this build selects a bundled pack. */
    closeBundle() {
      const dir = bundledDirFromEnv(envForPackDir(mode, root));
      if (!dir) return;
      // Check the emitted path before writing a bundled index that would point there at runtime.
      const packPath = path.join(outDir, dir);
      if (!fs.existsSync(packPath)) {
        throw new Error(`VITE_PACK_DIR ${dir} is not in the build output`);
      }
      fs.mkdirSync(path.join(outDir, "packs"), { recursive: true });
      fs.writeFileSync(path.join(outDir, "packs/index.json"), packIndexFileContents(dir));
    },
  };
}
