import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import { runCli } from "../src/cli.js";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const exec = promisify(execFile);

it("names invalid region config and previous manifest files in CLI errors", async () => {
  const directory = await mkdtemp(join(tmpdir(), "evacup-cli-"));
  try {
    const malformed = join(directory, "malformed config.json");
    const invalidManifest = join(directory, "invalid manifest.json");
    await writeFile(malformed, "{");
    await writeFile(invalidManifest, "{}");
    const args = [
      "build", "--input", join(root, "fixtures/pack-builder"), "--out", join(directory, "pack"),
    ];
    for (const option of ["--region-config", "--previous-manifest"]) {
      await expect.soft(runCli([...args, option, malformed])).rejects.toThrow(`Invalid JSON in ${malformed}`);
    }
    await expect(runCli([...args, "--previous-manifest", invalidManifest]))
      .rejects.toThrow(`Could not read file metadata from previous manifest ${invalidManifest}`);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it("builds packs through the CLI without an extension and with a preserved main symlink", async () => {
  const directory = await mkdtemp(join(tmpdir(), "evacup-cli-entry-"));
  try {
    await symlink(join(root, "node_modules"), join(directory, "node_modules"), "junction");
    await writeFile(join(directory, "package.json"), '{"type":"module"}');
    const dist = join(directory, "dist");
    await exec(process.execPath, [
      join(root, "node_modules/typescript/bin/tsc"), "-p", join(root, "packages/pack-builder"), "--outDir", dist,
    ]);
    const alias = join(directory, "linked-dist");
    await symlink(dist, alias, "junction");
    const entries = [[join(dist, "cli")], ["--preserve-symlinks-main", join(alias, "cli.js")]];
    for (const [index, entry] of entries.entries()) {
      const outDir = join(directory, `pack-${index}`);
      const args = [...entry, "build", "--input", join(root, "fixtures/pack-builder"), "--out", outDir];
      await expect.soft(exec(process.execPath, args)).resolves.toBeDefined();
      await expect.soft(readFile(join(outDir, "manifest.json"), "utf8")).resolves.toContain('"distribution":"public"');
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}, 15_000);
