/**
 * Command-line entry point: `build` makes a pack, `calibrate` runs the
 * walk-time calibration harness. The signing key path comes from --key-file or
 * the EVACUP_PACK_SIGNING_KEY_FILE environment variable; the key itself never
 * appears on the command line.
 */
import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { isRecord } from "@evacup/core";
import type { PackManifest } from "@evacup/core";
import { buildPack } from "./build.js";
import { calibrationUsage, runCalibration } from "./calibration-cli.js";
import { parseBounds, requiredText } from "./inputs.js";
import { readJson } from "./read-json.js";
import { loadSigningKey } from "./signing.js";

const usage = [
  "Usage: node packages/pack-builder/dist/cli.js build --input <dir> --out <dir>",
  "       [--region-config <json>] [--pack-id <id>] [--region <name>]",
  "       [--bbox=west,south,east,north] [--distribution public|local] [--release-url <url>]",
  "       [--previous-manifest <path>] [--sign --key-file <path> --key-id <id>]",
  calibrationUsage,
].join("\n");

/** Reads just the file list (path, SHA-256, size) from an earlier manifest for the change report. */
async function previousManifest(path: string): Promise<Pick<PackManifest, "files">> {
  const value = await readJson(path);
  if (!isRecord(value) || !Array.isArray(value.files) || !value.files.every((file) =>
    isRecord(file) && typeof file.path === "string" && typeof file.sha256 === "string"
    && /^[\da-f]{64}$/i.test(file.sha256) && typeof file.bytes === "number"
    && Number.isSafeInteger(file.bytes) && file.bytes >= 0)) {
    throw new Error("Could not read file metadata from previous manifest " + path);
  }
  return { files: value.files.map(({ path, sha256, bytes }) => ({ path, sha256, bytes })) };
}

/** Parses arguments; command-line values override the optional region config file. */
export async function runCli(args: string[]): Promise<void> {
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
  if (values.sign && (!keyFile?.trim() || !keyId?.trim())) {
    throw new Error("--sign requires --key-id and a key file path from --key-file or EVACUP_PACK_SIGNING_KEY_FILE");
  }
  if (!values.sign && (values["key-file"] !== undefined || keyId !== undefined)) {
    throw new Error("--key-file and --key-id require --sign");
  }
  const configPath = values["region-config"];
  const config = configPath === undefined ? {} : await readJson(configPath);
  if (!isRecord(config)) throw new Error("Expected a region config object in " + configPath);
  const packId = values["pack-id"] ?? (configPath === undefined ? undefined : requiredText(config.packId, "region config packId"));
  const region = values.region ?? (configPath === undefined ? undefined : requiredText(config.region, "region config region"));
  const bbox = values.bbox?.split(",");
  // An empty bbox part becomes NaN so parseBounds rejects it (Number("") would be 0).
  const bounds = bbox ? parseBounds(bbox.map((part) => part.trim() === "" ? NaN : Number(part)))
    : configPath === undefined ? undefined : parseBounds(config.bounds);
  const result = await buildPack({
    inputDir: values.input, outDir: values.out, distribution, bounds, packId, region, releaseUrl: values["release-url"],
    signing: values.sign && keyFile && keyId ? { keyId, loadKey: () => loadSigningKey(keyFile) } : undefined,
    previousManifest: values["previous-manifest"] === undefined ? undefined : await previousManifest(values["previous-manifest"]),
  });
  for (const warning of result.report.warnings) console.warn("Build warning: " + warning);
  console.log("Built " + result.manifest.distribution + " pack (" + result.report.budget.totalBytes + " bytes)");
  console.log("Pack " + result.outDir);
  console.log("Build audit " + result.auditDir);
}

function entryPath(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    // Node can resolve an extensionless CLI argument to the compiled .js file.
    try {
      return realpathSync.native(path + ".js");
    } catch {
      return resolve(path);
    }
  }
}

if (process.argv[1] && entryPath(process.argv[1]) === entryPath(fileURLToPath(import.meta.url))) {
  runCli(process.argv.slice(2)).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : "Pack build failed");
    process.exitCode = 1;
  });
}
