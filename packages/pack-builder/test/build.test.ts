import { createHash, generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";
import { copyFile, cp, mkdir, mkdtemp, readFile, readdir, rename, rm, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createEd25519Verifier, createPackReader, loadTrustedPackKeys, PACK_BUDGET_BYTES, resolvePointSourceProfile } from "@evacup/core";
import type { BBox, PackManifest, PackRollbackStore, PackSource, TrustedPackKey } from "@evacup/core";
import { createCoreAdapter } from "../../../apps/web/src/adapter/coreAdapter.js";
import { memoryStore } from "../../../apps/web/src/adapter/storage.js";
import * as conversion from "../src/convert.js";
import { buildPack } from "../src/index.js";
import { legacyGlyphPaths, loadInputs } from "../src/inputs.js";

const fixture = fileURLToPath(new URL("../../../fixtures/pack-builder/", import.meta.url));
const FIXTURE_BOUNDS: BBox = (JSON.parse(readFileSync(join(fixture, "sources.json"), "utf8")) as { bounds: BBox }).bounds;
const pmtilesFixture = join(fixture, "pmtiles-metadata");
const builtAt = "2026-12-03T00:00:00Z";
const later = "2026-12-04T00:00:00Z";
const packVersion = "synthetic-2026-12-03";
const releaseUrl = "https://example.invalid/packs/" + packVersion;
const seasideGoldenInput = process.env.EVACUP_SEASIDE_GOLDEN_INPUT;
let directory: string;
let inputDir: string;
let outDir: string;

async function json(path: string) {
  return JSON.parse(await readFile(path, "utf8"));
}

async function editInput(path: string, update: (data: any) => void) {
  const full = join(inputDir, path);
  const data = await json(full);
  update(data);
  await writeFile(full, JSON.stringify(data));
}

function source(path: string, replaceManifest?: PackManifest): PackSource {
  return {
    async getBytes(file) {
      if (file === "manifest.json" && replaceManifest) return new TextEncoder().encode(JSON.stringify(replaceManifest));
      return readFile(join(path, file));
    },
    async getRange(file, start, end) {
      return (await this.getBytes(file)).slice(start, end);
    },
  };
}

function ephemeralSigner(keyId = "synthetic-test-signer") {
  const keys = generateKeyPairSync("ed25519");
  const entry: TrustedPackKey = {
    keyId, algorithm: "Ed25519", publicKeySpkiBase64: keys.publicKey.export({ type: "spki", format: "der" }).toString("base64"),
    createdAt: builtAt, purpose: "Synthetic test pack only",
  };
  return { entry, signing: { keyId, loadKey: () => keys.privateKey } };
}

function memoryRollbackStore(storage: Map<string, string>): PackRollbackStore {
  return {
    async getMinimumBuiltAt(packId) {
      return storage.get(packId);
    },
    async acceptBuiltAt(packId, candidate) {
      const current = storage.get(packId);
      if (current && Date.parse(current) > Date.parse(candidate)) return false;
      storage.set(packId, candidate);
      return true;
    },
  };
}

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "evacup-pack-test-"));
  inputDir = join(directory, "input");
  outDir = join(directory, "pack");
  await cp(fixture, inputDir, { recursive: true });
});

afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

