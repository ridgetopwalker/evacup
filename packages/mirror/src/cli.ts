#!/usr/bin/env node
/**
 * evacup-mirror sync --upstream URL --out DIR --root-pin HEX
 * evacup-mirror monitor --mirrors URL[,URL] --root-pin HEX --out FILE
 *   --key-file PATH [--key-file PATH ...] --key-id ID [--key-id ID ...]
 *   [--ml-dsa-key-file PATH ...] [--upstream URL]
 * Sync copies a verified snapshot and never reads a signing key.
 * Monitor signs the health report with the timestamp keys supplied by the operator.
 * Hybrid roots need an ML-DSA-65 secret for every timestamp key that lists that algorithm.
 * Repeat --key-file/--key-id when the timestamp role threshold is greater than 1.
 */
import { createHash, createPrivateKey } from "node:crypto";
import { readFile } from "node:fs/promises";
import { walkRootChain } from "@evacup/trust";
import type { RootMetadata, SigningKeyMaterial } from "@evacup/trust";
import { monitorMirrors } from "./monitor.js";
import { syncMirror } from "./sync.js";
import { FetchError, fetchHttpsBytes, joinUrl } from "./fetch.js";

function arg(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

function args(name: string): string[] {
  const values: string[] = [];
  for (let index = 0; index < process.argv.length; index++) {
    if (process.argv[index] !== name) continue;
    const value = process.argv[index + 1];
    if (!value || value.startsWith("--")) continue;
    values.push(...value.split(",").map((item) => item.trim()).filter(Boolean));
  }
  return values;
}

async function loadMlDsa65SecretKey(keyFile: string): Promise<Uint8Array> {
  let bytes: Buffer | undefined;
  try {
    bytes = await readFile(keyFile);
    if (bytes.byteLength === 4032 || bytes.byteLength === 32) return new Uint8Array(bytes);
    const decoded = Buffer.from(bytes.toString("utf8").trim(), "base64");
    if (decoded.byteLength !== 4032 && decoded.byteLength !== 32) throw new Error();
    return new Uint8Array(decoded);
  } catch {
    throw new Error("Could not load the ML-DSA-65 signing key from the configured file");
  } finally {
    bytes?.fill(0);
  }
}

async function loadTimestampKeys(root: RootMetadata): Promise<SigningKeyMaterial[]> {
  const keyFiles = args("--key-file");
  const keyIds = args("--key-id");
  const mlFiles = args("--ml-dsa-key-file");
  if (keyFiles.length === 0 || keyIds.length === 0 || keyFiles.length !== keyIds.length) {
    throw new Error("Monitor signing requires matching --key-file and --key-id values");
  }
  if (mlFiles.length !== 0 && mlFiles.length !== keyFiles.length) {
    throw new Error("Provide one --ml-dsa-key-file for each --key-file, or omit ML-DSA files");
  }
  const keys: SigningKeyMaterial[] = [];
  for (let index = 0; index < keyFiles.length; index++) {
    const keyId = keyIds[index];
    const record = root.keys[keyId];
    if (!record) throw new Error("Timestamp key " + keyId + " is not listed in the current root");
    if (!root.roles.timestamp.keyIds.includes(keyId)) {
      throw new Error("Key " + keyId + " is not a timestamp role key");
    }
    const pem = await readFile(keyFiles[index]);
    const privateKey = createPrivateKey({ key: pem, format: "pem" });
    if (privateKey.asymmetricKeyType !== "ed25519") throw new Error("Monitor signing requires an Ed25519 key");
    const needsMlDsa = record.keys.some((key) => key.alg === "ML-DSA-65");
    if (needsMlDsa && !mlFiles[index]) {
      throw new Error("Hybrid timestamp key " + keyId + " requires --ml-dsa-key-file");
    }
    keys.push({
      keyId,
      ed25519PrivateKey: await crypto.subtle.importKey(
        "pkcs8",
        privateKey.export({ type: "pkcs8", format: "der" }),
        "Ed25519",
        false,
        ["sign"],
      ),
      mlDsa65SecretKey: mlFiles[index] ? await loadMlDsa65SecretKey(mlFiles[index]) : undefined,
    });
  }
  if (keys.length < root.roles.timestamp.threshold) {
    throw new Error("Monitor signing needs at least " + root.roles.timestamp.threshold + " timestamp keys");
  }
  return keys;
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
    const upstream = arg("--upstream") ?? mirrors?.[0];
    if (!mirrors?.length || !rootPin || !outFile || !upstream) {
      throw new Error("Usage: evacup-mirror monitor --mirrors URL[,URL] --root-pin HEX --out FILE --key-file PATH --key-id ID [--ml-dsa-key-file PATH] [--upstream URL]");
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
    const report = await monitorMirrors({
      mirrors,
      root,
      rootPin,
      outFile,
      signingKeys: await loadTimestampKeys(root),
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
