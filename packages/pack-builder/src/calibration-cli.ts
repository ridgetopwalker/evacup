/**
 * `calibrate` command: reads a built pack plus calibration inputs and writes
 * calibration.json and calibration.md to a new directory outside the pack.
 * Files are created owner-only (0700 directory, 0600 files) and never
 * overwritten. Note: the pack is read without a signature check.
 */
import { mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { parseArgs } from "node:util";
import { createPackReader } from "@evacup/core";
import { parseCalibrationDesign, parseCalibrationOracle, parseCalibrationReference } from "./calibration-input.js";
import { formatWalkTimeCalibration } from "./calibration-markdown.js";
import { calibrateWalkTime } from "./calibration.js";

export const calibrationUsage = [
  "       node packages/pack-builder/dist/cli.js calibrate --pack <dir> --design <json>",
  "       --reference <json> [--oracle <json>] --out <new-local-dir>",
].join("\n");

async function readJson(path: string): Promise<unknown> {
  const content = await readFile(path, "utf8");
  try {
    return JSON.parse(content);
  } catch {
    throw new Error("Invalid JSON in " + path);
  }
}

export async function runCalibration(args: string[]): Promise<void> {
  const { values } = parseArgs({
    args,
    options: {
      pack: { type: "string" }, design: { type: "string" }, reference: { type: "string" },
      oracle: { type: "string" }, out: { type: "string" },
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
  const reader = createPackReader({
    getBytes,
    getRange: async (path, start, end) => (await getBytes(path)).subarray(start, end),
  });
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
