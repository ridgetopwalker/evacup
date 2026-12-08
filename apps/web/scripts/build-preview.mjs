import { spawnSync } from "node:child_process";

const env = { ...process.env, VITE_TEST_TOOLS: "1", VITE_ALLOW_HIDE_TEST_NOTICE: "0", VITE_PACK_DIR: process.env.VITE_PACK_DIR || "packs/seaside-or/" };
const check = spawnSync("npx", ["tsc", "--noEmit"], { stdio: "inherit", env, shell: process.platform === "win32" });
if (check.status !== 0) process.exit(check.status ?? 1);
const build = spawnSync("npx", ["vite", "build", ...process.argv.slice(2)], { stdio: "inherit", env, shell: process.platform === "win32" });
process.exit(build.status ?? 1);
