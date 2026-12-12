import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { runCli } from "../src/cli.js";

const root = fileURLToPath(new URL("../../../", import.meta.url));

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
