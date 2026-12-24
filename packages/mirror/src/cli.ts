#!/usr/bin/env node
/**
 * evacup-mirror sync --upstream URL --out DIR --root-pin HEX
 * Copies a verified snapshot. No signing key is read or required.
 */
import { syncMirror } from "./sync.js";

function arg(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

async function main(): Promise<void> {
  const command = process.argv[2];
  if (command === "sync") {
    const upstream = arg("--upstream");
    const outDir = arg("--out");
    const rootPin = arg("--root-pin");
    if (!upstream || !outDir || !rootPin) {
      throw new Error("Usage: evacup-mirror sync --upstream URL --out DIR --root-pin HEX");
    }
    const summary = await syncMirror({ upstream, outDir, rootPin });
    process.stdout.write(JSON.stringify(summary) + "\n");
    return;
  }
  if (command === "monitor") {
    throw new Error("monitor is a library entry; pass a test signing key from code, never from argv");
  }
  throw new Error("Usage: evacup-mirror sync --upstream URL --out DIR --root-pin HEX");
}

main().catch((error: unknown) => {
  process.stderr.write((error instanceof Error ? error.message : "mirror command failed") + "\n");
  process.exitCode = 1;
});
