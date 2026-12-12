import { createHash, generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import {
  AREA_NAMES_PATH, createEd25519Verifier, createPackReader, haversineDistance, loadTrustedPackKeys, nameArea, pointInPolygon,
} from "@evacup/core";
import type { BBox, LinearRing, LngLat, PackSource } from "@evacup/core";
import { buildCensusAreaNames, distanceToPackBounds } from "../src/census-area-names.js";
import { censusState, readGazetteer, stripPlaceSuffix } from "../src/census-places.js";
import { readCountyShapefile } from "../src/census-shapefile.js";
import { readGnisPlaces } from "../src/gnis-places.js";
import { buildPack } from "../src/index.js";
import { censusInputPaths } from "../src/inputs.js";

const FIXTURE_BOUNDS: BBox = (JSON.parse(
  readFileSync(fileURLToPath(new URL("../../../fixtures/pack-builder/sources.json", import.meta.url)), "utf8"),
) as { bounds: BBox }).bounds;

const digest = (data: Buffer) => createHash("sha256").update(data).digest("hex");
const fields = [
  ["STATEFP", 2], ["COUNTYFP", 3], ["GEOID", 5], ["NAME", 28], ["NAMELSAD", 32], ["STUSPS", 2],
] as const;

function rectangle(west: number, south: number, east: number, north: number): LngLat[] {
  return [[west, south], [west, north], [east, north], [east, south], [west, south]];
}

const shell = rectangle(-123.96, 45.95, -123.87, 46.04);
const hole = rectangle(-123.93, 45.98, -123.91, 46).reverse();
const island = rectangle(-123.8, 46.10, -123.75, 46.15);
const county = { code: "007", name: "Rivière", label: "Rivière County", rings: [hole, island, shell] };

interface SyntheticCounty {
  code: string;
  name: string;
  label: string;
  rings: readonly LinearRing[];
}

function shapeHeader(file: Buffer) {
  file.writeInt32BE(9994, 0);
  file.writeInt32BE(file.length / 2, 24);
  file.writeInt32LE(1000, 28);
  file.writeInt32LE(5, 32);
  [-180, -90, 180, 90].forEach((value, index) => file.writeDoubleLE(value, 36 + 8 * index));
}

function shapeRecord(rings: readonly LinearRing[]): Buffer {
  const points = rings.flat();
  const file = Buffer.alloc(44 + 4 * rings.length + 16 * points.length);
  const xs = points.map(([x]) => x);
  const ys = points.map(([, y]) => y);
  file.writeInt32LE(5, 0);
  [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]
    .forEach((value, index) => file.writeDoubleLE(value, 4 + 8 * index));
  file.writeInt32LE(rings.length, 36);
  file.writeInt32LE(points.length, 40);
  let start = 0;
  for (const [index, ring] of rings.entries()) {
    file.writeInt32LE(start, 44 + 4 * index);
    start += ring.length;
  }
  for (const [index, [x, y]] of points.entries()) {
    const offset = 44 + 4 * rings.length + 16 * index;
    file.writeDoubleLE(x, offset);
    file.writeDoubleLE(y, offset + 8);
  }
  return file;
}

function shapefile(counties: readonly SyntheticCounty[]): [Buffer, Buffer, Buffer] {
  const records = counties.map(({ rings }) => shapeRecord(rings));
  const shp = Buffer.alloc(100 + records.reduce((sum, record) => sum + 8 + record.length, 0));
  const shx = Buffer.alloc(100 + 8 * records.length);
  shapeHeader(shp);
  shapeHeader(shx);
  let start = 100;
  for (const [index, record] of records.entries()) {
    shp.writeInt32BE(index + 1, start);
    shp.writeInt32BE(record.length / 2, start + 4);
    record.copy(shp, start + 8);
    shx.writeInt32BE(start / 2, 100 + 8 * index);
    shx.writeInt32BE(record.length / 2, 104 + 8 * index);
    start += 8 + record.length;
  }

  const dbfHeader = 33 + 32 * fields.length;
  const rowSize = 1 + fields.reduce((sum, [, width]) => sum + width, 0);
  const dbf = Buffer.alloc(dbfHeader + rowSize * records.length + 1);
  dbf[0] = 3;
  dbf.writeUInt32LE(records.length, 4);
  dbf.writeUInt16LE(dbfHeader, 8);
  dbf.writeUInt16LE(rowSize, 10);
  for (const [index, [name, width]] of fields.entries()) {
    const offset = 32 + 32 * index;
    dbf.write(name, offset);
    dbf[offset + 11] = 0x43;
    dbf[offset + 16] = width;
  }
  dbf[dbfHeader - 1] = 0x0d;
  dbf[dbf.length - 1] = 0x1a;
  for (const [index, { code, name, label }] of counties.entries()) {
    const row = dbfHeader + index * rowSize;
    dbf.fill(0x20, row, row + rowSize);
    const values = ["41", code, "41" + code, name, label, "OR"];
    let offset = row + 1;
    for (const [field, [, width]] of fields.entries()) {
      dbf.write(values[field], offset, width);
      offset += width;
    }
  }
  return [shp, dbf, shx];
}

function gazetteer(rows: readonly string[] = []): Buffer {
  return Buffer.from(["USPS\tGEOID\tANSICODE\tNAME\tLSAD\tFUNCSTAT\tINTPTLAT\tINTPTLONG   ", ...rows].join("\r\n") + "\r\n");
}

const syntheticPlaces = gazetteer([
  "OR\t4100009\tignored\tOutside city\t25\tA\t46.268\t-123.92   ",
  "WA\t5300001\tignored\tNorth CDP\t57\tS\t46.267\t-123.92   ",
  "OR\t4100001\tignored\tCentral city\t25\tA\t45.9950001\t-123.9150001  ",
  "OR\t4100002\tignored\tFiltered village\t47\tI\t45.99\t-123.92   ",
]);

const gnisHeader = "feature_id|feature_name|feature_class|state_name|prim_lat_dec|prim_long_dec|source_lat_dec|source_long_dec";
function gnisText(...rows: string[]): Buffer {
  return Buffer.from("\uFEFF" + [gnisHeader, ...rows].join("\r\n") + "\r\n");
}

it("scales county simplification and sliver area at the county latitude", () => {
  const bulge: LngLat = [-123.9624, 46];
  const exterior: LinearRing = [
    [-123.96, 45.97], bulge, [-123.96, 46.03], [-123.88, 46.03], [-123.88, 45.97], [-123.96, 45.97],
  ];
  const sliver = rectangle(-123.92, 45.99, -123.9185, 45.9915).reverse();
  const inputs = [gazetteer(), ...shapefile([{ ...county, rings: [exterior, sliver] }])] as const;
  const { counties: [result] } = buildCensusAreaNames(inputs, FIXTURE_BOUNDS);
  expect.soft(result.geometry.coordinates).toHaveLength(1);
  expect((result.geometry.coordinates[0] as LinearRing)).not.toContainEqual(bulge);
});

const syntheticGnis = [
  { path: "gnis/DomesticNames_OR.txt", bytes: gnisText(
    "10|Pine   Corner|Populated Place|Oregon|45.95|-123.95|1|2",
    "11|CENtral's|Populated Place|Oregon|45.99|-123.92||",
    "12|Central|Populated Place|Washington|45.99|-123.92||",
    "13|Central|Populated Place|Oregon|46.07|-123.915||",
    "14|Old Town (HiStOrIcAl)|Populated Place|Oregon|46|-123.91||",
    "15|Stream Name|Stream|Oregon|46|-123.91||",
    "16|Bad Point|Populated Place|Oregon|0|-123.91||",
    "17|Bad Point|Populated Place|Oregon|46|0||",
    "18|Bad Point|Populated Place|Oregon|91|-123.91||",
    "19|Bad Point|Populated Place|Oregon|bad|-123.91||",
    "20|Bad Point|Populated Place|Oregon|46|181||",
    "21|Far Away|Populated Place|Oregon|46.268|-123.92||",
    "22|Outside|Populated Place|Oregon|46.267|-123.92||",
    "23|Pine Corner|Populated Place|Oregon|46.03|-123.95||",
  ) },
  { path: "gnis/DomesticNames_WA.txt", bytes: gnisText(
    "9|pine corner|Populated Place|Oregon|45.9499999|-123.9499999|1|2",
    "24|pine corner|Populated Place|Washington|45.9499999|-123.9499999||",
  ) },
];

it("filters GNIS classes, historical names, invalid primary points, and out-of-range places, then dedupes by state and distance", () => {
  const inputs = [syntheticPlaces, ...shapefile([county])] as const;
  const data = buildCensusAreaNames(inputs, FIXTURE_BOUNDS, syntheticGnis);
  expect(data).toEqual(buildCensusAreaNames(inputs, FIXTURE_BOUNDS, [...syntheticGnis].reverse()));
  expect(data.places.map(({ geoid }) => geoid)).toEqual([
    "4100001", "5300001", "gnis:12", "gnis:13", "gnis:23", "gnis:24", "gnis:9",
  ]);
  expect(data.places.at(-1)).toEqual({
    geoid: "gnis:9", name: "pine corner", state: "Oregon", kind: "populated place",
    lat: 45.9499999, lon: -123.9499999, source: "gnis",
  });
  const result = nameArea([-123.9499999, 45.9499999], data, "Test region");
  // The Washington duplicate is within the one-centimetre naming tie band.
  expect(result).toMatchObject({ kind: "town", id: "gnis:9", display: "pine corner, Oregon", distanceM: 0 });
});

it.each([
  [Buffer.from([0xff]), /GNIS UTF-8/],
  [Buffer.from("feature_id|feature_name"), /GNIS header/],
  [gnisText("1|Broken|Populated Place|Oregon|45.9|-123.9"), /GNIS row 2/],
  [gnisText("0|Broken|Populated Place|Oregon|45.9|-123.9||"), /GNIS row 2/],
] as const)("rejects malformed GNIS inputs %#", (bytes, error) => {
  expect(() => readGnisPlaces(bytes, "gnis/DomesticNames_OR.txt")).toThrow(error);
});

it("reads a synthetic .shp, .dbf, and .shx with a hole before its exterior and separate islands", () => {
  const [record] = Array.from(readCountyShapefile(...shapefile([county])));
  expect(record.attributes).toMatchObject({ GEOID: "41007", NAME: "Rivière", NAMELSAD: "Rivière County" });
  expect(record.geometry).toEqual({ type: "MultiPolygon", coordinates: [[island], [shell, hole]] });
  expect(pointInPolygon([-123.92, 45.99], record.geometry)).toBe(false);
  expect(pointInPolygon([-123.89, 45.98], record.geometry)).toBe(true);
  expect(pointInPolygon([-123.77, 46.13], record.geometry)).toBe(true);
});

it.each([
  { file: 0, offset: 24, value: 16, error: /\.shp length/ },
  { file: 0, offset: 144, value: 0x7fffffff, error: /part or point lengths/ },
  { file: 0, offset: 152, value: -1, error: /first part/ },
  { file: 1, offset: 4, value: -1, error: /\.dbf row count/ },
  { file: 2, offset: 100, value: -1, error: /indexed bounds/ },
])("rejects malformed shapefile record %#", ({ file, offset, value, error }) => {
  const input = shapefile([county]);
  if (file === 1 || offset === 144 || offset === 152) input[file].writeInt32LE(value, offset);
  else input[file].writeInt32BE(value, offset);
  expect(() => Array.from(readCountyShapefile(...input))).toThrow(error);
});

it.each([0, 1, 2])("rejects truncation in shapefile member %#", (file) => {
  const input = shapefile([county]);
  input[file] = input[file].subarray(0, input[file].length - 2);
  expect(() => Array.from(readCountyShapefile(...input))).toThrow(/Invalid Census county/);
});

it("rejects holes outside every shell", () => {
  const shape = shapefile([{ ...county, rings: [shell, rectangle(-123.82, 46.1, -123.81, 46.11).reverse()] }]);
  expect(() => Array.from(readCountyShapefile(...shape))).toThrow(/interior ring outside/);
});

it.each([
  ["Townsville city", "25", "Townsville", "city"],
  ["Borough borough", "21", "Borough", "borough"],
  ["Inlet town", "43", "Inlet", "town"],
  ["New Village village", "47", "New Village", "village"],
  ["Port city and borough", "53", "Port", "city and borough"],
  ["Shore CDP", "57", "Shore", "CDP"],
  ["Central zona urbana", "62", "Central", "zona urbana"],
  ["Central comunidad", "55", "Central", "comunidad"],
  ["White City metro township", "35", "White City", "metro township"],
  ["Harbour municipality", "37", "Harbour", "municipality"],
  ["Kept City", "00", "Kept City", "place"],
  ["Union unified government", "UG", "Union", "unified government"],
  ["Union consolidated government", "CG", "Union", "consolidated government"],
  ["Union metropolitan government", "MG", "Union", "metropolitan government"],
  ["Union urban county", "UC", "Union", "urban county"],
  ["Union corporation", "CN", "Union", "corporation"],
])("strips the legal suffix from %s using LSAD %s", (raw, lsad, name, kind) => {
  expect(stripPlaceSuffix(raw, lsad)).toEqual({ name, kind });
});

it("fails loudly on unknown codes, mismatched suffixes, and invalid jurisdiction codes", () => {
  expect(() => stripPlaceSuffix("Elsewhere city", "99")).toThrow(/Unknown Census place LSAD 99/);
  expect(() => stripPlaceSuffix("Elsewhere city", "43")).toThrow(/NAME does not match LSAD/);
  expect(() => censusState("OR", "53")).toThrow(/inconsistent Census state/);
  expect(censusState("MP", "69")).toBe("Commonwealth of the Northern Mariana Islands");
  expect(censusState("PR", "72")).toBe("Puerto Rico");
  expect(readGazetteer(syntheticPlaces).map(({ geoid }) => geoid)).toEqual(["4100009", "5300001", "4100001"]);
});

it("uses the spherical nearest point on a meridian and handles longitude wrapping", () => {
  expect(distanceToPackBounds([25, 72], [0, 70, 20, 74])).toBeLessThan(haversineDistance([25, 72], [20, 72]));
  expect(distanceToPackBounds([179.9, 1], [-180, 0, -179, 2])).toBeLessThan(12_000);
  expect(distanceToPackBounds([20, 72], [0, 70, 20, 74])).toBe(0);
});

function fileSource(root: string): PackSource {
  return {
    getBytes: (path) => readFile(join(root, path)),
    async getRange(path, start, end) {
      return (await this.getBytes(path)).slice(start, end);
    },
  };
}

const builtAt = "2026-12-05T20:00:00Z";
const attribution = "U.S. Census Bureau, 2024 Gazetteer and Cartographic Boundary Files.";
const license = "U.S. Government work, no copyright (17 U.S.C. 105)";
const gnisAttribution = "U.S. Geological Survey, Geographic Names Information System (GNIS)";

function gnisSource(id: string, bytes: Buffer) {
  return {
    origin: "gnis", id, dataset: "Test " + id, version: "1", license, attribution: gnisAttribution, retrievedAt: builtAt,
    pinnedUrl: "https://example.invalid/" + id + ".zip", archivePath: id + ".zip",
    archiveSha256: "2".repeat(64), archiveBytes: bytes.length + 100, sha256: digest(bytes),
  };
}

it("builds deterministic, signed optional labels with bbox selection and rejects tampering", async () => {
  const root = await mkdtemp(join(tmpdir(), "evacup-census-test-"));
  try {
    const inputDir = join(root, "input");
    await cp(new URL("../../../fixtures/pack-builder/", import.meta.url), inputDir, { recursive: true });
    const { publicKey, privateKey } = generateKeyPairSync("ed25519");
    const keyId = "ephemeral-census-test";
    const verifySignature = createEd25519Verifier(await loadTrustedPackKeys([{
      keyId, algorithm: "Ed25519", publicKeySpkiBase64: publicKey.export({ type: "spki", format: "der" }).toString("base64"),
      createdAt: builtAt, purpose: "Synthetic area names test",
    }]));
    const options = { inputDir, builtAt, distribution: "local", signing: { keyId, loadKey: () => privateKey } } as const;
    const oldDir = join(root, "old");
    const old = await buildPack({ ...options, outDir: oldDir });
    const oldSource = fileSource(oldDir);
    const oldReader = createPackReader(oldSource, { verifySignature });
    expect(old.manifest.areaNames).toBeUndefined();
    expect((await readdir(oldDir)).includes(AREA_NAMES_PATH)).toBe(false);
    await expect(oldReader.verifySignature(await oldReader.readManifest())).resolves.toBe(true);
    await expect(oldReader.verifyFiles(await oldReader.readManifest())).resolves.toEqual({ ok: true });
    await expect(oldReader.loadAreaNames()).resolves.toBeUndefined();
    await expect(oldReader.loadGraph()).resolves.toMatchObject({ nodes: expect.any(Array) });

    const censusDir = join(inputDir, "census");
    await mkdir(censusDir);
    await writeFile(join(inputDir, censusInputPaths[0]), syntheticPlaces);
    await expect(buildPack({ ...options, outDir: join(root, "partial") })).rejects.toThrow(/requires both the Gazetteer/);

    const crossing = { code: "003", name: "Crossing", label: "Crossing County",
      rings: [rectangle(-124.1, 46.01, -123.7, 46.02)] };
    const holeAroundPack = { code: "015", name: "Hollow", label: "Hollow County",
      rings: [rectangle(-124.2, 45.8, -123.6, 46.2), rectangle(-124.1, 45.9, -123.7, 46.1).reverse()] };
    const outside = { code: "023", name: "Out", label: "Out County", rings: [rectangle(-124, 46.11, -123.8, 46.15)] };
    const touching = { code: "001", name: "Touching", label: "Touching County",
      rings: [rectangle(-124, 46.05, -123.98, 46.1)] };
    const censusBytes = [syntheticPlaces, ...shapefile([outside, county, touching, holeAroundPack, crossing])];
    const configPath = join(inputDir, "sources.json");
    const config = JSON.parse(await readFile(configPath, "utf8"));
    for (const [index, path] of censusInputPaths.entries()) {
      await writeFile(join(inputDir, path), censusBytes[index]);
      config.inputs[path] = {
        origin: "census", id: "test-census-" + index, dataset: index === 0 ? "Test places" : "Test counties",
        version: "2024", license, attribution, retrievedAt: builtAt, pinnedUrl: "https://example.invalid/census-2024.zip",
        archivePath: "census-2024.zip", archiveSha256: "1".repeat(64), archiveBytes: 1234, sha256: digest(censusBytes[index]),
      };
    }
    await writeFile(configPath, JSON.stringify(config));
    const firstDir = join(root, "first");
    const secondDir = join(root, "second");
    const { manifest } = await buildPack({ ...options, outDir: firstDir });
    const second = await buildPack({ ...options, outDir: secondDir });
    expect(manifest.areaNames).toBe(AREA_NAMES_PATH);
    expect(manifest).toEqual(second.manifest);
    const content = await readFile(join(firstDir, AREA_NAMES_PATH));
    const changed = manifest.files.filter((file) => !old.manifest.files.some(({ path, sha256 }) =>
      file.path === path && file.sha256 === sha256)).map(({ path }) => path);
    expect(changed).toEqual([AREA_NAMES_PATH, "attribution.json"]);
    expect(await readFile(join(secondDir, AREA_NAMES_PATH))).toEqual(content);
    expect(await readFile(join(secondDir, "manifest.json"))).toEqual(await readFile(join(firstDir, "manifest.json")));
    expect(manifest.files).toContainEqual(expect.objectContaining({
      path: AREA_NAMES_PATH, sha256: digest(content), bytes: content.length, class: "H", license, attribution,
    }));
    expect(manifest.attribution?.filter(({ files }) => files.includes(AREA_NAMES_PATH))).toEqual([
      expect.objectContaining({ attribution, files: [AREA_NAMES_PATH] }),
    ]);
    expect(manifest.sources.filter(({ input }) => input?.inputPath.startsWith("census/"))).toHaveLength(4);

    const packSource = fileSource(firstDir);
    const reader = createPackReader(packSource, { verifySignature });
    await expect(reader.verifySignature(await reader.readManifest())).resolves.toBe(true);
    await expect(reader.verifyFiles(await reader.readManifest())).resolves.toEqual({ ok: true });
    const data = await reader.loadAreaNames();
    expect(data?.places).toEqual([
      { geoid: "4100001", name: "Central", state: "Oregon", kind: "city", lat: 45.995, lon: -123.915 },
      { geoid: "5300001", name: "North", state: "Washington", kind: "CDP", lat: 46.267, lon: -123.92 },
    ]);
    expect(data?.counties.map(({ geoid }) => geoid)).toEqual(["41001", "41003", "41007"]);
    const countyGeometry = data?.counties[2]?.geometry;
    expect(countyGeometry?.type).toBe("MultiPolygon");
    expect(pointInPolygon([-123.77, 46.13], countyGeometry!)).toBe(true);
    expect(nameArea([-123.92, 46.05], data, "Test region").display).toBe("Central, Oregon");

    await mkdir(join(inputDir, "gnis"));
    const gnisOnly = JSON.parse(JSON.stringify(config));
    for (const path of censusInputPaths) delete gnisOnly.inputs[path];
    for (const [index, { path, bytes }] of syntheticGnis.entries()) {
      const source = gnisSource("test-gnis-" + index, bytes);
      gnisOnly.inputs[path] = source;
      config.inputs[path] = source;
    }
    const gnisDir = join(root, "signed-gnis");
    await writeFile(configPath, JSON.stringify(config));
    await expect(buildPack({ ...options, outDir: gnisDir })).rejects.toThrow(/Missing or non-regular GNIS input.*DomesticNames_OR/);
    for (const { path, bytes } of syntheticGnis) await writeFile(join(inputDir, path), bytes);
    for (const path of censusInputPaths) await rm(join(inputDir, path));
    await writeFile(configPath, JSON.stringify(gnisOnly));
    await expect(buildPack({ ...options, outDir: gnisDir })).rejects.toThrow(/GNIS input requires the complete pinned Census/);
    for (const [index, path] of censusInputPaths.entries()) await writeFile(join(inputDir, path), censusBytes[index]);
    for (const path of [censusInputPaths[0], syntheticGnis[0].path]) {
      const invalid = { ...config, inputs: { ...config.inputs, [path]: { ...config.inputs[path], disclaimerSet: "wadnr-wa" } } };
      await writeFile(configPath, JSON.stringify(invalid));
      await expect(buildPack({ ...options, outDir: gnisDir })).rejects.toThrow(path + " has an invalid disclaimerSet for its origin");
    }
    await writeFile(configPath, JSON.stringify(config));
    const wrongGnisPath = join(inputDir, syntheticGnis[1].path);
    await writeFile(wrongGnisPath, Buffer.from("wrong"));
    await expect(buildPack({ ...options, outDir: gnisDir })).rejects.toThrow(/GNIS input SHA-256 mismatch.*DomesticNames_WA/);
    await writeFile(wrongGnisPath, syntheticGnis[1].bytes);

    const { manifest: gnisManifest } = await buildPack({ ...options, outDir: gnisDir });
    const gnisReader = createPackReader(fileSource(gnisDir), { verifySignature });
    await expect(gnisReader.verifySignature(await gnisReader.readManifest())).resolves.toBe(true);
    await expect(gnisReader.verifyFiles(await gnisReader.readManifest())).resolves.toEqual({ ok: true });
    expect(gnisManifest.areaNames).toBe(AREA_NAMES_PATH);
    expect(gnisManifest.sources.filter(({ input }) => input?.inputPath.startsWith("gnis/")).map(({ input }) => input)).toEqual(
      syntheticGnis.map(({ path, bytes }, index) => expect.objectContaining({
        inputPath: path, sha256: digest(bytes), archiveSha256: "2".repeat(64),
        pinnedUrl: "https://example.invalid/test-gnis-" + index + ".zip",
      })),
    );
    expect(gnisManifest.attribution?.filter(({ files }) => files.includes(AREA_NAMES_PATH))
      .map(({ attribution }) => attribution)).toEqual([attribution, gnisAttribution]);
    expect((await gnisReader.loadAreaNames())?.places.map(({ source }) => source))
      .toEqual(["census", "census", "gnis", "gnis", "gnis", "gnis", "gnis"]);

    const withoutField = { ...manifest, areaNames: undefined };
    await expect(reader.verifySignature(withoutField)).resolves.toBe(false);
    const invalidClassSource: PackSource = {
      ...packSource,
      getBytes: (path) => path === "manifest.json"
        ? Promise.resolve(Buffer.from(JSON.stringify({
          ...manifest, files: manifest.files.map((file) => file.path === AREA_NAMES_PATH ? { ...file, class: "S" } : file),
        }))) : packSource.getBytes(path),
    };
    await expect(createPackReader(invalidClassSource).readManifest()).rejects.toThrow(/unsupported pack manifest/);

    content[5] ^= 1;
    const labelPath = join(firstDir, AREA_NAMES_PATH);
    await writeFile(labelPath, content);
    await expect(reader.verifyFiles(await reader.readManifest())).resolves.toEqual({
      ok: false, errors: [{ path: AREA_NAMES_PATH, reason: "hash-mismatch" }],
    });
    await expect(reader.loadAreaNames()).rejects.toThrow(/hash-mismatch/);
    await rm(labelPath);
    await expect(reader.loadAreaNames()).resolves.toBeUndefined();
    await expect(reader.verifyFiles(await reader.readManifest())).resolves.toEqual({
      ok: false, errors: [{ path: AREA_NAMES_PATH, reason: "unreadable" }],
    });
    await writeFile(join(inputDir, censusInputPaths[0]), Buffer.from("wrong"));
    await expect(buildPack({ ...options, outDir: join(root, "bad-digest") })).rejects.toThrow(/Census input SHA-256 mismatch/);
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});

const censusDir = process.env.EVACUP_CENSUS_DIR;
it.skipIf(!censusDir)("matches independently calculated 2024 Census Seaside naming vectors", async () => {
  const [txt, shp, dbf, shx] = await Promise.all(censusInputPaths.map((path) => readFile(join(censusDir!, basename(path)))));
  const data = buildCensusAreaNames([txt, shp, dbf, shx], FIXTURE_BOUNDS);
  expect(data.places.map(({ geoid }) => geoid)).toEqual([
    "4103150", "4110850", "4128450", "4137202", "4151450", "4162292", "4165950", "4171800", "4178900",
  ]);
  expect(data.counties.map(({ geoid, name }) => [geoid, name])).toEqual([["41007", "Clatsop County"]]);
  expect(pointInPolygon([-123.915, 45.995], data.counties[0].geometry)).toBe(true);
  // Independent Python haversine calculation from INTPTLAT and INTPTLONG.
  const vectors = [
    ["Seaside centre", [-123.915, 45.995], "4165950", "Seaside, Oregon", 808.80005],
    ["Arch Cape", [-123.9645, 45.7975], "4151450", "Neahkahnie, Oregon", 7494.45294],
    ["Gearhart", [-123.9137, 46.0267], "4128450", "Gearhart, Oregon", 669.01759],
    ["Cannon Beach", [-123.9615, 45.8918], "4110850", "Cannon Beach, Oregon", 430.37092],
    ["Southwest corner", [-123.98, 45.94], "4110850", "Cannon Beach, Oregon", 5977.75127],
    ["Northeast corner", [-123.85, 46.05], "4128450", "Gearhart, Oregon", 5662.99748],
  ] as const;
  for (const [label, point, id, display, distanceM] of vectors) {
    const result = nameArea(point, data, "Seaside, Oregon");
    expect(result, label).toMatchObject({ kind: "town", id, display });
    expect(result.distanceM, label).toBeCloseTo(distanceM, 4);
  }
});

const gnisDir = process.env.EVACUP_GNIS_DIR;
it.skipIf(!censusDir || !gnisDir)("matches the real Seaside GNIS additions and independently calculated naming vectors", async () => {
  const [txt, shp, dbf, shx] = await Promise.all(censusInputPaths.map((path) => readFile(join(censusDir!, basename(path)))));
  const gnis = await Promise.all(["OR", "WA"].map(async (state) => {
    const path = "DomesticNames_" + state + ".txt";
    return { path, bytes: await readFile(join(gnisDir!, path)) };
  }));
  const data = buildCensusAreaNames([txt, shp, dbf, shx], FIXTURE_BOUNDS, gnis);
  expect(data.places.filter(({ source }) => source === "gnis").map(({ geoid, name }) => [geoid, name])).toEqual([
    ["gnis:1117030", "Arch Cape"], ["gnis:1118617", "Carnahan"], ["gnis:1121545", "Hammond"],
    ["gnis:1124138", "Miles Crossing"], ["gnis:1124609", "Neahkahnie Beach"], ["gnis:1127782", "Svensen Junction"],
    ["gnis:1128141", "Tolovana Park"], ["gnis:1129849", "Sunset Beach"], ["gnis:1129904", "Surf Pines"],
    ["gnis:1135995", "Aldervale"], ["gnis:1136261", "Elsie"], ["gnis:1136282", "Fern Hill"],
    ["gnis:1136298", "Fort Stevens"], ["gnis:1136352", "Hamlet"], ["gnis:1136504", "Lukarilla"],
    ["gnis:1136532", "Melville"], ["gnis:1136563", "Navy Heights"], ["gnis:1136599", "Olney"],
    ["gnis:1136836", "Tongue Point Village"], ["gnis:1160499", "Mishawaka"], ["gnis:1511139", "McGowan"],
    ["gnis:1511142", "Megler"], ["gnis:1851765", "Uniontown"],
  ]);
  // Independent Python haversine over the Census and GNIS source coordinates.
  const vectors = [
    ["Arch Cape test point", [-123.9645, 45.7975], "gnis:1117030", "Arch Cape, Oregon", 3507.18672],
    ["Arch Cape primary point", [-123.9620824, 45.8289958], "gnis:1117030", "Arch Cape, Oregon", 0],
    ["Arch Cape village point", [-123.972, 45.8165], "gnis:1117030", "Arch Cape, Oregon", 1587.84163],
    ["Seaside centre", [-123.915, 45.995], "4165950", "Seaside, Oregon", 808.80005],
    ["Gearhart", [-123.9137, 46.0267], "4128450", "Gearhart, Oregon", 669.01759],
    ["Cannon Beach", [-123.9615, 45.8918], "4110850", "Cannon Beach, Oregon", 430.37092],
    ["Southwest corner", [-123.98, 45.94], "4110850", "Cannon Beach, Oregon", 5977.75127],
    ["Northeast corner", [-123.85, 46.05], "gnis:1136532", "Melville, Oregon", 1231.71749],
  ] as const;
  for (const [label, point, id, display, distanceM] of vectors) {
    const result = nameArea(point, data, "Seaside, Oregon");
    expect(result, label).toMatchObject({ kind: "town", id, display });
    expect(result.distanceM, label).toBeCloseTo(distanceM, 4);
  }
});
