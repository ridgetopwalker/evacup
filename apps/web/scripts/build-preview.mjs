import { spawnSync } from "node:child_process";

const env = { ...process.env, VITE_PACK_DIR: process.env.VITE_PACK_DIR || "packs/seaside-or/" };
const check = spawnSync("npx", ["tsc", "--noEmit"], { stdio: "inherit", env, shell: process.platform === "win32" });
if (check.status !== 0) process.exit(check.status ?? 1);
const build = spawnSync("npx", ["vite", "build"], { stdio: "inherit", env, shell: process.platform === "win32" });
process.exit(build.status ?? 1);
