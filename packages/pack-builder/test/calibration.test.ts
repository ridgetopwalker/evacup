import { generateKeyPairSync } from "node:crypto";
import { cp, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import * as core from "@evacup/core";
import { calibrateWalkTime, formatWalkTimeCalibration } from "../src/index.js";
import type { WalkTimeCalibrationInput } from "../src/index.js";
import { runCalibration } from "../src/calibration-cli.js";
import { dogamiDisclaimer } from "../src/licenses.js";
import { parseCalibrationDesign, parseCalibrationOracle, parseCalibrationReference } from "../src/calibration-input.js";
import { signManifest } from "../src/signing.js";

const fixtures = fileURLToPath(new URL("../../../fixtures/", import.meta.url));
const packDir = join(fixtures, "packs", "seaside-sample");
const inputDir = join(fixtures, "walk-time-calibration");
const json = async (path: string) => JSON.parse(await readFile(path, "utf8"));

async function fixtureInput(): Promise<WalkTimeCalibrationInput> {
  return {
    graph: await json(join(packDir, "graph.json")),
    safePoints: await json(join(packDir, "safe-points.json")),
    zones: await json(join(packDir, "zones.json")),
    design: parseCalibrationDesign(await json(join(inputDir, "design.json"))),
    reference: parseCalibrationReference(await json(join(inputDir, "reference.json"))),
    oracle: parseCalibrationOracle(await json(join(inputDir, "oracle.json"))),
  };
}

async function uphillInput(): Promise<WalkTimeCalibrationInput> {
  const { zones } = await fixtureInput();
  const start = [-123.958, 45.982] as const;
  const end = [-123.955, 45.982] as const;
  return {
    zones,
    graph: {
      nodes: [{ id: "osm-start", coordinates: start, elevationM: 10 }, { id: "osm-end", coordinates: end, elevationM: 20 }],
      edges: [{ id: "osm-bridge", from: "osm-start", to: "osm-end", lengthM: 100, modes: ["walk"], flags: ["bridge"] }],
    },
    safePoints: [{ id: "dogami-point", coordinates: end, kind: "assembly-area", sourceId: "synthetic" }],
    design: {
      seed: 1, sampleCount: 1, candidates: [{ id: "sample", coordinates: start }],
      scenarios: [{ id: "intact", closedEdgeIds: [] }, { id: "out", closedEdgeIds: ["osm-bridge"] }],
    },
    reference: {
      source: "synthetic", version: "test",
      scenarios: [
        { id: "intact", samples: [{ startId: "sample", reachable: true, etaSeconds: 120 }] },
        { id: "out", samples: [{ startId: "sample", reachable: true, etaSeconds: 150 }] },
      ],
    },
  };
}

describe("walk-time calibration", () => {
  it("selects the same starts for both paces and scenarios regardless of candidate order", async () => {
    const input = await fixtureInput();
    const report = calibrateWalkTime(input);
    const reversed = calibrateWalkTime({ ...input, design: { ...input.design, candidates: [...input.design.candidates].reverse() } });
    const ids = ["west-river", "north-west", "west-block"];
    expect(report).toEqual(reversed);
    expect(report.starts.map(({ id }) => id)).toEqual(ids);
    expect(report.scenarios.map(({ rows }) => rows.map(({ startId }) => startId))).toEqual([ids, ids]);
  });

  it("uses the core grade factor at both paces and omits stored source joins", async () => {
    const report = calibrateWalkTime(await uphillInput());
    const row = report.scenarios[0].rows[0];
    const uphillFactor = Math.exp(-0.35);
    expect(row.routes.default).toMatchObject({ status: "ok", distanceM: 100, snapDistanceM: 0 });
    expect(row.routes.default.status === "ok" && row.routes.default.etaSeconds).toBeCloseTo(100 / (1.12 * uphillFactor), 8);
    expect(row.routes.comparison.status === "ok" && row.routes.comparison.etaSeconds).toBeCloseTo(100 / (1.22 * uphillFactor), 8);
    expect(JSON.stringify(report)).not.toMatch(/osm-start|osm-end|osm-bridge|dogami-point/);
    expect(report.distribution).toBe("local-only");
  });

  it("reroutes on bridge closure and compares timed area reachability separately for each pace", async () => {
    const [intact, out] = calibrateWalkTime(await fixtureInput()).scenarios;
    const west = intact.rows[0];
    expect(west.routes.default).toMatchObject({ status: "ok", distanceM: 300 });
    expect(out.rows[0].routes.default).toMatchObject({ status: "ok", distanceM: 445 });
    expect(west.reference).toMatchObject({
      reachable: true, etaSeconds: 250, distanceM: 300,
      results: { default: { reachable: false, distanceDifferenceM: 0, destinationOffsetM: 0 }, comparison: { reachable: true } },
    });
    expect(west.reference?.results.default.etaDifferenceSeconds).toBeCloseTo(300 / 1.12 - 250, 8);
    expect(west.reference?.results.comparison.etaDifferenceSeconds).toBeCloseTo(300 / 1.22 - 250, 8);
    expect(intact.reference?.summary.default.reachability).toMatchObject({ count: 3, agreed: 2, falseUnreachable: 1 });
    expect(intact.reference?.summary.comparison.reachability.agreementRate).toBe(1);
    expect(intact.reference?.summary.default.etaDifferenceSeconds).toMatchObject({
      count: 2, mean: expect.closeTo((300 / 1.12 - 250 + 350 / 1.12 - 340) / 2, 8),
    });
    expect(out.oracle?.summary.default.reachability.falseUnreachable).toBe(1);
    expect(out.oracle?.summary.comparison.reachability.falseUnreachable).toBe(0);
  });

  it("records unreachable results without inventing times, and leaves absent comparisons unscored", async () => {
    const report = calibrateWalkTime(await uphillInput());
    const closed = report.scenarios[1];
    expect(closed.rows[0].routes).toEqual({
      default: { status: "unreachable", snapDistanceM: 0 }, comparison: { status: "unreachable", snapDistanceM: 0 },
    });
    expect(closed.reference?.summary.default).toMatchObject({
      reachability: { count: 1, agreed: 0, falseUnreachable: 1 }, etaDifferenceSeconds: { count: 0 },
    });
    expect(closed.oracle).toBeUndefined();
    const fixture = calibrateWalkTime(await fixtureInput());
    expect(fixture.scenarios[0].rows[1].oracle).toBeUndefined();
    expect(fixture.scenarios[0].oracle?.summary.default.reachability).toMatchObject({ count: 2, agreed: 1, falseReachable: 1 });
  });

  it("requires agreement across real-source inputs before recommending a review of the faster pace", async () => {
    const input = await uphillInput();
    expect(calibrateWalkTime(input).recommendation).toMatch(/^Retain 1.12/);
    const etaSeconds = 100 / (1.22 * Math.exp(-0.35));
    const samples = [{ startId: "sample", etaSeconds }];
    const scenarios = [{ id: "intact", samples }];
    const reference = { source: "dogami-o-15-02", version: "test", scenarios } as const;
    const oracle = { engine: "graphhopper", version: "test", synthetic: false, scenarios } as const;
    const candidate = calibrateWalkTime({ ...input, reference, oracle });
    expect(candidate.recommendation).toMatch(/^Consider 1.22 m\/s with the current grade factor for independent review/);
    expect(candidate.dogami).toMatchObject({ license: "License metadata unavailable", attribution: expect.stringContaining("O-15-02") });
    expect(formatWalkTimeCalibration(candidate)).toContain("not affiliated with or endorsed by DOGAMI");
    const regressions = [{ id: "intact", timeLimitSeconds: 120, samples: [{ startId: "sample", reachable: false, etaSeconds }] }];
    expect(calibrateWalkTime({ ...input, reference: { ...reference, scenarios: regressions }, oracle }).recommendation)
      .toMatch(/^Retain 1.12/);
  });

  it("uses the configured regional dataset and oracle names in advisory text", async () => {
    const input = await uphillInput();
    const reference = parseCalibrationReference({ ...input.reference, source: "regional", name: "Beacon Harbor evacuation study" });
    const oracle = parseCalibrationOracle({
      ...input.reference, engine: "valhalla", name: "Beacon Harbor walking oracle", synthetic: true,
    });
    const report = calibrateWalkTime({ ...input, reference, oracle });
    expect(report.recommendation).toContain("Beacon Harbor evacuation study and an independent Beacon Harbor walking oracle run");
    expect(formatWalkTimeCalibration(report)).toContain("Oracle Beacon Harbor walking oracle");
  });

  it("excludes an outside-hazard feature with a local tag from calibration starts", async () => {
    const input = await uphillInput();
    const zones = { zones: input.zones.zones.map((zone) => ({ ...zone, outsideHazard: true })) };
    expect(() => calibrateWalkTime({ ...input, zones })).toThrow(/no Local tsunami evacuation zone/);
  });

  it("reports the DOGAMI reference route terms from the pack's source attribution", async () => {
    const input = await uphillInput();
    const routes = { license: "Synthetic O-15-02 source terms", licenseUrl: "https://example.invalid/route-terms",
      attribution: "Synthetic O-15-02 evacuation routes", disclaimer: dogamiDisclaimer };
    const report = calibrateWalkTime({
      ...input, reference: { ...input.reference, source: "dogami-o-15-02" },
      pack: { packId: "test-region", builtAt: "2026-12-04T00:00:00Z", attribution: [
        { id: "routes", files: ["routes.json"], ...routes },
      ] },
    });
    expect(report.dogami).toEqual(routes);
    expect(formatWalkTimeCalibration(report)).toContain(routes.licenseUrl);
  });

  it("advises an official regional dataset for a synthetic reference even when reference.name is set (A13)", async () => {
    const input = await uphillInput();
    const report = calibrateWalkTime({
      ...input,
      reference: { ...input.reference, source: "synthetic", name: "Named Synthetic Run" },
    });
    expect(report.recommendation).toContain("an official regional dataset");
    expect(report.recommendation).not.toContain("Named Synthetic Run");
  });

  it("rejects out-of-zone starts, mismatched comparison keys and unknown closure IDs", async () => {
    const input = await uphillInput();
    expect(() => calibrateWalkTime({
      ...input, design: { ...input.design, candidates: [{ id: "sample", coordinates: [0, 0] }] },
    })).toThrow(/outside the Local zone/);
    expect(() => calibrateWalkTime({
      ...input, reference: { ...input.reference, scenarios: [{ id: "intact", samples: [{ startId: "typo", reachable: false }] }] },
    })).toThrow(/Unknown reference start/);
    expect(() => calibrateWalkTime({
      ...input, design: { ...input.design, scenarios: [{ id: "intact", closedEdgeIds: ["typo"] }, input.design.scenarios[1]] },
    })).toThrow(/Unknown closed edge/);
  });

  it("requires an explicit time cutoff for a modeled reachable area", async () => {
    const input = await fixtureInput();
    const [first] = input.reference.scenarios;
    expect(() => parseCalibrationReference({ ...input.reference, scenarios: [{ ...first, timeLimitSeconds: undefined }] }))
      .toThrow(/timeLimitSeconds for reachableArea/);
  });

  it("requires a trusted signature by default and rejects signed metadata changes", async () => {
    const directory = await mkdtemp(join(tmpdir(), "evacup-calibration-signature-"));
    const localPack = join(directory, "pack");
    const args = ["--pack", localPack, "--design", join(inputDir, "design.json"), "--reference", join(inputDir, "reference.json")];
    try {
      await cp(packDir, localPack, { recursive: true });
      await expect.soft(runCalibration([...args, "--out", join(directory, "unsigned")])).rejects.toMatchObject({ reason: "unsigned" });
      const { publicKey, privateKey } = generateKeyPairSync("ed25519");
      const manifestPath = join(localPack, "manifest.json");
      const original = await json(manifestPath);
      const signed = signManifest(original, "calibration-test", privateKey);
      const trusted = await core.loadTrustedPackKeys([{
        keyId: signed.signature.keyId, algorithm: "Ed25519", createdAt: original.builtAt,
        publicKeySpkiBase64: publicKey.export({ type: "spki", format: "der" }).toString("base64"),
        purpose: "Calibration test pack",
      }]);
      await writeFile(manifestPath, JSON.stringify(signed));
      await expect.soft(runCalibration([...args, "--out", join(directory, "untrusted")])).rejects.toMatchObject({ reason: "invalid" });
      const loadKeys = vi.spyOn(core, "loadTrustedPackKeys").mockResolvedValue(trusted);
      try {
        await expect(runCalibration([...args, "--out", join(directory, "trusted")])).resolves.toBeUndefined();
        await writeFile(manifestPath, JSON.stringify({ ...signed, region: "Modified test region" }));
        await expect(runCalibration([...args, "--out", join(directory, "tampered")])).rejects.toMatchObject({ reason: "invalid" });
      } finally {
        loadKeys.mockRestore();
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("announces the unsigned override, writes both reports outside the pack and preserves pack files", async () => {
    const workDir = await mkdtemp(join(tmpdir(), "evacup-calibration-"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const snapshotPack = async () => Promise.all((await readdir(packDir)).sort().map((file) => readFile(join(packDir, file))));
      const originals = await snapshotPack();
      const outDir = join(workDir, "reports");
      const args = [
        "--pack", packDir, "--design", join(inputDir, "design.json"), "--reference", join(inputDir, "reference.json"),
        "--oracle", join(inputDir, "oracle.json"), "--allow-unsigned",
      ];
      await runCalibration([...args, "--out", outDir]);
      expect(warn).toHaveBeenCalledWith("Pack signature verification skipped (--allow-unsigned).");
      const report = await json(join(outDir, "calibration.json"));
      expect(report.pack.packId).toBe("seaside-sample");
      expect(report.oracle.engine).toBe("valhalla");
      expect(await readFile(join(outDir, "calibration.md"), "utf8")).toBe(formatWalkTimeCalibration(report));
      expect(await readFile(join(outDir, "calibration.md"), "utf8")).toContain("ETA difference (s)");
      await expect(runCalibration([...args, "--out", outDir])).rejects.toThrow(/EEXIST/);
      const alias = join(workDir, "pack-alias");
      await symlink(packDir, alias);
      await expect(runCalibration([...args, "--out", join(alias, "reports")])).rejects.toThrow(/outside the pack/);
      expect(await snapshotPack()).toEqual(originals);
    } finally {
      warn.mockRestore();
      await rm(workDir, { recursive: true, force: true });
    }
  });
});
