import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const defaultIndexPath = path.resolve(here, "../public/packs/index.json");

/**
 * Resolves the pack directory for a preview build: uses `VITE_PACK_DIR` when
 * set, otherwise reads `bundledDir` from `public/packs/index.json`. Throws with
 * a clear message if neither is configured (never defaults to a hard-coded region).
 */
export function resolvePreviewPackDir(
  env = process.env,
  indexPath = defaultIndexPath,
) {
  const fromEnv = typeof env.VITE_PACK_DIR === "string" ? env.VITE_PACK_DIR.trim() : "";
  if (fromEnv) return fromEnv;

  if (existsSync(indexPath)) {
    try {
      const parsed = JSON.parse(readFileSync(indexPath, "utf8"));
      if (typeof parsed?.bundledDir === "string" && parsed.bundledDir.trim()) {
        return parsed.bundledDir.trim();
      }
    } catch {
      // Fall through to the explicit configuration error below.
    }
  }

  throw new Error(
    "Preview build requires VITE_PACK_DIR or a valid bundledDir in public/packs/index.json.",
  );
}

// Keep the resolver importable by tests without spawning a build.
const isEntrypoint =
  process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isEntrypoint) {
  let packDir;
  try {
    packDir = resolvePreviewPackDir();
  } catch (err) {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  }
  // Make the preview opt into test tools and keep the test-build notice visible.
  const env = {
    ...process.env,
    VITE_TEST_TOOLS: "1",
    VITE_ALLOW_HIDE_TEST_NOTICE: "0",
    VITE_PACK_DIR: packDir,
  };
  // Typecheck first. Only build the preview if the check passes.
  const check = spawnSync("npx", ["tsc", "--noEmit"], {
    stdio: "inherit",
    env,
    shell: process.platform === "win32",
  });
  if (check.status !== 0) process.exit(check.status ?? 1);
  const build = spawnSync("npx", ["vite", "build", ...process.argv.slice(2)], {
    stdio: "inherit",
    env,
    shell: process.platform === "win32",
  });
  process.exit(build.status ?? 1);
}
