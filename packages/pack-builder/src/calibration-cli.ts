/**
 * `calibrate` command: reads a built pack plus calibration inputs and writes
 * calibration.json and calibration.md to a new directory outside the pack.
 * Files are created owner-only (0700 directory, 0600 files) and never
 * overwritten. The pack signature is verified against the bundled trusted keys by default.
 */
import { mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { parseArgs } from "node:util";
import { createEd25519Verifier, createPackReader, loadTrustedPackKeys } from "@evacup/core";
import { parseCalibrationDesign, parseCalibrationOracle, parseCalibrationReference } from "./calibration-input.js";
import { formatWalkTimeCalibration } from "./calibration-markdown.js";
import { calibrateWalkTime } from "./calibration.js";
import { readJson } from "./read-json.js";

export const calibrationUsage = [
  "       node packages/pack-builder/dist/cli.js calibrate --pack <dir> --design <json>",
  "       --reference <json> [--oracle <json>] [--allow-unsigned] --out <new-local-dir>",
].join("\n");

export async function runCalibration(args: string[]): Promise<void> {
  const { values } = parseArgs({
    args,
    options: {
      pack: { type: "string" }, design: { type: "string" }, reference: { type: "string" },
      oracle: { type: "string" }, out: { type: "string" }, "allow-unsigned": { type: "boolean" },
    },
  });
  if (!values.pack || !values.design || !values.reference || !values.out) {
    throw new Error("Usage:\n" + calibrationUsage);
  }
  const packDir = await realpath(values.pack);
  const outputPath = resolve(values.out);
  const outDir = join(await realpath(dirname(outputPath)), basename(outputPath));
  // Refuse an output directory inside the pack, which would change the pack's files.
  const fromPack = relative(packDir, outDir);
  if (fromPack !== ".." && !fromPack.startsWith(".." + sep) && !isAbsolute(fromPack)) {
    throw new Error("Calibration output must be outside the pack");
  }
  const getBytes = (path: string) => readFile(join(packDir, path));
  const skipSignature = values["allow-unsigned"] === true;
  if (skipSignature) console.warn("Pack signature verification skipped (--allow-unsigned).");
  const verifySignature = skipSignature ? undefined : createEd25519Verifier(await loadTrustedPackKeys());
  const reader = createPackReader({
    getBytes,
    getRange: async (path, start, end) => (await getBytes(path)).subarray(start, end),
  }, { verifySignature });
  const [pack, graph, safePoints, zones, design, reference, oracle] = await Promise.all([
    reader.readManifest(), reader.loadGraph(), reader.loadSafePoints(), reader.loadZones(),
    readJson(values.design).then(parseCalibrationDesign),
    readJson(values.reference).then(parseCalibrationReference),
    values.oracle === undefined ? undefined : readJson(values.oracle).then(parseCalibrationOracle),
  ]);
  const report = calibrateWalkTime({ pack, graph, safePoints, zones, design, reference, oracle });
  const json = JSON.stringify(report, null, 2) + "\n";
  const markdown = formatWalkTimeCalibration(report);
  await mkdir(outDir, { mode: 0o700 });
  try {
    await writeFile(join(outDir, "calibration.json"), json, { flag: "wx", mode: 0o600 });
    await writeFile(join(outDir, "calibration.md"), markdown, { flag: "wx", mode: 0o600 });
  } catch (error) {
    await rm(outDir, { recursive: true, force: true });
    throw error;
  }
  console.log("Local calibration reports " + outDir);
}
