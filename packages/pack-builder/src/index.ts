/**
 * Public API of @evacup/pack-builder: build and sign offline area packs, and
 * run the walk-time calibration harness. Node-only (it reads and writes files).
 */
import type { BBox } from "@evacup/core";
import seaside from "@evacup/core/regions/seaside-or.json" with { type: "json" };
import { parseBounds } from "./inputs.js";

/** @deprecated Example region bounds. Supply bounds from the input region instead. */
export const SEASIDE_BOUNDS: BBox = parseBounds(seaside.bounds);

export { buildPack } from "./build.js";
export type { BuildPackOptions, BuildPackResult, PackBuildReport } from "./build.js";
export { signManifest } from "./signing.js";
export { calibrateWalkTime } from "./calibration.js";
export type { WalkTimeCalibrationInput, WalkTimeCalibrationReport } from "./calibration.js";
export { formatWalkTimeCalibration } from "./calibration-markdown.js";
