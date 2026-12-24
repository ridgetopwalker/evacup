import { readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type {
  AreaGeometry, LngLat, RouteRequest, Router, RouteStep, RoutingGraph, RulesTable, SafePoint, SafetyInvariantFailureCode,
  SafetyInvariantInput, Situation, ZoneSet,
} from "../src/index.js";
import {
  boundingBox, checkSafetyInvariants, classifyTsunamiZoneLocation, classifyZoneLocation, createPackReader, createRouter, distanceToPolygonBoundary,
  evaluateRules, getActiveAlerts, haversineDistance, parseCapXml, parseNwsAlert, pointInPolygon, rulesV1,
} from "../src/index.js";
import { fileSource, fixtures, fixtureText } from "./fixtures.js";

interface VectorCases {
  geometry: {
    input: { point?: LngLat | null; geometry?: AreaGeometry | null; zoneSet?: ZoneSet; nearDistanceM?: number; from?: LngLat; to?: LngLat };
    expected: {
      inside?: boolean; zoneStatus?: string; bbox?: readonly number[] | null;
      boundaryM?: number | null; distanceM?: number; toleranceM?: number;
    };
  };
  cap: {
    input: { format: "cap-xml"; fixture?: string; text?: string }
      | { format: "nws-geojson"; fixture?: string; featureIndex?: number; feature?: unknown }
      | { format: "active-alerts"; fixtures: string[]; now: string };
    expected: object;
  };
  rules: {
    input: Situation | { table: RulesTable; situation: Situation };
    expected: ReturnType<typeof evaluateRules>;
  };
  router: {
    input: { request: RouteRequest } & ({ pack: string } | {
      graph: RoutingGraph; safePoints: SafePoint[]; options?: { hazardZone?: AreaGeometry };
    });
    expected: {
      status: string; targetSafePointId?: string; distanceM?: number; toleranceM?: number; etaSeconds?: number;
      snapDistanceM?: number; pathMustInclude?: string[]; pathMustExclude?: string[];
      pathNodeIds?: readonly string[]; coordinates?: readonly LngLat[]; steps?: readonly RouteStep[];
    };
  };
  safety: {
    input: SafetyInvariantInput;
    expected: { ok: boolean; failureCodes: readonly SafetyInvariantFailureCode[] };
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
    const { point, geometry, zoneSet, nearDistanceM = 0, from, to } = input;
    if (expected.zoneStatus !== undefined) {
      const zoneStatus = zoneSet
        ? classifyTsunamiZoneLocation(point ?? null, zoneSet, nearDistanceM)
        : classifyZoneLocation(point ?? null, geometry ?? null, nearDistanceM);
      expect(zoneStatus).toBe(expected.zoneStatus);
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
    if (input.format === "active-alerts") {
      const alerts = input.fixtures.map((path) => {
        const result = parseCapXml(fixtureText(path));
        if (!result.ok) throw new Error("Bad CAP folding fixture: " + path);
        return result.alert;
      });
      expect({ activeAlerts: getActiveAlerts(alerts, input.now) }).toMatchObject(expected);
      return;
    }
    const fixture = input.fixture ? fixtureText(input.fixture) : undefined;
    const result = input.format === "cap-xml"
      ? parseCapXml(fixture ?? input.text ?? "")
      : parseNwsAlert(fixture ? JSON.parse(fixture).features[input.featureIndex!] : input.feature);
    expect(result).toMatchObject(expected);
    if (result.ok) expect(result.alert.contentHash).toMatch(/^[a-f0-9]{16}$/);
    else expect(result.errors.length).toBeGreaterThan(0);
  },
  rules({ input, expected }: VectorCases["rules"]) {
    const result = "table" in input ? evaluateRules(input.table, input.situation) : evaluateRules(rulesV1, input);
    expect(result).toEqual(expected);
  },
  async router({ input, expected }: VectorCases["router"]) {
    const router = "pack" in input ? await loadRouter(input.pack) : createRouter(input.graph, input.safePoints, input.options);
    const result = router.route(input.request);
    expect(result.status).toBe(expected.status);
    if (expected.snapDistanceM !== undefined) expect(result.snapDistanceM).toBeCloseTo(expected.snapDistanceM, 2);
    if (result.status === "ok") {
      expect(result.targetSafePointId).toBe(expected.targetSafePointId);
      expect(Math.abs(result.distanceM - expected.distanceM!)).toBeLessThanOrEqual(expected.toleranceM!);
      expect(result.etaSeconds).toBeCloseTo(expected.etaSeconds!, 6);
      for (const node of expected.pathMustInclude ?? []) expect(result.pathNodeIds).toContain(node);
      for (const node of expected.pathMustExclude ?? []) expect(result.pathNodeIds).not.toContain(node);
      if (expected.pathNodeIds) expect(result.pathNodeIds).toEqual(expected.pathNodeIds);
      if (expected.coordinates) expect(result.coordinates).toEqual(expected.coordinates);
      if (expected.steps) {
        // V1 vectors compare the original step shape. Structured metadata has separate unit tests.
        const steps = result.steps.map(({ name, ref, coordinateIndex, bearingBeforeDeg, bearingAfterDeg, ...step }) => step);
        expect(steps).toEqual(expected.steps);
      }
    }
  },
  safety({ input, expected }: VectorCases["safety"]) {
    const { ok, failures } = checkSafetyInvariants(input);
    expect({ ok, failureCodes: failures.map(({ code }) => code) }).toEqual(expected);
  },
};

const files = readdirSync(new URL("vectors/", fixtures)).filter((name) => name.endsWith(".json")).sort();
const areas = new Set<Area>();
for (const name of files) {
  const file = JSON.parse(fixtureText("vectors/" + name)) as VectorFile & { area: string };
  // Trust and pack-manifest-v3 vectors are replayed by packages/trust and the native ports.
  if (file.area === "trust" || file.area === "pack-manifest-v3") continue;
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
    if (file.area === "safety") for (const entry of file.cases) it(entry.id, () => handlers.safety(entry));
  });
}

it("loads all golden vector areas", () => {
  expect(areas).toEqual(new Set(["geometry", "cap", "rules", "router", "safety"]));
});

it("covers every rules table row with a golden case", () => {
  const covered = files.flatMap((name) => {
    const file = JSON.parse(fixtureText("vectors/" + name)) as VectorFile & { area: string };
    return file.area === "rules"
      ? file.cases.filter(({ input }) => !("table" in input)).map(({ expected }) => expected.matchedRuleId)
      : [];
  });
  expect(new Set(covered)).toEqual(new Set(rulesV1.rows.map(({ id }) => id)));
});