describe("synthetic pack builds", () => {
  it("reproduces the deterministic synthetic manifest byte for byte after the A6 basemap rename", async () => {
    await buildPack({ inputDir, outDir, builtAt, distribution: "local" });
    const bytes = await readFile(join(outDir, "manifest.json"));
    expect(createHash("sha256").update(bytes).digest("hex"))
      .toBe("4061518a68cad7b4dd0ff7918d3e6acea5aa2f6382729dbfde0da7f382c8c806");
  });

  it("reports assembly snap distances above the default or configured threshold only in the audit", async () => {
    await editInput("safe-points.geojson", ({ features }) => {
      features[0].geometry.coordinates[1] += 99 / 111195;
      features[1].geometry.coordinates[1] += 101 / 111195;
    });
    const { report, auditDir, manifest } = await buildPack({ inputDir, outDir, builtAt });
    expect(report.warnings).toEqual([expect.stringMatching(/assembly-island \(assembly-area\) is 101\.0 m.*threshold: 100 m/)]);
    expect((await json(join(auditDir, "build-report.json"))).warnings).toEqual(report.warnings);
    expect(manifest).not.toHaveProperty("warnings");
    await editInput("sources.json", (data) => { data.assemblySnapWarningDistanceM = 200; });
    const overridden = await buildPack({ inputDir, outDir: join(directory, "override"), builtAt });
    expect(overridden.report.warnings).toEqual([]);
    expect(overridden.manifest).toEqual(manifest);
    await editInput("sources.json", (data) => { data.assemblySnapWarningDistanceM = "100"; });
    await expect(buildPack({ inputDir, outDir: join(directory, "invalid-threshold"), builtAt }))
      .rejects.toThrow(/assemblySnapWarningDistanceM.*positive finite number/);
  });

  it("builds public packs with nine fallback zone probes and an audit warning", async ({ onTestFinished }) => {
    const verify = vi.spyOn(conversion, "verifyZoneClassification");
    onTestFinished(() => { verify.mockRestore(); });
    await editInput("sources.json", (data) => { delete data.zoneTestPoints; });
    const { manifest, report, auditDir } = await buildPack({ inputDir, outDir, builtAt, distribution: "public" });
    const [west, south, east, north] = FIXTURE_BOUNDS;
    const xs = [0.1, 0.5, 0.9].map((fraction) => west + (east - west) * fraction);
    const ys = [0.1, 0.5, 0.9].map((fraction) => south + (north - south) * fraction);
    expect(verify.mock.calls.map(([, , points]) => points)).toEqual([xs.flatMap((x) => ys.map((y) => [x, y]))]);
    expect(manifest.distribution).toBe("public");
    expect(report.warnings).toEqual([expect.stringMatching(/zoneTestPoints.*9 bbox grid points/)]);
    expect((await json(join(auditDir, "build-report.json"))).warnings).toEqual(report.warnings);
  });

  it("uses configured public zone probes without a fallback warning", async ({ onTestFinished }) => {
    const verify = vi.spyOn(conversion, "verifyZoneClassification");
    onTestFinished(() => { verify.mockRestore(); });
    const { zoneTestPoints } = await json(join(inputDir, "sources.json"));
    const { manifest, report } = await buildPack({ inputDir, outDir, builtAt, distribution: "public" });
    expect(verify.mock.calls.map(([, , points]) => points)).toEqual([zoneTestPoints]);
    expect(manifest.distribution).toBe("public");
    expect(report.warnings).toEqual([]);
  });

  it("counts degenerate routing segments, retains other edges and rejects invalid coordinates", async () => {
    await editInput("ways.geojson", ({ features }) => {
      const way = features.find(({ id }: { id: string }) => id === "hill-stairs");
      const [end] = way.geometry.coordinates.slice(-1);
      way.geometry.coordinates.push(end, end);
      way.properties.nodeIds.push("hill", "hill");
      const bridge = features.find(({ id }: { id: string }) => id === "creek-bridge");
      bridge.geometry.coordinates.splice(1, 0, [-123.94, 45.99], [-123.94, 45.99]);
      bridge.properties.nodeIds.splice(1, 0, "bridge-midpoint", "bridge-midpoint");
      features.push({
        type: "Feature", id: "only-degenerate", properties: { tags: { highway: "path" }, nodeIds: ["same", "same"] },
        geometry: { type: "LineString", coordinates: [[-123.91, 46.01], [-123.91, 46.01]] },
      });
    });
    const { report, auditDir } = await buildPack({ inputDir, outDir, builtAt });
    expect(report.warnings).toEqual(["Skipped degenerate routing segments in ways.geojson: 4."]);
    expect(report.counts).toMatchObject({ graphNodes: 8, graphEdges: 12 });
    const inventory = await json(join(outDir, "safety-inventory.json"));
    expect(inventory.layers.flatMap(({ exclusions }: any) => exclusions)).toContainEqual({
      featureId: "only-degenerate", reason: "All intersecting routing segments are degenerate",
    });
    expect((await json(join(auditDir, "build-report.json"))).warnings).toEqual(report.warnings);
    const ways = (await loadInputs(inputDir)).artifacts.find(({ path }) => path === "ways.geojson")!;
    const alias = conversion.convertGraph({ ...ways, data: { type: "FeatureCollection", features: [{
      type: "Feature", id: "longitude-alias", properties: { tags: { highway: "path" }, nodeIds: ["west", "east"] },
      geometry: { type: "LineString", coordinates: [[-180, 0], [180, 0]] },
    }] } }, [-180, -1, 180, 1], () => { throw new Error("Unexpected elevation sample"); });
    expect(alias).toMatchObject({ skippedDegenerateSegments: 1, output: { nodes: [], edges: [] } });
    const path = join(inputDir, "ways.geojson");
    await writeFile(path, (await readFile(path, "utf8")).replace("-123.889,45.998]", "1e400,45.998]"));
    await expect(buildPack({ inputDir, outDir: join(directory, "invalid-geometry"), builtAt }))
      .rejects.toThrow(/Invalid WGS84 line coordinates/);
  });

  it("rejects a routing segment with conflicting coordinates for the same OSM node ID", async () => {
    await editInput("ways.geojson", ({ features }) => {
      features.push({
        type: "Feature", id: "conflicting-node", properties: { tags: { highway: "path" }, nodeIds: ["same", "same"] },
        geometry: { type: "LineString", coordinates: [[-123.91, 46.01], [-123.91, 46.02]] },
      });
    });
    await expect(buildPack({ inputDir, outDir, builtAt }))
      .rejects.toThrow(/ways.geojson feature conflicting-node: OSM node ID has conflicting coordinates/);
  });

  it("counts repeated routing positions only on ways with supported travel modes", async () => {
    await editInput("ways.geojson", ({ features }) => {
      features.push({
        type: "Feature", id: "excluded-way", properties: { tags: { highway: "path", access: "no" }, nodeIds: ["a", "a", "b"] },
        geometry: { type: "LineString", coordinates: [[-123.91, 46.01], [-123.91, 46.01], [-123.91, 46.02]] },
      });
    });
    const { report } = await buildPack({ inputDir, outDir, builtAt });
    expect(report.warnings).toEqual([]);
  });

  it("marks named fords as water on both directions and respects negative tags", async () => {
    await editInput("ways.geojson", ({ features }) => {
      const values = ["stepping_stones", "stream", "no", false, 0];
      const ids = ["shore-road", "creek-bridge", "east-drive", "hill-stairs", "island-trail"];
      ids.forEach((id, index) => { features.find((way: any) => way.id === id).properties.tags.ford = values[index]; });
    });
    await buildPack({ inputDir, outDir, builtAt });
    const { edges } = await createPackReader(source(outDir)).loadGraph();
    expect(edges.filter(({ flags }) => flags.includes("water")).map(({ id }) => id)).toEqual([
      "shore-road/0/0/f", "shore-road/0/0/r", "creek-bridge/0/0/f", "creek-bridge/0/0/r",
    ]);
  });

  it("keeps name and ref on both directed edges and leaves untagged ways unnamed", async () => {
    await editInput("ways.geojson", (data) => {
      Object.assign(data.features.find(({ id }: { id: string }) => id === "creek-bridge").properties.tags,
        { name: "Bridge Street", ref: "R 7" });
      const tags = data.features.find(({ id }: { id: string }) => id === "hill-stairs").properties.tags;
      delete tags.name;
      delete tags.ref;
    });
    await buildPack({ inputDir, outDir, builtAt });
    const graph = await createPackReader(source(outDir)).loadGraph();
    const tagged = graph.edges.filter(({ wayId }) => wayId === "creek-bridge");
    expect(tagged).toMatchObject([{ id: expect.stringMatching(/\/f$/), name: "Bridge Street", ref: "R 7" },
      { id: expect.stringMatching(/\/r$/), name: "Bridge Street", ref: "R 7" }]);
    const unnamed = graph.edges.filter(({ wayId }) => wayId === "hill-stairs");
    expect(unnamed).toHaveLength(2);
    for (const edge of unnamed) {
      expect(edge).not.toHaveProperty("name");
      expect(edge).not.toHaveProperty("ref");
    }
  });

  it("counts both signed Latin glyph ranges and their notice in the budget and trims them together", async () => {
    await mkdir(join(inputDir, "glyphs", "EvacUpSans-Regular"), { recursive: true });
    await editInput("sources.json", (data) => {
      for (const [index, path] of legacyGlyphPaths.entries()) {
        data.inputs[path] = {
          ...data.inputs["topo.pmtiles"], id: "synthetic-font-" + index, origin: "other", license: "OFL-1.1",
          attribution: "Synthetic font fixture", layers: undefined, licenseUrl: undefined,
        };
      }
    });
    for (const path of legacyGlyphPaths) await writeFile(join(inputDir, path), new Uint8Array([1, 2, 3]));
    const { entry, signing } = ephemeralSigner();
    const { manifest, report } = await buildPack({ inputDir, outDir, builtAt, signing });
    const reader = createPackReader(source(outDir), { verifySignature: createEd25519Verifier(await loadTrustedPackKeys([entry])) });
    await expect(reader.verifyFiles(await reader.readManifest())).resolves.toEqual({ ok: true });
    for (const path of legacyGlyphPaths) {
      expect(manifest.files.find((file) => file.path === path)).toMatchObject({
        bytes: 3, class: "H", license: "OFL-1.1", attribution: "Synthetic font fixture",
      });
    }
    expect(report.budget).toMatchObject({ limitBytes: 27_640_539, ok: true });
    expect(report.budget.totalBytes).toBe((await readFile(join(outDir, "manifest.json"))).length
      + manifest.files.reduce((bytes, file) => bytes + file.bytes, 0));

    await truncate(join(inputDir, legacyGlyphPaths[0]), PACK_BUDGET_BYTES);
    const trimmed = await buildPack({ inputDir, outDir: join(directory, "trimmed-glyphs"), builtAt, signing });
    expect(trimmed.report.trimmed.map(({ path }) => path)).toEqual(legacyGlyphPaths);
    expect(trimmed.report.budget.totalBytes).toBeLessThanOrEqual(PACK_BUDGET_BYTES);
    expect(trimmed.manifest.files.some(({ path }) => path.startsWith("glyphs/"))).toBe(false);
  });

  it("ships the complete Noto Latin set, light sprite and third-party notices with signed licenses", async () => {
    const glyphs = [
      "glyphs/Noto Sans Regular/0-255.pbf", "glyphs/Noto Sans Regular/256-511.pbf",
      "glyphs/Noto Sans Medium/0-255.pbf", "glyphs/Noto Sans Medium/256-511.pbf",
      "glyphs/Noto Sans Italic/0-255.pbf", "glyphs/Noto Sans Italic/256-511.pbf",
      "glyphs/OFL.txt",
    ];
    const sprites = ["sprites/light.json", "sprites/light.png", "sprites/light@2x.json", "sprites/light@2x.png"];
    const sources = await json(join(inputDir, "sources.json"));
    sources.protomapsStyleVersion = "9.8.7";
    const notices = await readFile(new URL("../../../THIRD-PARTY-NOTICES", import.meta.url));
    for (const [paths, license] of [[glyphs, "OFL-1.1"], [sprites, "MIT AND Apache-2.0"]] as const) {
      for (const path of paths) {
        sources.inputs[path] = {
          ...sources.inputs["topo.pmtiles"], id: path, origin: "other", license,
          attribution: "Synthetic map asset fixture", layers: undefined, licenseUrl: undefined,
        };
        await mkdir(dirname(join(inputDir, path)), { recursive: true });
        if (path.startsWith("sprites/")) {
          const asset = new URL("../assets/" + path, import.meta.url);
          await copyFile(asset, join(inputDir, path));
        } else {
          await writeFile(join(inputDir, path), "asset fixture");
        }
      }
    }
    const sourcesPath = join(inputDir, "sources.json");
    await writeFile(sourcesPath, JSON.stringify(sources));
    const { entry, signing } = ephemeralSigner();
    const { manifest } = await buildPack({ inputDir, outDir, builtAt, signing });
    const workspaceRoot = join(directory, "other-workspace");
    await mkdir(workspaceRoot);
    const licenseBuild = { inputDir, outDir: join(directory, "other-pack"), builtAt, workspaceRoot };
    await expect.soft(buildPack(licenseBuild)).rejects.toThrow(/required license file.*THIRD-PARTY-NOTICES/);
    await writeFile(join(workspaceRoot, "THIRD-PARTY-NOTICES"), notices);
    await expect.soft(buildPack({ ...licenseBuild, outDir: join(directory, "missing-license") }))
      .rejects.toThrow(/required license file.*[/\\]LICENSE/);
    const reader = createPackReader(source(outDir), { verifySignature: createEd25519Verifier(await loadTrustedPackKeys([entry])) });
    await expect(reader.verifyFiles(await reader.readManifest())).resolves.toEqual({ ok: true });
    const glyphFiles = manifest.files.filter(({ path }) => path.startsWith("glyphs/"));
    expect(glyphFiles.map(({ path }) => path)).toEqual(glyphs);
    expect(glyphFiles.every(({ license, licenseUrl }) => license === "OFL-1.1"
      && licenseUrl === "https://openfontlicense.org/")).toBe(true);
    const spriteFiles = manifest.files.filter(({ path }) => path.startsWith("sprites/"));
    expect(spriteFiles.map(({ path }) => path)).toEqual(sprites);
    expect(spriteFiles.every(({ license }) => license === "MIT AND Apache-2.0")).toBe(true);
    for (const [path, pixelRatio] of [[sprites[0], 1], [sprites[2], 2]] as const) {
      const index = await json(join(outDir, path));
      for (const [offset, width] of [19, 24, 33, 38, 45].entries()) {
        const length = offset + 1;
        expect(index[`US:S-${length}char`]).toMatchObject({
          pixelRatio, width: width * pixelRatio, height: 18 * pixelRatio,
          content: [4, 3, width - 4, 15].map((coordinate) => coordinate * pixelRatio),
        });
        expect(index[`US:I-${length}char`]).toMatchObject({ pixelRatio });
        expect(index[`generic_shield-${length}char`]).toMatchObject({ pixelRatio });
      }
      expect(index.school).toMatchObject({ pixelRatio, width: 19 * pixelRatio, height: 19 * pixelRatio });
      for (const id of ["hospital", "fire", "police"]) {
        expect(index[id]).toMatchObject({ pixelRatio, width: 17 * pixelRatio, height: 17 * pixelRatio });
      }
    }
    const noticePath = "THIRD-PARTY-NOTICES";
    expect(await readFile(join(outDir, noticePath))).toEqual(notices);
    expect(notices.toString()).toMatch(/white "H" on a muted blue square\. Never use a red cross/);
    expect(notices.toString()).toMatch(/\n$/);
    expect(await readFile(join(outDir, "LICENSE"))).toEqual(await readFile(new URL("../../../LICENSE", import.meta.url)));
    const noticeLicense = "Apache-2.0 AND BSD-3-Clause AND MIT AND ODbL-1.0 AND OFL-1.1";
    expect(manifest.files).toContainEqual(expect.objectContaining({
      path: noticePath, sourceId: "third-party-notices", license: noticeLicense,
    }));
    expect(manifest.attribution?.filter(({ files }) => files.includes(noticePath))).toEqual([
      expect.objectContaining({ id: "third-party-notices", license: noticeLicense, files: [noticePath] }),
    ]);
    expect(manifest.sources).toContainEqual(expect.objectContaining({
      id: "protomaps-style", license: "BSD-3-Clause", version: "9.8.7",
    }));
    expect(manifest.attribution).toContainEqual(expect.objectContaining({
      id: "protomaps-style", license: "BSD-3-Clause", files: [], upstream: "@protomaps/basemaps light style 9.8.7",
    }));

    const incomplete = join(directory, "incomplete");
    await editInput(sprites[2], (data) => { delete data.hospital; });
    await expect(buildPack({ inputDir, outDir: incomplete })).rejects.toThrow(/light@2x.json requires a valid hospital entry/);
    await copyFile(new URL("../assets/" + sprites[2], import.meta.url), join(inputDir, sprites[2]));
    await editInput("sources.json", (data) => { data.inputs[sprites[0]].license = "MIT"; });
    await expect(buildPack({ inputDir, outDir: incomplete })).rejects.toThrow(/requires an MIT AND Apache-2.0 source/);
    await writeFile(sourcesPath, JSON.stringify(sources));

    await editInput("sources.json", (data) => { delete data.inputs["glyphs/OFL.txt"]; });
    await expect(buildPack({ inputDir, outDir: incomplete })).rejects.toThrow(/both Latin ranges.*font license/);
    await editInput("sources.json", (data) => {
      data.inputs["glyphs/OFL.txt"] = sources.inputs["glyphs/OFL.txt"];
      delete data.inputs["sprites/light@2x.png"];
    });
    await expect(buildPack({ inputDir, outDir: incomplete })).rejects.toThrow(/JSON and PNG at both 1x and 2x/);

    await writeFile(sourcesPath, JSON.stringify(sources));
    await truncate(join(inputDir, sprites[3]), PACK_BUDGET_BYTES);
    const trimmed = await buildPack({ inputDir, outDir: join(directory, "trimmed-sprite"), builtAt });
    expect(trimmed.report.trimmed.map(({ path }) => path)).toEqual(sprites);
    expect(trimmed.manifest.files.some(({ path }) => path.startsWith("sprites/"))).toBe(false);
    expect(trimmed.manifest.files).toContainEqual(expect.objectContaining({ path: "THIRD-PARTY-NOTICES" }));
  });

  it("clips and converts all safety layers, audits all source IDs, and measures all download bytes", async () => {
    const { manifest, report, auditDir } = await buildPack({ inputDir, outDir, builtAt });
    expect(manifest).toMatchObject({ schemaVersion: 2, distribution: "public", bounds: FIXTURE_BOUNDS, builtAt });
    expect(report).toMatchObject({
      counts: { zones: 3, safePoints: 2, graphNodes: 7, graphEdges: 10 },
      invariants: { ok: true }, budget: { ok: true, limitBytes: PACK_BUDGET_BYTES },
    });
    expect(await readdir(outDir)).toEqual([...manifest.files.map(({ path }) => path), "manifest.json"].sort());
    const reader = createPackReader(source(outDir));
    await expect(reader.verifyFiles(await reader.readManifest())).resolves.toEqual({ ok: true });
    const graph = await reader.loadGraph();
    expect(graph.nodes.find(({ coordinates }) => coordinates[0] === FIXTURE_BOUNDS[0])).toBeDefined();
    expect(graph.nodes.every(({ elevationM }) => Number.isFinite(elevationM))).toBe(true);
    expect(graph.nodes.find(({ id }) => id === "osm-node:shore")?.elevationM).toBeCloseTo(8.4);
    expect(graph.edges.filter(({ flags }) => flags.includes("bridge")).map(({ wayId }) => wayId))
      .toEqual(["creek-bridge", "creek-bridge", "hill-stairs", "hill-stairs"]);
    expect(graph.edges.find(({ id }) => id === "east-drive/0/0/r")?.modes).toEqual(["walk"]);
    const zones = await reader.loadZones();
    expect(zones.zones.find(({ id }) => id === "local-synthetic")?.geometry.coordinates[0])
      .toContainEqual([FIXTURE_BOUNDS[0], 45.97]);
    expect(zones.zones.some(({ outsideHazard }) => outsideHazard)).toBe(true);
    await expect(reader.loadSafePoints()).resolves.toMatchObject([{ id: "assembly-east" }, { id: "assembly-island" }]);
    const inventory = await json(join(outDir, "safety-inventory.json"));
    expect(inventory.layers.find(({ sourceId }: { sourceId: string }) => sourceId === "synthetic-assembly"))
      .toMatchObject({ officialSafePoints: [
        { safePointId: "assembly-east" },
        { safePointId: "assembly-island", unreachableReason: expect.stringMatching(/No open directed/) },
        { safePointId: "planned-ves", unreachableReason: expect.stringMatching(/official confirmation/) },
      ] });
    const audit = await json(join(auditDir, "source-manifest.json"));
    expect(audit.sources[0].features).toContainEqual({ id: "outside-bbox-synthetic", intersects: false, status: "outside bbox" });
    expect(audit.sources[2].features).toContainEqual({
      id: "excluded-walkway", intersects: true, status: "No supported walk or drive access in the source tags",
    });
    const zoneBytes = await readFile(join(inputDir, "zones.geojson"));
    expect(manifest.sources[0]).toMatchObject({
      retrievedAt: builtAt,
      input: { bytes: zoneBytes.length, sha256: createHash("sha256").update(zoneBytes).digest("hex"),
        archivePath: "fixtures/pack-builder/zones.geojson", pinnedUrl: expect.stringContaining("/2026-12-03/") },
    });
    expect(report.budget.totalBytes).toBe((await readFile(join(outDir, "manifest.json"))).length
      + manifest.files.reduce((bytes, file) => bytes + file.bytes, 0));
    expect(await readFile(join(outDir, "basemap.pmtiles"))).toEqual(await readFile(join(inputDir, "basemap.pmtiles")));
  });

  it("uses caller-supplied pack identity, bbox and release URL and can compare a prior build", async () => {
    const { manifest } = await buildPack({ inputDir, outDir, builtAt });
    const bounds = [-123.98, 45.96, -123.885, 46.02] as const;
    const nextRelease = "https://example.invalid/packs/v2";
    await editInput("sources.json", (data) => {
      Object.assign(data, { packId: "regional-fixture", region: "Synthetic region", packVersion: "v2" });
    });
    const next = await buildPack({ inputDir, outDir: join(directory, "next"), bounds, builtAt: later,
      previousManifest: manifest, releaseUrl: nextRelease });
    expect(next.manifest).toMatchObject({ packId: "regional-fixture", region: "Synthetic region", packVersion: "v2", bounds });
    expect(next.manifest.files.find(({ path }) => path === "graph.json")?.offer)
      .toContain(`pack version v2 at ${nextRelease}`);
    expect(next.report.counts.safePoints).toBe(1);
    expect(next.report.previousBuild?.changed).toContainEqual(expect.objectContaining({ path: "safe-points.json" }));
  });

  it("builds the second region using its config and a generic basemap", async () => {
    const harbor = await json(fileURLToPath(new URL("../../../fixtures/regions/synthetic-harbor-ca.json", import.meta.url)));
    const longitudeOffset = harbor.bounds[0] - FIXTURE_BOUNDS[0];
    const latitudeOffset = harbor.bounds[1] - FIXTURE_BOUNDS[1];
    function relocate(coordinates: unknown[]): unknown[] {
      if (typeof coordinates[0] !== "number") return coordinates.map((value) => relocate(value as unknown[]));
      return [longitudeOffset + Number(coordinates[0]), latitudeOffset + Number(coordinates[1])]
        .map((coordinate) => Number(coordinate.toFixed(8)));
    }
    for (const path of ["ways.geojson", "zones.geojson", "safe-points.geojson"]) {
      await editInput(path, (data) => {
        for (const feature of data.features) feature.geometry.coordinates = relocate(feature.geometry.coordinates);
      });
    }
    await editInput("elevation.json", (data) => { data.origin = relocate(data.origin); });
    await editInput("sources.json", (data) => {
      for (const key of ["packId", "bounds", "region"]) delete data[key];
      data.zoneTestPoints = relocate(data.zoneTestPoints);
      data.inputs["basemap.pmtiles"] = { ...data.inputs["basemap.pmtiles"], origin: "other",
        dataset: "Synthetic Beacon Harbor cartography", attribution: "Synthetic Harbor cartographers" };
    });
    const { packId, region, bounds } = harbor;
    const { manifest, report } = await buildPack({ inputDir, outDir, builtAt, packId, region, bounds });
    expect(manifest).toMatchObject({ packId, region, bounds });
    expect(report.counts).toMatchObject({ zones: 3, safePoints: 2, graphNodes: 7, graphEdges: 10 });
    expect(manifest.files.find(({ path }) => path === "basemap.pmtiles")).toMatchObject({
      databaseType: "Derivative Database", attribution: "Synthetic Harbor cartographers",
      offer: expect.stringContaining("Data derived from Synthetic Beacon Harbor cartography"),
    });
    expect(manifest.files.some(({ path }) => path === "seaside-base.pmtiles")).toBe(false);
    const reader = createPackReader(source(outDir));
    await expect(reader.verifyFiles(await reader.readManifest())).resolves.toEqual({ ok: true });
    expect(await readFile(join(outDir, "basemap.pmtiles"))).toEqual(await readFile(join(inputDir, "basemap.pmtiles")));
  });

  it("rejects legacy seaside-base.pmtiles input name (A6)", async () => {
    await rename(join(inputDir, "basemap.pmtiles"), join(inputDir, "seaside-base.pmtiles"));
    await editInput("sources.json", (data) => {
      data.inputs["seaside-base.pmtiles"] = data.inputs["basemap.pmtiles"];
      delete data.inputs["basemap.pmtiles"];
    });
    await expect(buildPack({ inputDir, outDir, builtAt })).rejects.toThrow(/Unsupported declared input seaside-base\.pmtiles/);
  });

  it.each(["../bad", "has space", "-leading-dash", "pack/slash"])("rejects invalid route-unsafe packId %s (A13)", async (badId) => {
    await expect(buildPack({ inputDir, outDir, packId: badId })).rejects.toThrow(/Invalid packId/);
  });

  it.each([["packId", /Expected packId/], ["region", /Expected region/], ["bounds", /Expected a bbox/]] as const)(
    "rejects missing %s instead of supplying an example region value", async (field, error) => {
      await editInput("sources.json", (data) => { delete data[field]; });
      await expect(buildPack({ inputDir, outDir })).rejects.toThrow(error);
    },
  );

  it.each(["https://user@example.invalid/release", "https://:password@example.invalid/release"])(
    "rejects credentials in release URLs from source metadata and from the caller", async (releaseUrl) => {
      await expect(buildPack({ inputDir, outDir, releaseUrl })).rejects.toThrow(/without credentials/);
      await editInput("sources.json", (data) => { data.releaseUrl = releaseUrl; });
      await expect(buildPack({ inputDir, outDir })).rejects.toThrow(/without credentials/);
    },
  );

  it.each([undefined, "", "   "])("requires a release URL for a public build with config value %j", async (value) => {
    await editInput("sources.json", (data) => { data.releaseUrl = value; });
    await expect(buildPack({ inputDir, outDir })).rejects.toThrow(/Public builds require a release URL/);
    await expect(readdir(outDir)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("requires HTTPS for public release URLs and accepts HTTP for local builds", async () => {
    const url = "http://example.invalid/packs/fixture";
    await expect.soft(buildPack({ inputDir, outDir: join(directory, "public-option"), releaseUrl: url, builtAt }))
      .rejects.toThrow(/Public builds require an HTTPS release URL/);
    await editInput("sources.json", (data) => { data.releaseUrl = url; });
    await expect.soft(buildPack({ inputDir, outDir: join(directory, "public-config"), builtAt }))
      .rejects.toThrow(/Public builds require an HTTPS release URL/);
    await expect(buildPack({ inputDir, outDir, distribution: "local", builtAt })).resolves.toBeDefined();
  });

  it("describes an unpublished local build when there is no release URL", async () => {
    await editInput("sources.json", (data) => { delete data.releaseUrl; });
    const { manifest } = await buildPack({ inputDir, outDir, distribution: "local", builtAt });
    const graph = await json(join(outDir, "graph.json"));
    expect(manifest.distribution).toBe("local-only");
    expect(graph._license.offer).toContain(`Downloads for pack version ${packVersion} are not yet published.`);
  });

  it("marks derivative databases and applies WorldCover attribution from the declared layers", async () => {
    const { manifest, report } = await buildPack({ inputDir, outDir, builtAt });
    const attribution = await json(join(outDir, "attribution.json"));
    for (const entries of [manifest.files, report.files]) {
      for (const path of ["graph.json", "basemap.pmtiles"]) {
        expect(entries.find((entry) => entry.path === path)).toMatchObject({
          license: "ODbL-1.0", licenseUrl: "https://opendatacommons.org/licenses/odbl/1-0/",
          databaseType: "Derivative Database", offer: expect.stringContaining("`" + path + "`"),
        });
      }
    }
    for (const entries of [attribution.sources, manifest.attribution, report.attribution]) {
      expect(entries).toContainEqual(expect.objectContaining({
        id: "esa-worldcover", landcoverDetected: true, license: "CC-BY-4.0",
        attribution: expect.stringContaining("Contains modified Copernicus Sentinel data (2020/2021)"),
      }));
      expect(entries).toContainEqual(expect.objectContaining({ id: "synthetic-topo", landcoverDetected: false }));
    }
    expect((await json(join(outDir, "graph.json")))._license).toMatchObject({ license: "ODbL-1.0" });
    for (const path of ["zones.json", "safe-points.json", "safety-inventory.json", "attribution.json"]) {
      expect((await json(join(outDir, path)))._license).toMatchObject({ licenseUrl: expect.stringMatching(/^https:/) });
    }
  });

  it.each([[undefined, null, true], [[], false, false]] as const)(
    "records layer metadata %j and credits WorldCover only when it may be present",
    async (layers, detected, credited) => {
      await editInput("sources.json", (data) => { data.inputs["basemap.pmtiles"].layers = layers; });
      const { manifest } = await buildPack({ inputDir, outDir, builtAt });
      expect(manifest.files.find(({ path }) => path === "basemap.pmtiles")?.landcoverDetected).toBe(detected);
      expect(manifest.attribution?.some(({ id }) => id === "esa-worldcover")).toBe(credited);
    },
  );

  it.each([
    [undefined, false],
    [["roads"], false],
    [["roads", "landcover"], true],
    [["water"], true],
  ] as const)("uses the roads-only archive for detection with declared layers %j", async (layers, mismatch) => {
    const path = "basemap.pmtiles";
    await copyFile(join(pmtilesFixture, "seaside-sample-basemap-roads-only.pmtiles"), join(inputDir, path));
    await editInput("sources.json", (data) => { data.inputs[path].layers = layers; });
    const { manifest, report, auditDir } = await buildPack({ inputDir, outDir, builtAt });
    expect(manifest.files.find((file) => file.path === path)?.landcoverDetected).toBe(false);
    expect(report.pmtilesLayerChecks).toContainEqual({
      path, archiveLayers: ["roads"], declaredLayers: layers, layerListMismatch: mismatch, landcoverDetected: false,
    });
    const audit = await json(join(auditDir, "source-manifest.json"));
    expect(audit.sources.find(({ id }: { id: string }) => id === "synthetic-basemap")).toMatchObject({
      archiveLayers: ["roads"], layerListMismatch: mismatch, landcoverDetected: false,
    });
    const attribution = await json(join(outDir, "attribution.json"));
    for (const entries of [manifest.attribution, report.attribution, attribution.sources]) {
      expect(entries.some(({ id }: { id: string }) => id === "esa-worldcover")).toBe(mismatch);
    }
  });

  it("reads the staged Protomaps gzip metadata from a relocated archive range", async () => {
    const path = "basemap.pmtiles";
    const header = await readFile(join(pmtilesFixture, "protomaps-20261203-header16k.bin"));
    const metadata = await readFile(join(pmtilesFixture, "meta.bin"));
    expect(header.readBigUInt64LE(24)).toBe(139762263402n);
    expect(header.readBigUInt64LE(32)).toBe(BigInt(metadata.byteLength));
    header.writeBigUInt64LE(BigInt(header.byteLength), 24);
    const archive = Buffer.concat([header, metadata]);
    await writeFile(join(inputDir, path), archive);
    await editInput("sources.json", (data) => { data.inputs[path].layers = ["roads"]; });
    const { manifest, report } = await buildPack({ inputDir, outDir, builtAt });
    expect(manifest.files.find((file) => file.path === path)?.landcoverDetected).toBe(true);
    expect(manifest.attribution).toContainEqual(expect.objectContaining({
      id: "esa-worldcover", landcoverDetected: true, license: "CC-BY-4.0",
    }));
    expect(report.pmtilesLayerChecks).toContainEqual(expect.objectContaining({
      path, archiveLayers: expect.arrayContaining([
        "boundaries", "buildings", "earth", "landcover", "landuse", "places", "pois", "roads", "water",
      ]), declaredLayers: ["roads"],
      layerListMismatch: true, landcoverDetected: true,
    }));
    expect(await readFile(join(outDir, path))).toEqual(archive);
  });

  it("falls back to declared layers when the PMTiles metadata range is unavailable", async () => {
    const path = "basemap.pmtiles";
    await copyFile(join(pmtilesFixture, "protomaps-20261203-header16k.bin"), join(inputDir, path));
    const { manifest, report } = await buildPack({ inputDir, outDir, builtAt });
    expect(manifest.files.find((file) => file.path === path)?.landcoverDetected).toBe(true);
    expect(report.pmtilesLayerChecks).toContainEqual({
      path, declaredLayers: ["roads", "water", "landcover"], archiveLayers: undefined,
      layerListMismatch: false, landcoverDetected: true,
    });
  });

  it("keeps flood zones and waterways in separate verified class-S files", async () => {
    await editInput("sources.json", (data) => {
      for (const path of ["flood-zones.geojson", "waterways.geojson"]) {
        data.inputs[path] = {
          ...data.inputs["zones.geojson"], id: path, dataset: "SYNTHETIC " + path,
          pinnedUrl: "https://example.invalid/20261203/" + path,
        };
      }
    });
    await copyFile(join(inputDir, "zones.geojson"), join(inputDir, "flood-zones.geojson"));
    await editInput("flood-zones.geojson", (data) => {
      data.features = [{ ...data.features[0], id: "synthetic-flood", properties: {} }];
    });
    const waterways = {
      type: "FeatureCollection", features: [{
        type: "Feature", id: "synthetic-creek", properties: null,
        geometry: { type: "LineString", coordinates: [[-124, 45.99], [-123.90, 45.99]] },
      }],
    };
    await writeFile(join(inputDir, "waterways.geojson"), JSON.stringify(waterways));
    const { manifest, report } = await buildPack({ inputDir, outDir, builtAt });
    expect(report.invariants.ok).toBe(true);
    for (const [path, sourceId] of [["flood-zones.json", "flood-zones.geojson"], ["waterways.geojson", "waterways.geojson"]]) {
      expect(manifest.files.find((file) => file.path === path)).toMatchObject({ class: "S", sourceId });
    }
    const reader = createPackReader(source(outDir));
    expect((await reader.loadZones()).zones.every(({ hazard }) => hazard !== "flood")).toBe(true);
    const flood = await reader.loadFloodPack();
    expect(flood.bounds).toEqual(FIXTURE_BOUNDS);
    expect(flood.zones?.zones).toMatchObject([{ id: "synthetic-flood", hazard: "flood" }]);
    expect(flood.waterways?.features).toMatchObject([{
      id: "synthetic-creek", geometry: { coordinates: [[FIXTURE_BOUNDS[0], 45.99], [-123.90, 45.99]] },
    }]);
    expect(flood.graph?.nodes.length).toBeGreaterThan(1);
    await writeFile(join(outDir, "waterways.geojson"), "{}");
    await expect(reader.loadFloodPack()).rejects.toThrow(/waterways.geojson.*size-mismatch/);
  });

  it("carries an ODbL standalone offer and attribution for OSM waterways", async () => {
    const path = "waterways.geojson";
    const sourceId = "synthetic-osm-waterways";
    await editInput("sources.json", (data) => {
      data.inputs[path] = {
        ...data.inputs["ways.geojson"], id: sourceId, origin: "osm", dataset: "SYNTHETIC OSM waterways",
        license: "ODbL-1.0", pinnedUrl: "https://example.invalid/20261203/" + path,
      };
    });
    await writeFile(join(inputDir, path), JSON.stringify({
      type: "FeatureCollection", features: [{
        type: "Feature", id: "synthetic-creek", properties: null,
        geometry: { type: "LineString", coordinates: [[-123.95, 45.99], [-123.90, 45.99]] },
      }],
    }));
    const { manifest, report } = await buildPack({ inputDir, outDir, builtAt });
    const file = manifest.files.find((file) => file.path === path);
    const notice = {
      license: "ODbL-1.0", licenseUrl: "https://opendatacommons.org/licenses/odbl/1-0/",
      databaseType: "Derivative Database", attribution: expect.stringContaining("© OpenStreetMap contributors"),
      offer: expect.stringContaining(`build scripts and source-input details for pack version ${packVersion} at ${releaseUrl}`),
    };
    expect(file).toMatchObject({ ...notice, class: "S", sourceId });
    expect(file?.offer).not.toContain("`basemap.pmtiles`");
    expect(manifest.sources.find(({ id }) => id === sourceId)).toMatchObject(notice);
    expect((await json(join(outDir, path)))._license).toMatchObject(notice);
    const attribution = await json(join(outDir, "attribution.json"));
    for (const entries of [manifest.attribution, report.attribution, attribution.sources]) {
      expect(entries).toContainEqual(expect.objectContaining({ id: sourceId, files: [path], ...notice }));
    }
    await editInput(path, (data) => { data.features[0].properties = { links: [{ ref: "dogami-assembly-1" }] }; });
    await expect(buildPack({ inputDir, outDir: join(directory, "mixed-waterways") }))
      .rejects.toThrow(/waterways.geojson.*DOGAMI cross-reference/);
  });

  it("keeps DOGAMI files and their distinct credits and terms in both distribution modes", async () => {
    const layers = [
      { input: "zones.geojson", output: "zones.json", origin: "dogami", dataset: "OTGC-1.0 zones (layer 12)",
        attribution: "Synthetic DOGAMI OTGC-1.0 evacuation zones.", layerCredit: "layer 12", assembly: false },
      { input: "safe-points.geojson", output: "safe-points.json", origin: "dogami", dataset: "DOGAMI O-13-19 assembly areas",
        attribution: "Synthetic Oregon DOGAMI O-13-19 assembly areas.", layerCredit: "O-13-19", assembly: true },
      { input: "routes.geojson", output: "routes.json", origin: "dogami", dataset: "DOGAMI O-15-02 routes",
        attribution: "Synthetic Oregon DOGAMI O-15-02 routes.", layerCredit: "O-15-02", assembly: false },
      { input: "wave-arrival.geojson", output: "wave-arrival.json", origin: "dogami", dataset: "OTGC-1.0 wave arrival: layer 9 XXL1 and layer 6 AKmax",
        attribution: "Synthetic Oregon DOGAMI OTGC-1.0 wave arrival.", layerCredit: "layers 6 and 9", assembly: false },
    ].map((layer) => ({ ...layer, license: "Test source terms for " + layer.dataset,
      licenseUrl: "https://example.invalid/terms/" + layer.output }));
    await editInput("sources.json", (data) => {
      const base = data.inputs["zones.geojson"];
      for (const { input, origin, dataset, attribution, license, licenseUrl } of layers) {
        data.inputs[input] = { ...base, id: input, origin, dataset, attribution, license, licenseUrl,
          pinnedUrl: "https://example.invalid/20261203/" + input };
      }
    });
    const overlay = async (path: string, geometry: object, properties: object) =>
      writeFile(join(inputDir, path), JSON.stringify({ type: "FeatureCollection", features: [
        { type: "Feature", id: path + "-synthetic", geometry, properties },
      ] }));
    await overlay("routes.geojson", { type: "LineString", coordinates: [[-124, 45.99], [-123.9, 45.99]] },
      { scenario: "bridges-intact" });
    await overlay("wave-arrival.geojson", { type: "Point", coordinates: [-123.95, 45.99] }, { minutes: 21 });

    const pub = await buildPack({ inputDir, outDir, builtAt });
    const local = await buildPack({ inputDir, outDir: join(directory, "local"), builtAt, distribution: "local" });
    expect(pub.manifest.distribution).toBe("public");
    expect(local.manifest.distribution).toBe("local-only");
    expect(pub.manifest.files).toEqual(local.manifest.files);
    for (const build of [pub, local]) {
      expect(build.manifest.license).toBeUndefined();
      expect(build.report).toMatchObject({ counts: { zones: 3, safePoints: 2, routes: 1, waveArrival: 1 }, excluded: [] });
      const attribution = await json(join(build.outDir, "attribution.json"));
      const audit = await json(join(build.auditDir, "source-manifest.json"));
      expect(audit.sources[0].features[0]).toMatchObject({ id: "local-synthetic", status: "included" });
      const credits = new Set<string>();
      for (const layer of layers) {
        expect(build.manifest.sources.find(({ id }) => id === layer.input)?.disclaimerSet).toBe("dogami-or");
        const metadata = (await json(join(build.outDir, layer.output)))._license;
        expect(metadata).toMatchObject({ license: layer.license, licenseUrl: layer.licenseUrl });
        expect(metadata.attribution).toContain(layer.attribution);
        expect(metadata.attribution).toContain(layer.layerCredit);
        expect(metadata.disclaimer).toMatch(/informational purposes.*not affiliated with or endorsed by DOGAMI or the State of Oregon/);
        for (const limit of ["planning and preparedness", "no guarantee of safety", "private property"]) {
          expect(metadata.disclaimer.includes(limit)).toBe(layer.assembly);
        }
        credits.add(metadata.attribution);
        for (const entries of [build.manifest.sources, build.manifest.attribution, build.report.attribution, attribution.sources]) {
          expect(entries.find(({ id }: { id: string }) => id === layer.input)).toMatchObject(metadata);
        }
        expect(build.manifest.files.find(({ path }) => path === layer.output)).toMatchObject(metadata);
      }
      expect(credits.size).toBe(layers.length);
      expect(await readFile(join(build.outDir, "safe-points.json"), "utf8")).not.toContain("nodeId");
      expect(await readFile(join(build.outDir, "graph.json"), "utf8")).not.toMatch(/DOGAMI|assembly-east/);
    }
  });

  it("uses Washington notices even when both PMTiles layer lists contain tsunami_hazard", async () => {
    const tilePath = "topo.pmtiles";
    const metadata = Buffer.from('{"vector_layers":[{"id":"tsunami_hazard"}]}');
    const header = Buffer.alloc(127);
    header.write("PMTiles");
    header[7] = 3;
    header.writeBigUInt64LE(127n, 24);
    header.writeBigUInt64LE(BigInt(metadata.byteLength), 32);
    header[97] = 1;
    header[99] = 1;
    await writeFile(join(inputDir, tilePath), Buffer.concat([header, metadata]));
    await editInput("sources.json", ({ inputs }) => {
      Object.assign(inputs["zones.geojson"], {
        origin: "wadnr", dataset: "Synthetic WGS DS-22 L29 and L28", attribution: "Synthetic WGS hazard data",
        disclaimerSet: "wadnr-wa",
      });
      Object.assign(inputs["safe-points.geojson"], {
        id: "wadnr-ds22-assembly-areas", origin: "wadnr", dataset: "Synthetic WGS DS-22 L26",
        attribution: "Synthetic WGS assembly data",
      });
      Object.assign(inputs[tilePath], {
        origin: "wadnr", dataset: "Synthetic WGS DS-22 L29", attribution: "Synthetic WGS hazard tiles",
        layers: ["tsunami_hazard"],
      });
    });
    await editInput("zones.geojson", ({ features }) => {
      for (const zone of features) zone.properties.zoneSemantics = "modeled-inundation";
    });
    const { manifest, report } = await buildPack({ inputDir, outDir, builtAt, distribution: "local" });
    expect(report.pmtilesLayerChecks).toContainEqual(expect.objectContaining({
      path: tilePath, archiveLayers: ["tsunami_hazard"], declaredLayers: ["tsunami_hazard"], layerListMismatch: false,
    }));
    const reader = createPackReader(source(outDir));
    await expect(reader.readManifest()).resolves.toMatchObject({ schemaVersion: 2 });
    expect(manifest.sources.find(({ id }) => id === "synthetic-zones")).toMatchObject({
      disclaimerSet: "wadnr-wa", zoneSemantics: "modeled-inundation", zoneSemanticsKey: "wa.zoneSemantics.modeled-inundation",
      disclaimerKey: "wa.disclaimer.wadnr", disclaimer: "[TEST ONLY: Washington source disclaimer]",
      attribution: "Synthetic WGS hazard data",
    });
    expect(manifest.files.find(({ path }) => path === "safe-points.json")).toMatchObject({
      disclaimerKey: "wa.disclaimer.wadnr", assemblyLimitsKey: "wa.assemblyLimits.ds22",
      disclaimer: "[TEST ONLY: Washington source disclaimer] [TEST ONLY: DS-22 L26 assembly area limits]",
    });
    expect(manifest.files.find(({ path }) => path === tilePath)).toMatchObject({
      attribution: "Synthetic WGS hazard tiles", disclaimer: "[TEST ONLY: Washington source disclaimer]",
    });
    expect(manifest.sources.filter(({ disclaimerSet }) => disclaimerSet === "wadnr-wa").map(({ id }) => id))
      .toEqual(["synthetic-zones", "wadnr-ds22-assembly-areas", "synthetic-topo"]);
    expect(JSON.stringify(manifest)).not.toMatch(/dogami|State of Oregon/i);
    const inventory = await json(join(outDir, "safety-inventory.json"));
    expect(inventory.layers.find(({ sourceId }: { sourceId: string }) => sourceId === "wadnr-ds22-assembly-areas")).toMatchObject({
      officialSafePoints: expect.arrayContaining([{
        featureId: "assembly-island", safePointId: "assembly-island",
        unreachableReason: "No open directed walking or driving route from a graph node in the modeled flooding area",
      }]),
    });
    await expect(reader.loadZones()).resolves.toMatchObject({
      zones: [
        { id: "local-synthetic", zoneSemantics: "modeled-inundation" },
        { id: "distant-synthetic", zoneSemantics: "modeled-inundation" },
        { id: "outside-hazard-synthetic", zoneSemantics: "modeled-inundation" },
      ],
    });
  });

  it("signs both Washington limits on a mixed DS-22 L26 and published local point file", async () => {
    await editInput("sources.json", ({ inputs }) => {
      inputs["zones.geojson"].origin = "wadnr";
      Object.assign(inputs["safe-points.geojson"], {
        id: "wadnr-ds22-assembly-areas", origin: "wadnr", dataset: "Synthetic WGS DS-22 L26",
        attribution: "Synthetic WGS point data",
      });
    });
    await editInput("safe-points.geojson", ({ features }) => {
      Object.assign(features[0].properties, { kind: "assembly-area", tier: 1 });
      features[1].properties = {
        kind: "published-local-assembly-area", tier: 2, attributionKey: "published-local.attribution.test",
      };
    });
    const { entry, signing } = ephemeralSigner();
    await buildPack({ inputDir, outDir, builtAt, signing, distribution: "local" });
    const verifySignature = createEd25519Verifier(await loadTrustedPackKeys([entry]));
    const reader = createPackReader(source(outDir), { verifySignature });
    const manifest = await reader.readManifest();
    await expect(reader.verifyFiles(manifest)).resolves.toEqual({ ok: true });
    await expect(reader.loadSafePoints()).resolves.toMatchObject([
      { kind: "assembly-area", tier: 1 },
      { kind: "published-local-assembly-area", tier: 2, attributionKey: "published-local.attribution.test" },
    ]);
    const notice = {
      assemblyLimitsKeys: ["wa.assemblyLimits.ds22", "wa.assemblyLimits.published-local"],
      disclaimer: "[TEST ONLY: Washington source disclaimer] [TEST ONLY: DS-22 L26 assembly area limits]"
        + " [TEST ONLY: published local assembly area limits]",
    };
    const pointFile = "safe-points.json";
    const pointSource = "wadnr-ds22-assembly-areas";
    for (const entry of [
      manifest.sources.find(({ id }) => id === pointSource),
      manifest.files.find(({ path }) => path === pointFile),
      manifest.attribution?.find(({ id }) => id === pointSource),
      (await json(join(outDir, pointFile)))._license,
    ]) {
      expect(entry).toMatchObject(notice);
      expect(entry).not.toHaveProperty("assemblyLimitsKey");
    }
  });

  it("resolves the reviewed lines and neutral copy from a built mixed Washington pack", async () => {
    const { entries } = JSON.parse(readFileSync(new URL(
      "../../../pack-inputs/published-local-points/wa/wadnr-brochure-oceanpark-2014.json", import.meta.url,
    ), "utf8")) as { entries: { sourceId: string }[] };
    const brochureIds = entries.map(({ sourceId }) => sourceId);
    expect(brochureIds).toHaveLength(4);
    const l26Source = "wadnr-ds22-assembly-areas";
    const brochureSource = "wadnr-oceanpark-2014";
    const brochureCredit = "Synthetic Ocean Park brochure credit";
    await editInput("sources.json", (config) => {
      const primary = config.inputs["safe-points.geojson"];
      Object.assign(primary, { id: l26Source, origin: "wadnr", dataset: "Synthetic WGS DS-22 L26" });
      config.pointSources = [{
        ...primary, id: brochureSource, dataset: "Synthetic Ocean Park and Vicinity", version: "2014",
        attribution: brochureCredit, featureSourceIds: brochureIds,
      }];
    });
    await editInput("safe-points.geojson", ({ features }) => {
      const template = features[0];
      features.splice(0, 2,
        { ...template, id: "wadnr-l26-1", properties: { ...template.properties, tier: 1, sourceId: "wadnr-l26-1" } },
        { ...template, id: "wadnr-l26-2", properties: { ...template.properties, tier: 1 } },
        ...brochureIds.map((id) => ({
          ...template, id, properties: { kind: "published-local-assembly-area", tier: 2, sourceId: id },
        })),
        { ...template, id: "wadnr-l26-3", properties: { ...template.properties, tier: 1, sourceId: brochureSource } },
      );
    });

    const { entry, signing } = ephemeralSigner();
    await buildPack({ inputDir, outDir, builtAt, signing, distribution: "local" });
    const pack = source(outDir);
    const verifySignature = createEd25519Verifier(await loadTrustedPackKeys([entry]));
    const reader = createPackReader(pack, { verifySignature, allowUnsigned: false });
    const manifest = await reader.readManifest();
    await expect(reader.verifyFiles(manifest)).resolves.toEqual({ ok: true });
    const points = await reader.loadSafePoints();
    const sources = new Map(manifest.sources.map((entry) => [entry.id, entry]));
    const l26Lines = {
      sourceLine: "From Washington Geological Survey tsunami hazard data (Washington DNR).",
      agencyLine: "Washington DNR did not make EvacUp and does not endorse it.",
    };
    const brochureLines = {
      sourceLine: "From Washington DNR's tsunami evacuation map for Ocean Park and Vicinity (2014).",
      approximateLine: "Approximate location. Published 2014. Check with local officials for changes.",
      agencyLine: l26Lines.agencyLine,
    };
    for (const [index, point] of points.entries()) {
      const expectedSource = index < 2 ? l26Source : brochureSource;
      expect(point.sourceId, point.id).toBe(expectedSource);
      const profile = resolvePointSourceProfile(point, sources.get(point.sourceId));
      if (point.id === "wadnr-l26-3") {
        expect(profile).toBeUndefined();
      } else {
        expect(profile).toMatchObject(index < 2 ? l26Lines : brochureLines);
        if (index < 2) expect(profile?.approximateLine).toBeUndefined();
      }
    }
    expect(points.map(({ id }) => id)).toEqual(["wadnr-l26-1", "wadnr-l26-2", ...brochureIds, "wadnr-l26-3"]);
    expect(sources.get(brochureSource)).toMatchObject({
      attribution: brochureCredit, disclaimerSet: "wadnr-wa", assemblyLimitsKey: "wa.assemblyLimits.published-local",
    });
    for (const credits of [manifest.attribution, (await json(join(outDir, "attribution.json"))).sources]) {
      expect(credits).toContainEqual(expect.objectContaining({
        id: brochureSource, attribution: brochureCredit, files: ["safe-points.json"],
      }));
    }
    expect(manifest.files.find(({ path }) => path === "safe-points.json")).toMatchObject({
      assemblyLimitsKeys: ["wa.assemblyLimits.ds22", "wa.assemblyLimits.published-local"],
    });
    const inventory = await json(join(outDir, "safety-inventory.json"));
    expect(inventory.layers).toContainEqual(expect.objectContaining({
      sourceId: brochureSource, outputFeatureIds: [...brochureIds, "wadnr-l26-3"],
      officialSafePoints: [expect.objectContaining({ safePointId: "wadnr-l26-3" })],
    }));
    const alert = (name: string) => readFileSync(new URL(
      `../../../apps/web/public/packs/alerts/${name}.xml`, import.meta.url,
    ), "utf8");
    const adapter = createCoreAdapter({
      pack, verifySignature, allowUnsigned: false, store: memoryStore(), pmtilesUrl: "unused.pmtiles",
      alerts: { warningXml: alert("warning"), advisoryXml: alert("advisory"), exerciseXml: alert("exercise") },
    });
    const listed = await adapter.listPoints();
    expect(listed.slice(0, 2)).toMatchObject(Array(2).fill(l26Lines));
    expect(listed.slice(2, 6)).toMatchObject(Array(4).fill({ ...brochureLines, sourceDisclaimerSet: "wadnr-wa" }));
    expect(listed[6]).toMatchObject({ id: "wadnr-l26-3", detail: "Assembly area. Source not confirmed. Check with local officials." });
    expect(listed[6]).not.toHaveProperty("sourceLine");
    expect(listed[6]).not.toHaveProperty("agencyLine");
    expect((await adapter.getMapPack()).credits).toContainEqual(expect.objectContaining({
      paragraphs: expect.arrayContaining([brochureCredit]), disclaimerSet: "wadnr-wa",
    }));
  });

  it("rejects a point reference to a source that was not declared", async () => {
    await editInput("safe-points.geojson", ({ features }) => {
      features[0].properties.sourceId = "wadnr-oceanpark-2014";
    });
    await expect(buildPack({ inputDir, outDir, builtAt })).rejects.toThrow(
      "feature assembly-east: Undeclared point source ID wadnr-oceanpark-2014",
    );
  });

  it.each(["file", "additional"])("rejects an unmatched Washington %s point source ID", async (entry) => {
    const id = entry === "file" ? "wadnr-ds22-2026" : "wa-ds22-assembly";
    await editInput("sources.json", (config) => {
      const primary = config.inputs["safe-points.geojson"];
      if (entry === "file") Object.assign(primary, { origin: "wadnr", id });
      else config.pointSources = [{ ...primary, id, origin: "wadnr" }];
    });
    if (entry === "additional") await editInput("safe-points.geojson", ({ features }) => {
      features[0].properties.sourceId = id;
    });
    await expect(buildPack({ inputDir, outDir, builtAt })).rejects.toThrow(
      `Washington point source ID ${id} matches no point source profile`,
    );
  });

  it.each([
    ["license", "CC0-1.0"],
    ["licenseUrl", "https://example.invalid/other-terms"],
    ["origin", "other"],
  ])("MINOR-A: rejects a mixed point dataset with different %s", async (field, value) => {
    const id = "wadnr-oceanpark-2014";
    await editInput("sources.json", (config) => {
      const primary = config.inputs["safe-points.geojson"];
      Object.assign(primary, { id: "wadnr-ds22-l26", origin: "wadnr", disclaimerSet: "wadnr-wa" });
      config.pointSources = [{ ...primary, id, [field]: value }];
    });
    await editInput("safe-points.geojson", ({ features }) => { features[0].properties.sourceId = id; });
    await expect(buildPack({ inputDir, outDir, builtAt })).rejects.toThrow(
      `Point source ${id} differs from wadnr-ds22-l26 in ${field}`,
    );
  });

  it("MINOR-A-URL: accepts the same default and explicit license URLs for a shared point file", async () => {
    const id = "other-points";
    const licenseUrl = "https://www.apache.org/licenses/LICENSE-2.0";
    await editInput("sources.json", (config) => {
      const primary = config.inputs["safe-points.geojson"];
      delete primary.licenseUrl;
      config.pointSources = [{ ...primary, id, licenseUrl }];
    });
    await editInput("safe-points.geojson", ({ features }) => { features[0].properties.sourceId = id; });
    const { manifest } = await buildPack({ inputDir, outDir, builtAt });
    expect(manifest.files.find(({ path }) => path === "safe-points.json")?.licenseUrl).toBe(licenseUrl);
    expect(manifest.sources.find((source) => source.id === id)?.licenseUrl).toBe(licenseUrl);
  });

  it("MINOR-A: rejects different generated offers for a shared point file", async () => {
    await editInput("sources.json", (config) => {
      const primary = config.inputs["safe-points.geojson"];
      Object.assign(primary, { origin: "other", license: "ODbL-1.0" });
      config.pointSources = [{ ...primary, id: "other-points", dataset: "Another derivative database" }];
    });
    await editInput("safe-points.geojson", ({ features }) => { features[0].properties.sourceId = "other-points"; });
    await expect(buildPack({ inputDir, outDir, builtAt })).rejects.toThrow(/Point source other-points differs from .* in offer/);
  });

  it("MINOR-A: rejects a mixed point dataset with a different disclaimerSet", async () => {
    const id = "wadnr-oceanpark-2014";
    await editInput("sources.json", (config) => {
      const primary = config.inputs["safe-points.geojson"];
      primary.origin = "other";
      config.pointSources = [{ ...primary, id, disclaimerSet: "wadnr-wa" }];
    });
    await editInput("safe-points.geojson", ({ features }) => { features[0].properties.sourceId = id; });
    await expect(buildPack({ inputDir, outDir, builtAt })).rejects.toThrow(
      /Point source wadnr-oceanpark-2014 differs from .* in disclaimerSet/,
    );
  });

  it("MINOR-A: rejects different generated non-WA disclaimers for a shared point file", async () => {
    await editInput("sources.json", (config) => {
      const primary = config.inputs["safe-points.geojson"];
      Object.assign(primary, { origin: "dogami", id: "dogami-primary-points" });
      config.pointSources = [{ ...primary, id: "dogami-o-13-19", dataset: "DOGAMI O-13-19" }];
    });
    await editInput("safe-points.geojson", ({ features }) => { features[0].properties.sourceId = "dogami-o-13-19"; });
    await expect(buildPack({ inputDir, outDir, builtAt })).rejects.toThrow(
      "Point source dogami-o-13-19 differs from dogami-primary-points in disclaimer",
    );
  });

  it.each(["wadnr-oceanpark-2014", "wa-points", "published-local-points"])(
    "NIT-A: requires a WA origin or explicit disclaimerSet for %s", async (id) => {
      await editInput("sources.json", ({ inputs }) => { Object.assign(inputs["safe-points.geojson"], { id, origin: "other" }); });
      await expect(buildPack({ inputDir, outDir, builtAt })).rejects.toThrow(
        `Washington point source ID ${id} requires origin wadnr or explicit disclaimerSet wadnr-wa`,
      );
    },
  );

  it("NIT-B: rejects featureSourceIds on the file-level point entry", async () => {
    await editInput("sources.json", ({ inputs }) => { inputs["safe-points.geojson"].featureSourceIds = []; });
    await expect(buildPack({ inputDir, outDir, builtAt })).rejects.toThrow(/featureSourceIds.*only allowed.*pointSources/);
  });

  it.each(["dataset", "reference"])("NIT-B: rejects an unused point-source %s", async (kind) => {
    await editInput("sources.json", (config) => {
      const primary = config.inputs["safe-points.geojson"];
      config.pointSources = [{ ...primary, id: "extra-dataset", featureSourceIds: ["extra-reference"] }];
    });
    if (kind === "reference") {
      await editInput("safe-points.geojson", ({ features }) => { features[0].properties.sourceId = "extra-dataset"; });
    }
    await expect(buildPack({ inputDir, outDir, builtAt })).rejects.toThrow(
      kind === "dataset" ? "Unused point source dataset extra-dataset" : "Unused featureSourceIds reference extra-reference",
    );
  });

  it("passes published local point metadata and route flags through the builder", async () => {
    const score = { rubricId: "test-walk", rubricVersion: "0.4-test", value: 18.25,
      components: { elevation: { raw: 41.2, score: 17.5 }, access: 0.75, capacity: null } };
    const candidateReview = { verdict: "doubtful", checks: { outsideHazard: false, walkAccess: { seconds: 241 } },
      reasons: ["Synthetic review reason"] };
    await editInput("sources.json", ({ inputs }) => {
      Object.assign(inputs["safe-points.geojson"], {
        id: "wadnr-oceanpark-2014", origin: "other", dataset: "Synthetic Ocean Park and Vicinity", disclaimerSet: "wadnr-wa",
      });
      inputs["routes.geojson"] = {
        ...inputs["zones.geojson"], id: "synthetic-routes", dataset: "Synthetic walking routes",
      };
    });
    await editInput("safe-points.geojson", ({ features }) => {
      features[0].properties = { kind: "published-local-assembly-area", tier: 2, insideModeledHazard: true, score, candidateReview };
      features[1].properties = { kind: "published-local-assembly-area", tier: 2, insideModeledHazard: false,
        attribution: "Synthetic local credit", score: null };
    });
    await writeFile(join(inputDir, "routes.geojson"), JSON.stringify({
      type: "FeatureCollection", features: [{
        type: "Feature", id: "route-test",
        geometry: { type: "LineString", coordinates: [[-123.97, 45.99], [-123.9, 45.99]] },
        properties: { farFromAssemblyPoint: true, noWalkPath: false, bridgeDependent: true, tightTiming: false },
      }],
    }));
    const { manifest } = await buildPack({ inputDir, outDir, builtAt, distribution: "local" });
    const reader = createPackReader(source(outDir));
    const points = await reader.loadSafePoints();
    expect(points).toMatchObject([
      { id: "assembly-east", kind: "published-local-assembly-area", tier: 2, insideModeledHazard: true,
        attributionKey: "published-local.attribution.default", attribution: "[TEST ONLY: published local assembly area attribution]" },
      { id: "assembly-island", tier: 2, insideModeledHazard: false, attribution: "Synthetic local credit", score: null },
    ]);
    expect(points[0].score).toEqual(score);
    expect(points[0].candidateReview).toEqual(candidateReview);
    expect(manifest.files.find(({ path }) => path === "safe-points.json")).toMatchObject({
      assemblyLimitsKey: "wa.assemblyLimits.published-local",
      disclaimer: "[TEST ONLY: Washington source disclaimer] [TEST ONLY: published local assembly area limits]",
    });
    expect(await json(join(outDir, "routes.json"))).toMatchObject({
      features: [{ id: "route-test", farFromAssemblyPoint: true, noWalkPath: false, bridgeDependent: true, tightTiming: false }],
    });
  });

  it.each([
    ["wadnr", "Synthetic WGS DS-22 L26", "[TEST ONLY: Washington source disclaimer]"],
    ["dogami", "Synthetic DOGAMI O-13-19", expect.stringContaining("DOGAMI data is for informational purposes")],
  ])("omits %s assembly limits when all points are route ends", async (origin, dataset, disclaimer) => {
    await editInput("sources.json", ({ inputs }) => {
      Object.assign(inputs["safe-points.geojson"], {
        origin, dataset, attribution: "Synthetic point data",
      });
      if (origin === "wadnr") inputs["safe-points.geojson"].id = "wadnr-ds22-assembly-areas";
    });
    await editInput("safe-points.geojson", ({ features }) => {
      for (const point of features) point.properties.kind = "route-high-end";
    });
    const { manifest } = await buildPack({ inputDir, outDir, builtAt, distribution: "local" });
    const file = manifest.files.find(({ path }) => path === "safe-points.json");
    expect(file?.disclaimer).toEqual(disclaimer);
    expect(file?.disclaimer).not.toContain("Assembly areas were determined");
    expect(file?.assemblyLimitsKey).toBeUndefined();
    expect(file?.assemblyLimitsKeys).toBeUndefined();
  });

  it("rejects evacuation-zone semantics declared by a Washington source", async () => {
    await editInput("sources.json", ({ inputs }) => {
      Object.assign(inputs["zones.geojson"], { origin: "wadnr", zoneSemantics: "evacuation-zone" });
    });
    await expect(buildPack({ inputDir, outDir, builtAt })).rejects.toThrow(/zones\.geojson requires modeled-inundation/);
  });

  it("rejects mixed zone semantics in one layer", async () => {
    await editInput("zones.geojson", ({ features }) => {
      features[0].properties.zoneSemantics = "evacuation-zone";
      features[1].properties.zoneSemantics = "modeled-inundation";
    });
    await expect(buildPack({ inputDir, outDir, builtAt })).rejects.toThrow(/zones\.geojson.*Invalid or mixed zoneSemantics/);
  });

  it.each([["other", "dogami-or"], ["dogami", "wadnr-wa"]])("rejects %s origin with %s", async (origin, disclaimerSet) => {
    await editInput("sources.json", ({ inputs }) => {
      Object.assign(inputs["zones.geojson"], { origin, disclaimerSet });
    });
    await expect(buildPack({ inputDir, outDir, builtAt })).rejects.toThrow("zones.geojson has an invalid disclaimerSet for its origin");
  });

  it.each([["dogami-o1319", "wadnr"], ["wadnr-ds22", "dogami"]])(
    "LAW-1: rejects source ID %s whose %s origin declares another agency's disclaimerSet",
    async (id, origin) => {
      await editInput("sources.json", ({ inputs }) => {
        Object.assign(inputs["safe-points.geojson"], { id, origin });
      });
      await expect(buildPack({ inputDir, outDir, builtAt }))
        .rejects.toThrow("safe-points.geojson source ID names a different agency than its disclaimerSet");
    },
  );

  it("uses placeholder attribution for a key-only Washington test source", async () => {
    await editInput("sources.json", ({ inputs }) => {
      Object.assign(inputs["zones.geojson"], { origin: "wadnr", attributionKey: "test.wa.source" });
      delete inputs["zones.geojson"].attribution;
    });
    const { manifest } = await buildPack({ inputDir, outDir, builtAt, distribution: "local" });
    expect(manifest.sources.find(({ id }) => id === "synthetic-zones")).toMatchObject({
      attributionKey: "test.wa.source", attribution: "[TEST ONLY: test.wa.source]",
    });
  });

  it("requires source attribution for a key-only source without the Washington notice", async () => {
    await editInput("sources.json", ({ inputs }) => {
      inputs["zones.geojson"].attributionKey = "test.source";
      delete inputs["zones.geojson"].attribution;
    });
    await expect(buildPack({ inputDir, outDir, builtAt })).rejects.toThrow("Expected zones.geojson attribution");
  });

  it.each([
    ["tier", 3], ["insideModeledHazard", "true"],
    ["score", { rubricId: "test", rubricVersion: 1, value: 1, components: [] }],
    ["candidateReview", { verdict: "accept", checks: {}, reasons: "test" }],
  ])("rejects malformed point %s", async (field, value) => {
    await editInput("safe-points.geojson", ({ features }) => { features[0].properties[field] = value; });
    await expect(buildPack({ inputDir, outDir, builtAt })).rejects.toThrow(/safe-points\.geojson.*Invalid point metadata/);
  });

  it("rejects malformed route flags", async () => {
    const { features } = await json(join(inputDir, "ways.geojson"));
    await writeFile(join(inputDir, "routes.geojson"), JSON.stringify({ type: "FeatureCollection", features: [
      { ...features[0], properties: { noWalkPath: "false" } },
    ] }));
    await editInput("sources.json", ({ inputs }) => {
      inputs["routes.geojson"] = { ...inputs["zones.geojson"], id: "test-routes" };
    });
    await expect(buildPack({ inputDir, outDir, builtAt })).rejects.toThrow(/routes\.geojson.*Invalid route flags/);
  });

  it("ignores properties named like route flags on wave arrival features", async () => {
    const { features } = await json(join(inputDir, "safe-points.geojson"));
    await writeFile(join(inputDir, "wave-arrival.geojson"), JSON.stringify({ type: "FeatureCollection", features: [
      { ...features[0], properties: { minutes: 12, farFromAssemblyPoint: "unused", tightTiming: true } },
    ] }));
    await editInput("sources.json", ({ inputs }) => {
      inputs["wave-arrival.geojson"] = { ...inputs["zones.geojson"], id: "test-wave" };
    });
    await buildPack({ inputDir, outDir, builtAt });
    const wave = await json(join(outDir, "wave-arrival.json"));
    expect(wave.features).toEqual([{ id: "assembly-east", sourceId: "test-wave", geometry: features[0].geometry, minutes: 12 }]);
  });

  it.each([
    ["ways.geojson", "osm", { tags: { highway: "path", dogamiAssemblyId: "join" } }, /DOGAMI cross-reference/],
    ["ways.geojson", "synthetic", { tags: { highway: "path" }, nodeIds: ["dogami-assembly-1", "node-2"] }, /DOGAMI cross-reference/],
    ["zones.geojson", "dogami", { osmWayId: 123 }, /OSM cross-reference/],
    ["safe-points.geojson", "dogami", { kind: "assembly-area", nodeId: "123" }, /OSM cross-reference/],
  ])("fails %s with %s origin when references cross DOGAMI and OSM", async (path, origin, properties, error) => {
    await editInput("sources.json", (config) => { config.inputs[path].origin = origin; });
    await editInput(path, (data) => { data.features[0].properties = properties; });
    await expect(buildPack({ inputDir, outDir, distribution: "public" })).rejects.toThrow(error);
    await expect(readdir(outDir)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("fails an undeclared DOGAMI feature that would enter a public pack", async () => {
    await editInput("zones.geojson", (data) => { data.features[0].properties.source = "DOGAMI"; });
    await expect(buildPack({ inputDir, outDir })).rejects.toThrow(/DOGAMI data found without/);
  });

  it("recognizes all DOGAMI markers in input metadata and feature citations with word boundaries", async () => {
    for (const [index, marker] of ["DOGAMI", "Department of Geology and Mineral Industries", "OTGC-1", "O-13-19", "O-15-02"].entries()) {
      await editInput("sources.json", (data) => { data.inputs["ways.geojson"].dataset = `Road data (${marker})`; });
      await expect.soft(buildPack({ inputDir, outDir: join(directory, `input-marker-${index}`) }))
        .rejects.toThrow(/DOGAMI data cannot be stored/);
      await editInput("sources.json", (data) => { data.inputs["ways.geojson"].dataset = "Synthetic road data"; });
      await editInput("zones.geojson", (data) => { data.features[0].properties.source = { citation: marker }; });
      await expect.soft(buildPack({ inputDir, outDir: join(directory, `feature-marker-${index}`) }))
        .rejects.toThrow(/DOGAMI data found without a DOGAMI source declaration/);
    }
    await editInput("zones.geojson", (data) => {
      delete data.features[0].properties.source;
      data.features[0].properties.citation = "O-15-02";
    });
    await expect.soft(buildPack({ inputDir, outDir: join(directory, "feature-citation") }))
      .rejects.toThrow(/DOGAMI data found without a DOGAMI source declaration/);
    await editInput("sources.json", (data) => { data.inputs["ways.geojson"].dataset = "Pseudogami and OTGC-12"; });
    await editInput("zones.geojson", (data) => { data.features[0].properties.citation = "Pseudogami and OTGC-12"; });
    await expect(buildPack({ inputDir, outDir, builtAt })).resolves.toBeDefined();
  });

  it.each(["dogamiZone7", "dogamiAssembly42", "DOGAMI2019", "dogami_zone", "DOGAMIZONE7"])(
    "recognizes %s in input metadata, feature IDs and nested citations", async (marker) => {
      await editInput("sources.json", (data) => { data.inputs["ways.geojson"].dataset = marker; });
      await expect.soft(buildPack({ inputDir, outDir: join(directory, "input-marker"), builtAt }))
        .rejects.toThrow(/DOGAMI data cannot be stored/);
      await editInput("sources.json", (data) => { data.inputs["ways.geojson"].dataset = "Synthetic road data"; });

      const { features } = await json(join(inputDir, "zones.geojson"));
      await editInput("zones.geojson", (data) => { data.features[0].id = marker; });
      await expect.soft(buildPack({ inputDir, outDir: join(directory, "feature-id"), builtAt }))
        .rejects.toThrow(/DOGAMI data found without a DOGAMI source declaration/);
      await editInput("zones.geojson", (data) => {
        data.features[0].id = features[0].id;
        data.features[0].properties.source = { citation: marker };
      });
      await expect(buildPack({ inputDir, outDir, builtAt }))
        .rejects.toThrow(/DOGAMI data found without a DOGAMI source declaration/);
    },
  );

  it("allows Pseudogami in input metadata, feature IDs and nested citations", async () => {
    await editInput("sources.json", (data) => { data.inputs["ways.geojson"].dataset = "Pseudogami"; });
    await editInput("zones.geojson", (data) => {
      data.features[0].id = "Pseudogami";
      data.features[0].properties.source = { citation: "Pseudogami" };
    });
    await expect(buildPack({ inputDir, outDir, builtAt })).resolves.toBeDefined();
  });

  it("rejects an origin:other ODbL-1.0 input with a nested DOGAMI reference (A13)", async () => {
    const path = "waterways.geojson";
    await editInput("sources.json", (data) => {
      data.inputs[path] = {
        ...data.inputs["ways.geojson"], id: "third-party-odbl-waterways", origin: "other",
        dataset: "Third-party ODbL waterways", license: "ODbL-1.0",
        pinnedUrl: "https://example.invalid/20261203/" + path,
      };
    });
    await writeFile(join(inputDir, path), JSON.stringify({
      type: "FeatureCollection", features: [{
        type: "Feature", id: "creek-1", properties: { links: [{ ref: "dogami-assembly-1" }] },
        geometry: { type: "LineString", coordinates: [[-123.95, 45.99], [-123.90, 45.99]] },
      }],
    }));
    await expect(buildPack({ inputDir, outDir })).rejects.toThrow(/waterways\.geojson.*DOGAMI cross-reference/);
  });

  it.each(["basemap.pmtiles", "topo.pmtiles"])("rejects declared DOGAMI layers in OSM-origin %s", async (path) => {
    await editInput("sources.json", (data) => {
      data.inputs[path].origin = "osm";
      data.inputs[path].layers.push("dogami-tsunami");
    });
    for (const distribution of ["public", "local"] as const) {
      await expect(buildPack({ inputDir, outDir, distribution }))
        .rejects.toThrow(/DOGAMI data cannot be stored in an OSM derivative database/);
    }
  });

  it.each([
    ["ways.geojson", "https://download.geofabrik.de/north-america/us/oregon-latest.osm.pbf"],
    ["basemap.pmtiles", "https://build.protomaps.com/latest.pmtiles"],
    ["basemap.pmtiles", "https://build.protomaps.com/oregon.pmtiles"],
  ])("rejects undated or mutable URLs for %s", async (path, pinnedUrl) => {
    await editInput("sources.json", (data) => { data.inputs[path].pinnedUrl = pinnedUrl; });
    await expect(buildPack({ inputDir, outDir })).rejects.toThrow(/requires a pinned source URL/);
  });

  it("records dates and separately hashes prepared inputs and pinned upstream archives", async () => {
    await editInput("sources.json", (data) => {
      data.inputs["basemap.pmtiles"].pinnedUrl = "https://build.protomaps.com/20261203.pmtiles";
      Object.assign(data.inputs["ways.geojson"], {
        pinnedUrl: "https://download.geofabrik.de/north-america/us/oregon-261203.osm.pbf",
        archivePath: "archives/oregon-261203.osm.pbf", archiveSha256: "a".repeat(64), archiveBytes: 500_123,
      });
    });
    const { manifest } = await buildPack({ inputDir, outDir, builtAt });
    expect(manifest.sources.find(({ id }) => id === "synthetic-ways")?.input).toMatchObject({
      archivePath: "archives/oregon-261203.osm.pbf", archiveSha256: "a".repeat(64), archiveBytes: 500_123,
    });
    expect(manifest.sources.find(({ id }) => id === "synthetic-basemap")?.input?.pinnedUrl)
      .toBe("https://build.protomaps.com/20261203.pmtiles");
  });

  it("rejects missing elevation rather than dropping a safety edge", async () => {
    await editInput("elevation.json", (data) => { data.rows = data.rows.map((row: number[]) => row.map(() => null)); });
    await expect(buildPack({ inputDir, outDir })).rejects.toThrow(/Missing elevation at a routing node/);
  });

  it("trims H files first while preserving class-S payloads", async () => {
    const original = await buildPack({ inputDir, outDir, builtAt });
    await truncate(join(inputDir, "topo.pmtiles"), PACK_BUDGET_BYTES);
    const trimmed = await buildPack({ inputDir, outDir: join(directory, "trimmed"), builtAt });
    expect(trimmed.report.trimmed).toMatchObject([{ path: "topo.pmtiles", class: "H" }]);
    expect(trimmed.report.budget.originalBytes).toBeGreaterThan(PACK_BUDGET_BYTES);
    expect(trimmed.report.budget.ok).toBe(true);
    expect(trimmed.manifest.files.filter(({ class: kind, path }) => kind === "S" && path !== "attribution.json"))
      .toEqual(original.manifest.files.filter(({ class: kind, path }) => kind === "S" && path !== "attribution.json"));
  });

  it("credits an optional hillshade separately and trims it under budget pressure", async () => {
    const path = "hillshade.pmtiles";
    const credit = "Synthetic hillshade derived from the elevation grid";
    await copyFile(join(inputDir, "topo.pmtiles"), join(inputDir, path));
    await editInput("sources.json", (data) => {
      data.inputs[path] = { ...data.inputs["topo.pmtiles"], id: "synthetic-hillshade", origin: "elevation",
        dataset: "Synthetic hillshade", attribution: credit, layers: ["hillshade"],
        pinnedUrl: "https://example.invalid/20261203/" + path, archivePath: path };
    });
    const original = await buildPack({ inputDir, outDir, builtAt });
    const attribution = await json(join(outDir, "attribution.json"));
    expect(attribution.sources).toContainEqual(expect.objectContaining({ files: [path], attribution: credit }));
    expect(original.manifest.files.find((file) => file.path === path)).toMatchObject({ class: "H", attribution: credit });
    expect(await readFile(join(outDir, path))).toEqual(await readFile(join(inputDir, path)));

    await truncate(join(inputDir, path), PACK_BUDGET_BYTES);
    const trimmed = await buildPack({ inputDir, outDir: join(directory, "trimmed"), builtAt });
    expect(trimmed.report.trimmed).toMatchObject([{ path, class: "H" }]);
    expect(trimmed.report.budget.ok).toBe(true);
    expect(await readdir(trimmed.outDir)).not.toContain(path);
    const trimmedCredits = await json(join(trimmed.outDir, "attribution.json"));
    expect(JSON.stringify(trimmedCredits)).not.toContain(path);
    expect(JSON.stringify(trimmed.manifest.sources)).not.toContain("synthetic-hillshade");
    expect(JSON.stringify(trimmed.manifest.attribution)).not.toContain("synthetic-hillshade");
    expect(trimmed.manifest.files.filter(({ class: kind, path }) => kind === "S" && path !== "attribution.json"))
      .toEqual(original.manifest.files.filter(({ class: kind, path }) => kind === "S" && path !== "attribution.json"));
  });

  it("removes trimmed basemap and its WorldCover and ODbL credits from shipped metadata", async () => {
    await truncate(join(inputDir, "basemap.pmtiles"), PACK_BUDGET_BYTES);
    const { manifest, report, auditDir } = await buildPack({ inputDir, outDir, builtAt });
    expect(report.trimmed).toMatchObject([{ path: "basemap.pmtiles" }]);
    const attribution = await json(join(outDir, "attribution.json"));
    expect(attribution.sources).toEqual(JSON.parse(JSON.stringify(manifest.attribution)));
    for (const entries of [manifest.sources, manifest.attribution!, attribution.sources, report.attribution]) {
      expect(entries.map(({ id }: { id: string }) => id)).not.toContain("synthetic-basemap");
      expect(entries.map(({ id }: { id: string }) => id)).not.toContain("esa-worldcover");
      expect(JSON.stringify(entries)).not.toContain("basemap.pmtiles");
    }
    expect(manifest.files.find(({ path }) => path === "attribution.json")).toMatchObject({ class: "S" });
    expect(manifest.files.find(({ path }) => path === "graph.json")?.offer).toContain("graph.json");
    const sourceAudit = await json(join(auditDir, "source-manifest.json"));
    expect(sourceAudit.sources).toContainEqual(expect.objectContaining({
      id: "synthetic-basemap", status: "trimmed: pack budget",
    }));
    const reader = createPackReader(source(outDir));
    await expect(reader.verifyFiles(await reader.readManifest())).resolves.toEqual({ ok: true });
  });

  it.each([[undefined], [[]], [["hillshade"]]])("avoids WorldCover credit for raster hillshade with layers %j", async (layers) => {
    const path = "hillshade.pmtiles";
    const metadata = Buffer.from('{"name":"synthetic raster hillshade"}');
    const header = Buffer.alloc(127);
    header.write("PMTiles");
    header[7] = 3;
    header.writeBigUInt64LE(127n, 24);
    header.writeBigUInt64LE(BigInt(metadata.length), 32);
    header[97] = 1;
    header[99] = 2;
    await writeFile(join(inputDir, path), Buffer.concat([header, metadata]));
    await editInput("sources.json", (data) => {
      data.inputs[path] = { ...data.inputs["topo.pmtiles"], id: "synthetic-hillshade", layers };
    });
    const { manifest } = await buildPack({ inputDir, outDir, builtAt });
    expect(manifest.files.find((file) => file.path === path)?.landcoverDetected).toBe(false);
    expect(manifest.attribution?.find(({ id }) => id === "esa-worldcover")?.files)
      .toEqual(["basemap.pmtiles (landcover layer)"]);
  });

  it.each([["6/9", "6 and 9"], ["6, 9, and 12", "6, 9, and 12"]])(
    "writes DOGAMI source credit for layer list %s with sentence punctuation", async (list, credit) => {
      await editInput("sources.json", (data) => {
        Object.assign(data.inputs["zones.geojson"], {
          origin: "dogami", dataset: "OTGC-1.0 zones, layers " + list, attribution: "Evacuation data from DOGAMI",
        });
      });
      const { manifest } = await buildPack({ inputDir, outDir, builtAt });
      expect(manifest.sources[0].attribution).toBe("Evacuation data from DOGAMI. Source layers " + credit + ".");
    },
  );

  it("fails with an audit report when mandatory files exceed the budget", async () => {
    await editInput("safe-points.geojson", (data) => { data.features[0].properties.name = "n".repeat(PACK_BUDGET_BYTES); });
    await expect(buildPack({ inputDir, outDir })).rejects.toThrow(/budget-exceeded/);
    await expect(readdir(outDir)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await json(join(outDir + ".audit", "build-report.json"))).toMatchObject({
      budget: { ok: false }, invariants: { ok: false, failures: [{ code: "budget-exceeded" }] },
    });
  });
});

it.skipIf(!seasideGoldenInput)("matches the prepared Seaside pre-change golden manifest apart from disclaimerSet", { timeout: 0 }, async () => {
  const { manifest } = await buildPack({
    inputDir: seasideGoldenInput!, outDir, builtAt, packId: "seaside-or", bounds: FIXTURE_BOUNDS, distribution: "local",
  });
  expect(manifest.sources.filter(({ disclaimerSet }) => disclaimerSet === "dogami-or").map(({ id }) => id))
    .toEqual(["dogami-otgc1-zones", "dogami-o1319-assembly", "dogami-o1502-routes", "dogami-otgc1-wave-arrival"]);
  const fromDisk = await json(join(outDir, "manifest.json"));
  for (const entry of fromDisk.sources) delete entry.disclaimerSet;
  const sha256 = createHash("sha256").update(JSON.stringify(fromDisk) + "\n").digest("hex");
  expect(sha256).toBe("aa331d093cb2a7fa792de0579247e0cad9578c670d2aebd1d47b62c6396f1172");
});

describe("build-side signing and device trust", () => {
  it("imports the operator's bundled public key and verifies a pack signed with a separately trusted ephemeral key", async () => {
    const bundled = await loadTrustedPackKeys();
    expect(bundled.get("evacup-pack-b77d1125a099")).toMatchObject({ type: "public", usages: ["verify"] });
    const { entry, signing } = ephemeralSigner();
    const unsigned = await buildPack({ inputDir, outDir, builtAt });
    const signed = await buildPack({ inputDir, outDir: join(directory, "signed"), builtAt, signing });
    const verifySignature = createEd25519Verifier(await loadTrustedPackKeys([entry]));
    const reader = createPackReader(source(signed.outDir), { verifySignature });
    const manifest = await reader.readManifest();
    expect(manifest).toEqual(signed.manifest);
    expect(manifest.signature).toMatchObject({ algorithm: "Ed25519", keyId: entry.keyId });
    expect(await reader.verifyFiles(manifest)).toEqual({ ok: true });
    expect(signed.report.budget.manifestBytes).toBe((await readFile(join(signed.outDir, "manifest.json"))).byteLength);
    for (const { path } of unsigned.manifest.files) {
      expect(await readFile(join(signed.outDir, path))).toEqual(await readFile(join(unsigned.outDir, path)));
    }
    await expect(createPackReader(source(unsigned.outDir), { verifySignature }).readManifest())
      .rejects.toMatchObject({ reason: "unsigned" });
  });

  it("rejects a wrong key, tampered content and unsigned changes to v2 provenance and distribution", async () => {
    const { entry, signing } = ephemeralSigner();
    const signed = await buildPack({ inputDir, outDir, builtAt, signing });
    const wrongKey = ephemeralSigner(entry.keyId).entry;
    const wrong = createEd25519Verifier(await loadTrustedPackKeys([wrongKey]));
    await expect(createPackReader(source(outDir), { verifySignature: wrong }).readManifest())
      .rejects.toMatchObject({ reason: "invalid" });
    expect(await readFile(join(outDir, "basemap.pmtiles"))).toEqual(await readFile(join(inputDir, "basemap.pmtiles")));
    const verifySignature = createEd25519Verifier(await loadTrustedPackKeys([entry]));
    const { manifest } = signed;
    for (const changed of [
      { ...manifest, distribution: "local-only" as const },
      { ...manifest, files: manifest.files.map((file) => ({ ...file, license: "CC0" })) },
      { ...manifest, sources: manifest.sources.map((entry) => !entry.input ? entry : {
        ...entry, input: { ...entry.input, pinnedUrl: "https://example.invalid/2025-01-01" },
      }) },
    ]) {
      await expect(createPackReader(source(outDir, changed), { verifySignature }).readManifest())
        .rejects.toMatchObject({ reason: "invalid" });
    }
    const graph = await readFile(join(outDir, "graph.json"));
    graph[2] ^= 1;
    await writeFile(join(outDir, "graph.json"), graph);
    const reader = createPackReader(source(outDir), { verifySignature });
    await expect(reader.loadGraph()).rejects.toThrow(/hash-mismatch/);
    expect(await readFile(join(outDir, "graph.json"))).toEqual(graph);
  });

  it("persists the last verified build and rejects older packs with a new reader and adapter", async () => {
    const { entry, signing } = ephemeralSigner();
    const verifySignature = createEd25519Verifier(await loadTrustedPackKeys([entry]));
    const old = await buildPack({ inputDir, outDir, builtAt, signing });
    const newer = await buildPack({ inputDir, outDir: join(directory, "newer"), builtAt: later, signing });
    const disk = new Map<string, string>();
    const reader = createPackReader(source(newer.outDir), { verifySignature, rollbackStore: memoryRollbackStore(disk) });
    await expect(reader.readManifest()).resolves.toMatchObject({ builtAt: later });
    expect(disk.get("seaside-or")).toBe(later);
    const restarted = createPackReader(source(old.outDir), { verifySignature, rollbackStore: memoryRollbackStore(disk) });
    await expect(restarted.readManifest()).rejects.toThrow(/predates the trusted minimum/);
    await expect(restarted.verifySignature(old.manifest)).resolves.toBe(false);
  });

  it("never raises the persisted floor for an unsigned, forged or damaged pack", async () => {
    const { entry, signing } = ephemeralSigner();
    const verifySignature = createEd25519Verifier(await loadTrustedPackKeys([entry]));
    const unsigned = await buildPack({ inputDir, outDir, builtAt: later });
    const signed = await buildPack({ inputDir, outDir: join(directory, "signed"), builtAt: later, signing });
    const disk = new Map<string, string>([["seaside-or", builtAt]]);
    const options = { verifySignature, rollbackStore: memoryRollbackStore(disk), allowUnsigned: true };
    await expect(createPackReader(source(unsigned.outDir), options).readManifest()).resolves.toMatchObject({ builtAt: later });
    const forged = { ...signed.manifest, region: "FORGED" };
    await expect(createPackReader(source(signed.outDir, forged), options).readManifest()).rejects.toMatchObject({ reason: "invalid" });
    await writeFile(join(signed.outDir, "topo.pmtiles"), "bad");
    await expect(createPackReader(source(signed.outDir), options).readManifest()).rejects.toThrow(/size-mismatch/);
    expect(disk.get("seaside-or")).toBe(builtAt);
  });

  it("rejects a pack if a concurrent acceptance advanced the floor after its initial check", async () => {
    const { entry, signing } = ephemeralSigner();
    const verifySignature = createEd25519Verifier(await loadTrustedPackKeys([entry]));
    const old = await buildPack({ inputDir, outDir, builtAt, signing });
    const newer = await buildPack({ inputDir, outDir: join(directory, "newer"), builtAt: later, signing });
    const disk = new Map<string, string>();
    const rollbackStore = memoryRollbackStore(disk);
    const readOld = source(old.outDir);
    const readBytes = readOld.getBytes;
    readOld.getBytes = async (path) => {
      if (path === "zones.json") {
        await createPackReader(source(newer.outDir), { verifySignature, rollbackStore }).readManifest();
      }
      return readBytes(path);
    };
    await expect(createPackReader(readOld, { verifySignature, rollbackStore }).readManifest()).rejects.toThrow(/trusted minimum/);
    expect(disk.get("seaside-or")).toBe(later);
  });
});
