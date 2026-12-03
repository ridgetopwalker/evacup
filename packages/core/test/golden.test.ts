import { readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { AreaGeometry, LngLat, RouteRequest, Router, Situation } from "../src/index.js";
import {
  boundingBox, classifyZoneLocation, createPackReader, createRouter, distanceToPolygonBoundary,
  evaluateRules, haversineDistance, parseCapXml, parseNwsAlert, pointInPolygon, rulesV1,
} from "../src/index.js";
import { fileSource, fixtures, fixtureText } from "./fixtures.js";

interface VectorCases {
  geometry: {
    input: { point?: LngLat | null; geometry?: AreaGeometry | null; nearDistanceM?: number; from?: LngLat; to?: LngLat };
    expected: {
      inside?: boolean; zoneStatus?: string; bbox?: readonly number[] | null;
      boundaryM?: number | null; distanceM?: number; toleranceM?: number;
    };
  };
  cap: {
    input: { format: "cap-xml"; fixture?: string; text?: string }
      | { format: "nws-geojson"; fixture?: string; featureIndex?: number; feature?: unknown };
    expected: object;
  };
  rules: {
    input: Situation;
    expected: ReturnType<typeof evaluateRules>;
  };
  router: {
    input: { pack: string; request: RouteRequest };
    expected: {
      status: string; targetSafePointId?: string; distanceM?: number; toleranceM?: number; etaSeconds?: number;
      snapDistanceM?: number; pathMustInclude?: string[]; pathMustExclude?: string[];
    };
  };
}

type Area = keyof VectorCases;
type VectorFile = {
  [Key in Area]: { version: 1; area: Key; cases: (VectorCases[Key] & { id: string })[] };
}[Area];

const routers = new Map<string, Promise<Router>>();

function loadRouter(pack: string): Promise<Router> {
  let router = routers.get(pack);
  if (!router) {
    const reader = createPackReader(fileSource(pack));
    router = Promise.all([reader.loadGraph(), reader.loadSafePoints()])
      .then(([graph, points]) => createRouter(graph, points));
    routers.set(pack, router);
  }
  return router;
}

const handlers = {
  geometry({ input, expected }: VectorCases["geometry"]) {
    const { point, geometry, nearDistanceM = 0, from, to } = input;
    if (expected.zoneStatus !== undefined) {
      expect(classifyZoneLocation(point ?? null, geometry ?? null, nearDistanceM)).toBe(expected.zoneStatus);
    }
    if (point && geometry && expected.inside !== undefined) expect(pointInPolygon(point, geometry)).toBe(expected.inside);
    if (geometry && "bbox" in expected) expect(boundingBox(geometry)).toEqual(expected.bbox);
    if (point && geometry && "boundaryM" in expected) {
      const distance = distanceToPolygonBoundary(point, geometry);
      if (expected.boundaryM === null) expect(distance).toBeNull();
      else {
        expect(distance).not.toBeNull();
        expect(Math.abs(distance! - expected.boundaryM!)).toBeLessThanOrEqual(expected.toleranceM ?? 0);
      }
    }
    if (from && to && expected.distanceM !== undefined) {
      expect(Math.abs(haversineDistance(from, to) - expected.distanceM)).toBeLessThanOrEqual(expected.toleranceM ?? 0);
    }
  },
  cap({ input, expected }: VectorCases["cap"]) {
    const fixture = input.fixture ? fixtureText(input.fixture) : undefined;
    const result = input.format === "cap-xml"
      ? parseCapXml(fixture ?? input.text ?? "")
      : parseNwsAlert(fixture ? JSON.parse(fixture).features[input.featureIndex!] : input.feature);
    expect(result).toMatchObject(expected);
    if (result.ok) expect(result.alert.contentHash).toMatch(/^[a-f0-9]{16}$/);
    else expect(result.errors.length).toBeGreaterThan(0);
  },
  rules({ input, expected }: VectorCases["rules"]) {
    expect(evaluateRules(rulesV1, input)).toEqual(expected);
  },
  async router({ input, expected }: VectorCases["router"]) {
    const result = (await loadRouter(input.pack)).route(input.request);
    expect(result.status).toBe(expected.status);
    if (expected.snapDistanceM !== undefined) expect(result.snapDistanceM).toBeCloseTo(expected.snapDistanceM, 2);
    if (result.status === "ok") {
      expect(result.targetSafePointId).toBe(expected.targetSafePointId);
      expect(Math.abs(result.distanceM - expected.distanceM!)).toBeLessThanOrEqual(expected.toleranceM!);
      expect(result.etaSeconds).toBeCloseTo(expected.etaSeconds!, 6);
      for (const node of expected.pathMustInclude ?? []) expect(result.pathNodeIds).toContain(node);
      for (const node of expected.pathMustExclude ?? []) expect(result.pathNodeIds).not.toContain(node);
    }
  },
};

const files = readdirSync(new URL("vectors/", fixtures)).filter((name) => name.endsWith(".json")).sort();
const areas = new Set<Area>();
for (const name of files) {
  const file = JSON.parse(fixtureText("vectors/" + name)) as VectorFile;
  if (file.version !== 1 || !Object.hasOwn(handlers, file.area) || !file.cases.length) {
    throw new Error("Unsupported vector file: " + name);
  }
  if (new Set(file.cases.map(({ id }) => id)).size !== file.cases.length) {
    throw new Error("Duplicate vector IDs in " + name);
  }
  areas.add(file.area);

  describe("golden " + file.area + " (" + name + ")", () => {
    if (file.area === "cap") for (const entry of file.cases) it(entry.id, () => handlers.cap(entry));
    if (file.area === "geometry") for (const entry of file.cases) it(entry.id, () => handlers.geometry(entry));
    if (file.area === "router") for (const entry of file.cases) it(entry.id, () => handlers.router(entry));
    if (file.area === "rules") for (const entry of file.cases) it(entry.id, () => handlers.rules(entry));
  });
}

it("loads all golden vector areas", () => {
  expect(areas).toEqual(new Set(["geometry", "cap", "rules", "router"]));
});

it("covers every rules table row with a golden case", () => {
  const covered = files.flatMap((name) => {
    const file = JSON.parse(fixtureText("vectors/" + name)) as VectorFile;
    return file.area === "rules" ? file.cases.map(({ expected }) => expected.matchedRuleId) : [];
  });
  expect(new Set(covered)).toEqual(new Set(rulesV1.rows.map(({ id }) => id)));
});
