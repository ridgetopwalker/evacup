import fs from "node:fs";
import path from "node:path";
import { loadEnv, type Plugin } from "vite";
import { parseAreasIndex } from "@evacup/core";
import { bundledDirFromEnv, packIndexFileContents } from "../src/adapter/packAssets";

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
    closeBundle() {
      const dir = bundledDirFromEnv(envForPackDir(mode, root));
      if (!dir) return;
      const packPath = path.join(outDir, dir);
      if (!fs.existsSync(packPath)) {
        throw new Error(`VITE_PACK_DIR ${dir} is not in the build output`);
      }
      const indexPath = path.join(outDir, "packs/index.json");
      // Preserve a valid v3 area catalog already present in public/packs/index.json
      // so preview/production builds keep multi-area auto-download instead of
      // reverting to a v1 single-pack bundledDir index.
      if (fs.existsSync(indexPath)) {
        try {
          const existing: unknown = JSON.parse(fs.readFileSync(indexPath, "utf8"));
          if (parseAreasIndex(existing)) return;
        } catch {
          // Fall through and write the v1 index if the existing file is unreadable.
        }
      }
      fs.mkdirSync(path.join(outDir, "packs"), { recursive: true });
      fs.writeFileSync(indexPath, packIndexFileContents(dir));
    },
  };
}
