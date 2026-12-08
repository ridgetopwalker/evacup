import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { haversineDistance, type AreaNames, type LngLat, type PackManifest, type RoutingGraph } from "@evacup/core";
import { createCoreAdapter } from "../src/adapter/coreAdapter";
import { memoryPackSource } from "../src/adapter/packSource";
import { memoryStore } from "../src/adapter/storage";

export const course: LngLat[] = [
  [-123.921753, 45.971267],
  [-123.921753, 45.976567],
  [-123.915453, 45.976567],
  [-123.915453, 45.992367],
  [-123.910853, 45.992367],
  [-123.910853, 45.997767],
];
export const outside: LngLat = [-123.921753, 45.967567];
export const areaBounds = [-123.97, 45.97, -123.86, 46.23] as const;
export const packId = "area-test-pack";
export const places: AreaNames = {
  schemaVersion: 1,
  source: { id: "synthetic", gazetteer: "synthetic", counties: "synthetic", attribution: "Synthetic area test data" },
  radiusMi: 15,
  places: [
    { geoid: "4128450", name: "Géarhart", state: "Oregon", kind: "city", lon: course[5]![0], lat: course[5]![1] },
    { geoid: "4165950", name: "Seaside", state: "Oregon", kind: "city", lon: course[0]![0], lat: course[0]![1] },
  ],
  counties: [{
    geoid: "41007", name: "Clatsop County", state: "Oregon",
    geometry: { type: "Polygon", coordinates: [[[-124, 45.9], [-123.8, 45.9], [-123.8, 46.3], [-124, 46.3], [-124, 45.9]]] },
  }],
};
export const graph: RoutingGraph = {
  nodes: course.map((coordinates, index) => ({ id: String(index), coordinates, elevationM: 10 })),
  edges: course.slice(1).flatMap((end, index) => {
    const from = String(index);
    const to = String(index + 1);
    const edge = { id: from + "-" + to, from, to, lengthM: haversineDistance(course[index]!, end),
      modes: ["walk", "drive"] as const, flags: [], name: "Road " + to };
    return [edge, { ...edge, id: to + "-" + from, from: to, to: from }];
  }),
};

export const alertFixtures = {
  warningXml: readFileSync(join(process.cwd(), "public/packs/alerts/warning.xml"), "utf8"),
  advisoryXml: readFileSync(join(process.cwd(), "public/packs/alerts/advisory.xml"), "utf8"),
  exerciseXml: readFileSync(join(process.cwd(), "public/packs/alerts/exercise.xml"), "utf8"),
  flashFloodXml: readFileSync(join(process.cwd(), "public/packs/alerts/flash-flood-warning.xml"), "utf8"),
};

export function areaFixture(names: AreaNames | undefined = places) {
  const files: Record<string, Uint8Array> = {};
  const encoded = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
  const source = { id: "fixture", dataset: "Synthetic test data", version: "1", license: "Apache-2.0", attribution: "EvacUp" };
  files["graph.json"] = encoded(graph);
  files["safe-points.json"] = encoded({ safePoints: [{
    id: "end", name: "Hilltop", kind: "assembly-area", sourceId: source.id, nodeId: "5", coordinates: course[5],
  }] });
  files["zones.json"] = encoded({ zones: [] });
  if (names) files["area-names.json"] = encoded(names);
  const entries: PackManifest["files"] = Object.entries(files).map(([path, value]) => ({
    path, bytes: value.length, sha256: createHash("sha256").update(value).digest("hex"),
    class: path === "area-names.json" ? "H" : "S",
  }));
  const manifest: PackManifest = {
    schemaVersion: 2, packId, region: "Seaside, Oregon", builtAt: "2026-01-01T00:00:00Z",
    sources: [source], bounds: areaBounds, files: entries, areaNames: names ? "area-names.json" : undefined,
    signature: { keyId: "fixture", algorithm: "Ed25519", value: "" },
  };
  files["manifest.json"] = encoded(manifest);
  return { files, manifest };
}

export function fixtureAdapter(names?: AreaNames, store = memoryStore()) {
  return createCoreAdapter({
    pack: memoryPackSource(areaFixture(names).files),
    alerts: alertFixtures, pmtilesUrl: "/packs/fixture/base.pmtiles", store,
  });
}
