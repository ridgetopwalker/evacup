/**
 * Command-line entry point: `build` makes a pack, `calibrate` runs the
 * walk-time calibration harness. The signing key path comes from --key-file or
 * the EVACUP_PACK_SIGNING_KEY_FILE environment variable; the key itself never
 * appears on the command line.
 */
import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { isRecord } from "@evacup/core";
import type { PackManifest } from "@evacup/core";
import { buildPack } from "./build.js";
import { calibrationUsage, runCalibration } from "./calibration-cli.js";
import { parseBounds, requiredText } from "./inputs.js";
import { loadMlDsa65SecretKey, loadSigningKey } from "./signing.js";

const usage = [
  "Usage: node packages/pack-builder/dist/cli.js build --input <dir> --out <dir>",
  "       [--region-config <json>] [--pack-id <id>] [--region <name>]",
  "       [--bbox=west,south,east,north] [--distribution public|local] [--release-url <url>]",
  "       [--previous-manifest <path>] [--sequence <n>] [--publisher-id <id>] [--expires <timestamp>]",
  "       [--sign --key-file <path> --key-id <id> [--ml-dsa-key-file <path>]]",
  calibrationUsage,
].join("\n");

/** Reads the file list and, for schemaVersion 3, the sequence used to enforce a rising release number. */
async function previousManifest(path: string): Promise<Pick<PackManifest, "files"> & Partial<Pick<PackManifest, "schemaVersion" | "sequence">>> {
  try {
    const value: unknown = JSON.parse(await readFile(path, "utf8"));
    if (!isRecord(value) || !Array.isArray(value.files) || !value.files.every((file) =>
      isRecord(file) && typeof file.path === "string" && typeof file.sha256 === "string"
      && /^[\da-f]{64}$/i.test(file.sha256) && typeof file.bytes === "number"
      && Number.isSafeInteger(file.bytes) && file.bytes >= 0)) throw new Error();
    const schemaVersion = typeof value.schemaVersion === "number" ? value.schemaVersion : undefined;
    if (schemaVersion === 3) {
      if (typeof value.sequence !== "number" || !Number.isSafeInteger(value.sequence) || value.sequence < 1) {
        throw new Error("Previous schemaVersion 3 manifest is missing a valid sequence");
      }
    }
    const sequence = typeof value.sequence === "number" && Number.isSafeInteger(value.sequence) && value.sequence >= 1
      ? value.sequence : undefined;
    return {
      files: value.files.map(({ path, sha256, bytes }) => ({ path, sha256, bytes })),
      schemaVersion,
      sequence,
    };
  } catch {
    throw new Error("Could not read file metadata from the previous manifest");
  }
}

/** Parses arguments; command-line values override the optional region config file. */
async function main(args: string[]): Promise<void> {
  if (args.length === 1 && args[0] === "--help") {
    console.log(usage);
    return;
  }
  if (args[0] === "calibrate") return runCalibration(args.slice(1));
  if (args[0] !== "build") throw new Error(usage);
  const values = (() => {
    try {
      return parseArgs({
        args: args.slice(1), options: {
          input: { type: "string" }, out: { type: "string" }, bbox: { type: "string" },
          "region-config": { type: "string" }, "pack-id": { type: "string" }, region: { type: "string" },
          distribution: { type: "string" }, "release-url": { type: "string" }, "previous-manifest": { type: "string" },
          sign: { type: "boolean" }, "key-file": { type: "string" }, "key-id": { type: "string" },
          "ml-dsa-key-file": { type: "string" }, sequence: { type: "string" },
          "publisher-id": { type: "string" }, expires: { type: "string" },
        },
      }).values;
    } catch {
      throw new Error(usage);
    }
  })();
  if (!values.input || !values.out) throw new Error(usage);
  const distribution = values.distribution;
  if (distribution !== undefined && distribution !== "public" && distribution !== "local") {
    throw new Error("Expected public or local distribution");
  }
  const keyFile = values["key-file"] ?? process.env.EVACUP_PACK_SIGNING_KEY_FILE;
  const keyId = values["key-id"];
  if (values.sign && (!keyFile?.trim() || !keyId?.trim() || !values["ml-dsa-key-file"]?.trim())) {
    throw new Error("--sign requires --key-id, --ml-dsa-key-file, and a key file path from --key-file or EVACUP_PACK_SIGNING_KEY_FILE");
  }
  if (!values.sign && (values["key-file"] !== undefined || keyId !== undefined || values["ml-dsa-key-file"] !== undefined)) {
    throw new Error("--key-file, --key-id, and --ml-dsa-key-file require --sign");
  }
  const sequence = values.sequence === undefined ? undefined : Number(values.sequence);
  if (values.sequence !== undefined && (!Number.isSafeInteger(sequence) || (sequence ?? 0) < 1)) {
    throw new Error("--sequence must be a positive integer");
  }
  const configPath = values["region-config"];
  const config: unknown = configPath === undefined ? {} : JSON.parse(await readFile(configPath, "utf8"));
  if (!isRecord(config)) throw new Error("Expected a region config object");
  const packId = values["pack-id"] ?? (configPath === undefined ? undefined : requiredText(config.packId, "region config packId"));
  const region = values.region ?? (configPath === undefined ? undefined : requiredText(config.region, "region config region"));
  const bbox = values.bbox?.split(",");
  // An empty bbox part becomes NaN so parseBounds rejects it (Number("") would be 0).
  const bounds = bbox ? parseBounds(bbox.map((part) => part.trim() === "" ? NaN : Number(part)))
    : configPath === undefined ? undefined : parseBounds(config.bounds);
  const result = await buildPack({
    inputDir: values.input, outDir: values.out, distribution, bounds, packId, region, releaseUrl: values["release-url"],
    signing: values.sign && keyFile && keyId ? {
      keyId,
      loadKey: () => loadSigningKey(keyFile),
      loadMlDsaKey: () => loadMlDsa65SecretKey(values["ml-dsa-key-file"]!),
    } : undefined,
    sequence,
    publisherId: values["publisher-id"],
    expires: values.expires,
    previousManifest: values["previous-manifest"] === undefined ? undefined : await previousManifest(values["previous-manifest"]),
  });
  console.log("Built " + result.manifest.distribution + " pack (" + result.report.budget.totalBytes + " bytes)");
  console.log("Pack " + result.outDir);
  console.log("Build audit " + result.auditDir);
}

main(process.argv.slice(2)).catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Pack build failed");
  process.exitCode = 1;
});
