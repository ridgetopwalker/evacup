import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { FreshnessStatus, HazardType, RulesTable, Situation, ZoneStatus } from "../src/index.js";
import { createRouter, evaluateRules, rulesV1 } from "../src/index.js";
import { fixtureAlert, samplePack } from "./fixtures.js";

const hazards: HazardType[] = ["tsunami", "earthquake", "tornado", "flood", "hurricane", "volcano"];
const zones: ZoneStatus[] = ["inside", "outside", "near", "unknown"];
const freshness: FreshnessStatus[] = ["fresh", "stale", "missing"];
const warning = fixtureAlert("warning");
const advisory = fixtureAlert("advisory");
const base: Situation = {
  hazard: "tsunami", zoneStatus: "inside", officialOrderPresent: false, feltStrongShaking: false,
  dataFreshness: { alerts: "fresh", pack: "fresh" }, alerts: [],
};

describe("rule properties", () => {
  it("gives official orders precedence across hazards, zones, freshness states and modes", () => {
    for (const hazard of hazards) for (const zoneStatus of zones) {
      for (const alerts of freshness) for (const pack of freshness) for (const mode of ["live", "simulation"] as const) {
        const result = evaluateRules(rulesV1, {
          ...base, hazard, zoneStatus, dataFreshness: { alerts, pack }, mode,
          officialOrderPresent: true, alerts: [warning, advisory], feltStrongShaking: true,
        });
        expect(result.action).toBe("GO_NOW");
        expect(result.matchedRuleId).toMatch(/^official-/);
        if (hazard === "tornado") expect(result.mode).not.toBe("drive");
        if (hazard === "flood") expect(result.avoidWater).toBe(true);
      }
    }
  });

  it("reports missing or stale data without implying an all-clear", () => {
    for (const hazard of hazards) for (const zoneStatus of zones) {
      for (const alerts of freshness) for (const pack of freshness) {
        if (alerts === "fresh" && pack === "fresh") continue;
        const result = evaluateRules(rulesV1, {
          ...base, hazard, zoneStatus, dataFreshness: { alerts, pack }, alerts: [advisory], tsunamiSource: "distant",
        });
        expect(result).toMatchObject({ action: "NO_DATA", mode: null });
      }
    }
  });

  it("acts on felt shaking inside or near a coastal zone without waiting for an alert", () => {
    for (const zoneStatus of ["inside", "near"] as const) {
      for (const alerts of freshness) for (const pack of freshness) {
        expect(evaluateRules(rulesV1, {
          ...base, zoneStatus, feltStrongShaking: true, dataFreshness: { alerts, pack },
        })).toMatchObject({ action: "GO_NOW", mode: "foot" });
      }
    }
  });

  it("gives timed distant warnings a window only when a positive finite value is supplied", () => {
    const situation = { ...base, alerts: [warning], tsunamiSource: "distant" } as const;
    for (const timeWindowMinutes of [0, -1, NaN, Infinity, undefined]) {
      const result = evaluateRules(rulesV1, { ...situation, timeWindowMinutes });
      expect(result.action).toBe("GO_NOW");
      expect(result.timeWindowMinutes).toBeUndefined();
    }
    for (const timeWindowMinutes of [5, 25, 120]) {
      expect(evaluateRules(rulesV1, { ...situation, timeWindowMinutes }))
        .toMatchObject({
          action: "GO_NOW", mode: "foot", timeWindowMinutes,
          firstActions: [expect.stringContaining("about " + timeWindowMinutes + " minutes")],
        });
    }
  });

  it("keeps the advisory's instruction to stay away from the shore and falls back safely on a watch", () => {
    const situation = { ...base, tsunamiSource: "distant" } as const;
    const result = evaluateRules(rulesV1, { ...situation, alerts: [advisory] });
    expect(result.action).toBe("STAY");
    expect(result.firstActions?.[0]).toMatch(/stay away from beaches/i);
    expect(evaluateRules(rulesV1, { ...situation, alerts: [fixtureAlert("watch")] }).action).toBe("NO_DATA");
    expect(evaluateRules(rulesV1, { ...situation, zoneStatus: "unknown", alerts: [advisory, warning] }))
      .toMatchObject({ action: "NO_DATA", matchedRuleId: "tsunami-warning-unknown-zone" });
  });

  it("uses whole minutes in timed first actions", () => {
    const situation = { ...base, alerts: [warning], tsunamiSource: "distant" } as const;
    for (const [timeWindowMinutes, rounded] of [[45.1234, 45], [45.5, 46], [0.25, 1]]) {
      const result = evaluateRules(rulesV1, { ...situation, timeWindowMinutes });
      expect(result.firstActions).toEqual([expect.stringContaining(`about ${rounded} minutes`)]);
      expect(result.timeWindowMinutes).toBe(timeWindowMinutes);
    }
  });

  it("rejects drive recommendations for a tornado even in a supplied custom table", () => {
    const table: RulesTable = {
      version: 1, rows: [{
        id: "example", citationId: "ready-tornado", conditions: {}, decision: { action: "GO", mode: "drive", reasons: [] },
      }],
    };
    for (const zoneStatus of zones) {
      expect(evaluateRules(table, { ...base, hazard: "tornado", zoneStatus }).mode).not.toBe("drive");
    }
  });

  it("propagates the flood routing flag so the router excludes flooded edges", async () => {
    const pack = samplePack();
    const [graph, points] = await Promise.all([pack.loadGraph(), pack.loadSafePoints()]);
    const router = createRouter(graph, points);
    const wetStart = graph.nodes.find(({ id }) => id === "c2r4")!.coordinates;
    const decision = evaluateRules(rulesV1, {
      ...base, hazard: "flood", alerts: [{
        ...warning, info: [{ ...warning.info[0], event: "Flash Flood Warning" }],
      }],
    });
    const wet = router.route({ start: wetStart, mode: "walk" });
    const dry = router.route({ start: wetStart, mode: "walk", avoidWater: decision.avoidWater });
    expect(decision.avoidWater).toBe(true);
    expect(wet).toMatchObject({ status: "ok" });
    expect(dry).toMatchObject({ status: "ok" });
    if (wet.status === "ok" && dry.status === "ok") {
      expect(wet.pathNodeIds[1]).toBe("c4r4");
      expect(dry.pathNodeIds[1]).not.toBe("c4r4");
    }
  });

  it("requires flood-zone coverage alongside complete waterways and terrain data", async () => {
    const tsunamiZones = await samplePack().loadZones();
    const situation: Situation = {
      ...base, hazard: "flood", location: [0, 0], alerts: [{
        ...warning, info: [{ ...warning.info[0], event: "Flash Flood Warning" }],
      }],
    };
    const floodPack = {
      bounds: [-0.02, -0.02, 0.02, 0.02],
      waterways: { type: "FeatureCollection", features: [] },
      graph: { nodes: [
        { id: "near", coordinates: [0, 0], elevationM: 12 },
        { id: "farther", coordinates: [0.002, 0], elevationM: 15 },
      ], edges: [] },
    } as const;
    expect(evaluateRules(rulesV1, { ...situation, floodPack: { ...floodPack, zones: tsunamiZones } }))
      .toMatchObject({ action: "GO_NOW", avoidWater: true, reasons: [
        "A flash flood warning applies here.",
        "Pack data is insufficient to assess your location. Treat it as low-lying.",
      ] });
    expect(evaluateRules(rulesV1, { ...situation, floodPack: { ...floodPack, zones: { zones: [] } } }))
      .toMatchObject({ action: "STAY", mode: "shelter" });
  });

  it("fences off Exercise and Test alerts from live evaluation", () => {
    for (const type of ["exercise", "test"]) {
      const alert = fixtureAlert(type);
      for (const isLive of [true, false]) {
        expect(evaluateRules(rulesV1, { ...base, alerts: [{ ...alert, isLive }] }).action).toBe("NO_DATA");
      }
      expect(evaluateRules(rulesV1, { ...base, mode: "simulation", alerts: [alert] }).action).toBe("GO_NOW");
    }
    expect(evaluateRules(rulesV1, { ...base, mode: "simulation", alerts: [warning] }).action).toBe("NO_DATA");
    expect(evaluateRules(rulesV1, { ...base, alerts: [fixtureAlert("cancel")] }).action).toBe("NO_DATA");
  });

  it("matches urgency and event on the same info block", () => {
    const table: RulesTable = { version: 1, rows: [{
      ...rulesV1.rows[0], conditions: { alert: { event: "Tsunami Warning", urgency: "Future" } },
    }] };
    const mixed = { ...warning, info: [warning.info[0], fixtureAlert("watch").info[0]] };
    const result = evaluateRules(table, { ...base, alerts: [mixed] });
    expect(result).toMatchObject({ action: "NO_DATA", matchedRuleId: null });
  });

  it("resolves every row citation to a documented source ID", () => {
    const docs = readFileSync(new URL("../../../docs/RULES.md", import.meta.url), "utf8");
    for (const row of rulesV1.rows) for (const id of [row.citationId, ...(row.citationIds ?? [])]) {
      expect(docs).toContain('<a id="' + id + '"></a>');
    }
  });
});
