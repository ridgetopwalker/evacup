#!/usr/bin/env node
/**
 * evacup-mirror sync --upstream URL --out DIR --root-pin HEX
 * evacup-mirror monitor --mirrors URL[,URL] --root-pin HEX --out FILE --key-file PATH --key-id ID
 * Sync copies a verified snapshot and never reads a signing key.
 * Monitor signs the health report with a key supplied by the operator.
 */
import { createHash, createPrivateKey } from "node:crypto";
import { readFile } from "node:fs/promises";
import { walkRootChain } from "@evacup/trust";
import { monitorMirrors } from "./monitor.js";
import { syncMirror } from "./sync.js";
import { FetchError, fetchHttpsBytes, joinUrl } from "./fetch.js";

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
    const mirrors = arg("--mirrors")?.split(",").map((item) => item.trim()).filter(Boolean);
    const rootPin = arg("--root-pin");
    const outFile = arg("--out");
    const keyFile = arg("--key-file");
    const keyId = arg("--key-id");
    const upstream = arg("--upstream") ?? mirrors?.[0];
    if (!mirrors?.length || !rootPin || !outFile || !keyFile || !keyId || !upstream) {
      throw new Error("Usage: evacup-mirror monitor --mirrors URL[,URL] --root-pin HEX --out FILE --key-file PATH --key-id ID [--upstream URL]");
    }
    const rootBytes = (await fetchHttpsBytes(joinUrl(upstream, "root/1.json"))).bytes;
    const pin = createHash("sha256").update(rootBytes).digest("hex");
    if (pin !== rootPin.replace(/^sha256:/, "").toLowerCase()) {
      throw new Error("Root pin does not match upstream root/1.json");
    }
    const roots: unknown[] = [JSON.parse(new TextDecoder().decode(rootBytes))];
    for (let version = 2; version < 100; version++) {
      try {
        const bytes = (await fetchHttpsBytes(joinUrl(upstream, "root/" + version + ".json"))).bytes;
        roots.push(JSON.parse(new TextDecoder().decode(bytes)));
      } catch (error) {
        if (error instanceof FetchError && error.status === 404) break;
        throw error;
      }
    }
    const root = await walkRootChain(roots[0], roots.slice(1));
    const pem = await readFile(keyFile);
    const privateKey = createPrivateKey({ key: pem, format: "pem" });
    if (privateKey.asymmetricKeyType !== "ed25519") throw new Error("Monitor signing requires an Ed25519 key");
    const report = await monitorMirrors({
      mirrors,
      root,
      rootPin,
      outFile,
      signingKey: {
        keyId,
        ed25519PrivateKey: await crypto.subtle.importKey(
          "pkcs8",
          privateKey.export({ type: "pkcs8", format: "der" }),
          "Ed25519",
          false,
          ["sign"],
        ),
      },
    });
    process.stdout.write(JSON.stringify({ version: report.version, mirrors: report.mirrors.length }) + "\n");
    return;
  }
  throw new Error("Usage: evacup-mirror sync --upstream URL --out DIR --root-pin HEX");
}

main().catch((error: unknown) => {
  process.stderr.write((error instanceof Error ? error.message : "mirror command failed") + "\n");
  process.exitCode = 1;
});
