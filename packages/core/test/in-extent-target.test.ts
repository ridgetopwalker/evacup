import { describe, expect, it } from "vitest";
import {
  ELEVATION_MARGIN_M,
  OUT_OF_EXTENT_PREFERENCE_SEC,
  evaluateTargetCandidate,
  isPointAccessible,
  selectEvacuationTarget,
} from "../src/rules/in-extent-target.js";
import type { TargetCandidate, UserStartState } from "../src/rules/in-extent-target.js";
import {
  IN_EXTENT_ARRIVAL_COPY_TEMPLATE,
  IN_EXTENT_GO_NOW_UNDER_DESTINATION_COPY,
  IN_EXTENT_POINT_SHEET_COPY,
  IN_EXTENT_ROUTE_NAV_CARD_COPY,
  IN_EXTENT_TARGET_COPY,
  formatInExtentArrivalCopy,
  formatInExtentPointName,
  getInExtentTargetCopy,
} from "../src/rules/in-extent-target-copy.js";

function candidate(overrides: Partial<TargetCandidate> & Pick<TargetCandidate, "sourceId">): TargetCandidate {
  return {
    tier: 2,
    insideModeledExtent: true,
    walkReachable: true,
    vehicleReachable: true,
    travelTimeSec: 300,
    ...overrides,
  };
}

describe("A2 thresholds (proposed constants)", () => {
  it("exports documented literal thresholds", () => {
    expect(ELEVATION_MARGIN_M).toBe(3);
    expect(OUT_OF_EXTENT_PREFERENCE_SEC).toBe(120);
  });
});

describe("A2 condition 1: in-extent point must improve user position", () => {
  const startInExtent: UserStartState = { insideModeledExtent: true, elevationM: 5 };

  it("qualifies when route ends outside the modeled extent, even if elevation is unknown", () => {
    const pt = candidate({
      sourceId: "wadnr-brochure-test-exit",
      routeEndsOutsideExtent: true,
      elevationM: null,
    });
    const res = selectEvacuationTarget({ insideModeledExtent: true, elevationM: null }, [pt]);
    expect(res.selected?.sourceId).toBe("wadnr-brochure-test-exit");
    if (res.selected) {
      expect(res.qualifiedBy).toBe("route-ends-outside-extent");
      expect(res.showHazardWording).toBe(true);
      expect(res.requireConfirm).toBe(false);
    }
  });

  it("checks elevation margin just below, at, and above ELEVATION_MARGIN_M", () => {
    // Just below threshold (2.99 m < 3 m) -> rejected
    const justBelow = candidate({
      sourceId: "pt-below",
      elevationM: 5 + ELEVATION_MARGIN_M - 0.01,
    });
    expect(evaluateTargetCandidate(startInExtent, justBelow)).toMatchObject({
      eligible: false,
      reason: "no-position-improvement",
    });

    // Exact threshold (3.0 m) -> qualifies
    const atThreshold = candidate({
      sourceId: "pt-exact",
      elevationM: 5 + ELEVATION_MARGIN_M,
    });
    expect(evaluateTargetCandidate(startInExtent, atThreshold)).toMatchObject({
      eligible: true,
      qualifiedBy: "elevation-margin",
    });

    // Decimal subtraction edge case (10.2 - 7.2 = 2.9999999999999996 in IEEE-754) -> qualifies
    const decimalExact = candidate({ sourceId: "pt-decimal-exact", elevationM: 10.2 });
    expect(evaluateTargetCandidate({ insideModeledExtent: true, elevationM: 7.2 }, decimalExact)).toMatchObject({
      eligible: true,
      qualifiedBy: "elevation-margin",
    });

    // Above threshold (3.1 m) -> qualifies
    const aboveThreshold = candidate({
      sourceId: "pt-above",
      elevationM: 5 + ELEVATION_MARGIN_M + 0.1,
    });
    expect(evaluateTargetCandidate(startInExtent, aboveThreshold)).toMatchObject({
      eligible: true,
      qualifiedBy: "elevation-margin",
    });
  });

  it("never qualifies on elevation when start or point elevation is unknown", () => {
    const unknownValues: readonly (number | null | undefined)[] = [undefined, null, Number.NaN, Infinity, -Infinity];
    for (const startElev of unknownValues) {
      const pt = candidate({ sourceId: "pt-high", elevationM: 50 });
      expect(evaluateTargetCandidate({ insideModeledExtent: true, elevationM: startElev }, pt)).toMatchObject({
        eligible: false,
        reason: "no-position-improvement",
      });
    }
    for (const ptElev of unknownValues) {
      const pt = candidate({ sourceId: "pt-unknown-elev", elevationM: ptElev });
      expect(evaluateTargetCandidate(startInExtent, pt)).toMatchObject({
        eligible: false,
        reason: "no-position-improvement",
      });
    }
  });
});

describe("A2 condition 2: start outside modeled extent never picks an in-extent point", () => {
  const startOutside: UserStartState = { insideModeledExtent: false, elevationM: 4 };

  it("rejects every in-extent candidate regardless of elevation gain or route exit", () => {
    const higherInExtent = candidate({
      sourceId: "in-extent-higher",
      elevationM: 40,
      travelTimeSec: 60,
      routeEndsOutsideExtent: true,
    });
    const res = selectEvacuationTarget(startOutside, [higherInExtent]);
    expect(res.selected).toBeNull();
    expect(res.showHazardWording).toBe(false);
    expect(res.requireConfirm).toBe(false);
    expect(res.excluded).toEqual([{ sourceId: "in-extent-higher", reason: "start-outside-extent" }]);
  });

  it("still selects a reachable out-of-extent point for a user starting outside extent", () => {
    const inExtent = candidate({ sourceId: "in-near", elevationM: 30, travelTimeSec: 60 });
    const outExtent = candidate({
      sourceId: "out-far",
      tier: 1,
      insideModeledExtent: false,
      travelTimeSec: 900,
    });
    const res = selectEvacuationTarget(startOutside, [inExtent, outExtent]);
    expect(res.selected?.sourceId).toBe("out-far");
    expect(res.showHazardWording).toBe(false);
    expect(res.requireConfirm).toBe(false);
  });
});

describe("A2 condition 3: prefer reachable out-of-extent when about as close (<= 120 s)", () => {
  const startIn: UserStartState = { insideModeledExtent: true, elevationM: 4 };

  it("prefers out-of-extent candidate when within tolerance, including exact 120 s boundary", () => {
    const nearIn = candidate({
      sourceId: "in-near",
      tier: 2,
      insideModeledExtent: true,
      elevationM: 12,
      travelTimeSec: 300,
    });
    const outAtBoundary = candidate({
      sourceId: "out-boundary",
      tier: 1,
      insideModeledExtent: false,
      travelTimeSec: 300 + OUT_OF_EXTENT_PREFERENCE_SEC,
    });
    const res = selectEvacuationTarget(startIn, [nearIn, outAtBoundary]);
    expect(res.selected?.sourceId).toBe("out-boundary");
    if (res.selected) {
      expect(res.selectionReason).toBe("out-of-extent-preferred");
      expect(res.showHazardWording).toBe(false);
    }
  });

  it("picks the in-extent candidate when out-of-extent is strictly outside the 120 s tolerance", () => {
    const nearIn = candidate({
      sourceId: "in-near",
      tier: 2,
      insideModeledExtent: true,
      elevationM: 12,
      travelTimeSec: 300,
    });
    const outTooFar = candidate({
      sourceId: "out-far",
      tier: 1,
      insideModeledExtent: false,
      travelTimeSec: 300 + OUT_OF_EXTENT_PREFERENCE_SEC + 1,
    });
    const res = selectEvacuationTarget(startIn, [nearIn, outTooFar]);
    expect(res.selected?.sourceId).toBe("in-near");
    if (res.selected) {
      expect(res.selectionReason).toBe("in-extent-significantly-closer");
      expect(res.showHazardWording).toBe(true);
      expect(res.requireConfirm).toBe(false);
    }
  });
});

describe("A2 condition 4 (with A1): accessibility and deterministic tie-breaks", () => {
  const startIn: UserStartState = { insideModeledExtent: true, elevationM: 4 };

  it("excludes only unreachable points (neither walk nor vehicle access)", () => {
    const unreachable = candidate({
      sourceId: "pt-unreachable",
      insideModeledExtent: false,
      walkReachable: false,
      vehicleReachable: false,
      travelTimeSec: null,
    });
    const unreachableWithTime = candidate({
      sourceId: "pt-unreachable-with-time",
      insideModeledExtent: false,
      walkReachable: false,
      vehicleReachable: false,
      travelTimeSec: 120,
    });
    const walkOnly = candidate({
      sourceId: "pt-walk-only",
      insideModeledExtent: true,
      walkReachable: true,
      vehicleReachable: false,
      elevationM: 10,
      travelTimeSec: 300,
    });
    const vehicleOnly = candidate({
      sourceId: "pt-vehicle-only",
      insideModeledExtent: true,
      walkReachable: false,
      vehicleReachable: true,
      elevationM: 10,
      travelTimeSec: 240,
    });

    expect(isPointAccessible(unreachable)).toBe(false);
    expect(isPointAccessible(unreachableWithTime)).toBe(false);
    expect(isPointAccessible(walkOnly)).toBe(true);
    expect(isPointAccessible(vehicleOnly)).toBe(true);

    const res = selectEvacuationTarget(startIn, [unreachable, unreachableWithTime, walkOnly, vehicleOnly]);
    expect(res.selected?.sourceId).toBe("pt-vehicle-only");
    expect(res.excluded).toEqual([
      { sourceId: "pt-unreachable", reason: "unreachable" },
      { sourceId: "pt-unreachable-with-time", reason: "unreachable" },
    ]);
  });

  it("breaks exact time ties by tier 1 over tier 2, then lexicographic sourceId, independent of input order", () => {
    const t2a = candidate({
      sourceId: "a-tier2",
      tier: 2,
      insideModeledExtent: true,
      elevationM: 10,
      travelTimeSec: 200,
    });
    const t1b = candidate({
      sourceId: "z-tier1",
      tier: 1,
      insideModeledExtent: true,
      elevationM: 10,
      travelTimeSec: 200,
    });
    const t1a = candidate({
      sourceId: "m-tier1",
      tier: 1,
      insideModeledExtent: true,
      elevationM: 10,
      travelTimeSec: 200,
    });

    const r1 = selectEvacuationTarget(startIn, [t2a, t1b, t1a]);
    const r2 = selectEvacuationTarget(startIn, [t1b, t2a, t1a]);
    const r3 = selectEvacuationTarget(startIn, [t1a, t1b, t2a]);
    expect(r1.selected?.sourceId).toBe("m-tier1");
    expect(r2.selected?.sourceId).toBe("m-tier1");
    expect(r3.selected?.sourceId).toBe("m-tier1");

    // Same tie-break among out-of-extent points
    const out2 = candidate({ sourceId: "a-out-t2", tier: 2, insideModeledExtent: false, travelTimeSec: 150 });
    const out1b = candidate({ sourceId: "b-out-t1", tier: 1, insideModeledExtent: false, travelTimeSec: 150 });
    const out1a = candidate({ sourceId: "a-out-t1", tier: 1, insideModeledExtent: false, travelTimeSec: 150 });
    expect(selectEvacuationTarget(startIn, [out2, out1b, out1a]).selected?.sourceId).toBe("a-out-t1");
  });
});

describe("A2 condition 5: hazard wording and manual vs auto confirm flags", () => {
  const startIn: UserStartState = { insideModeledExtent: true, elevationM: 4 };
  const inPt = candidate({
    sourceId: "in-qualifying",
    tier: 2,
    insideModeledExtent: true,
    elevationM: 10,
    travelTimeSec: 180,
  });
  const outPt = candidate({
    sourceId: "out-qualifying",
    tier: 1,
    insideModeledExtent: false,
    travelTimeSec: 400,
  });

  it("auto-selected GO NOW target gets hazard wording for in-extent and NO confirm", () => {
    const autoIn = selectEvacuationTarget(startIn, [inPt, outPt], { mode: "auto" });
    expect(autoIn.selected?.sourceId).toBe("in-qualifying");
    expect(autoIn.showHazardWording).toBe(true);
    expect(autoIn.requireConfirm).toBe(false);

    const autoOut = selectEvacuationTarget(startIn, [outPt], { mode: "auto" });
    expect(autoOut.selected?.sourceId).toBe("out-qualifying");
    expect(autoOut.showHazardWording).toBe(false);
    expect(autoOut.requireConfirm).toBe(false);
  });

  it("manual pick of an in-extent hazard point keeps confirm; manual out-of-extent does not", () => {
    const manualIn = selectEvacuationTarget(startIn, [inPt, outPt], {
      mode: "manual",
      manualSourceId: "in-qualifying",
    });
    expect(manualIn.selected?.sourceId).toBe("in-qualifying");
    expect(manualIn.showHazardWording).toBe(true);
    expect(manualIn.requireConfirm).toBe(true);

    const manualOut = selectEvacuationTarget(startIn, [inPt, outPt], {
      mode: "manual",
      manualSourceId: "out-qualifying",
    });
    expect(manualOut.selected?.sourceId).toBe("out-qualifying");
    expect(manualOut.showHazardWording).toBe(false);
    expect(manualOut.requireConfirm).toBe(false);

    // Manual pick of a non-qualifying in-extent point (user outside extent) is still rejected
    const manualOutsideStart = selectEvacuationTarget(
      { insideModeledExtent: false, elevationM: 4 },
      [inPt],
      { mode: "manual", manualSourceId: "in-qualifying" },
    );
    expect(manualOutsideStart.selected).toBeNull();
    expect(manualOutsideStart.excluded).toEqual([{ sourceId: "in-qualifying", reason: "start-outside-extent" }]);
  });
});

describe("A2 verbatim Lawyer strings (in-extent-target-copy.ts)", () => {
  it("matches all four Lawyer W6 re-review strings character for character", () => {
    expect(IN_EXTENT_POINT_SHEET_COPY).toBe(
      "Assembly area listed by local officials. It's inside the modeled flooding area, and its edges aren't exact. EvacUp suggests it only when it's a better place to go than where you are. If you can get higher or farther inland, do that.",
    );
    expect(IN_EXTENT_ROUTE_NAV_CARD_COPY).toBe(
      "This assembly area is inside the modeled flooding area. Keep going higher or farther inland if you can. Follow official instructions.",
    );
    expect(IN_EXTENT_GO_NOW_UNDER_DESTINATION_COPY).toBe(
      "Inside the modeled flooding area. This is the best match EvacUp found from here. If you can get higher or farther inland, do that.",
    );
    expect(IN_EXTENT_ARRIVAL_COPY_TEMPLATE).toBe(
      "You've arrived at {point name}. It's inside the modeled flooding area. Go higher or farther inland if you can, and follow official instructions.",
    );
    expect(IN_EXTENT_TARGET_COPY).toEqual({
      pointSheet: IN_EXTENT_POINT_SHEET_COPY,
      routeNavCard: IN_EXTENT_ROUTE_NAV_CARD_COPY,
      goNowUnderDestination: IN_EXTENT_GO_NOW_UNDER_DESTINATION_COPY,
      arrivalTemplate: IN_EXTENT_ARRIVAL_COPY_TEMPLATE,
    });
  });

  it("fills {point name} cleanly and mirrors all four lines for accessible names", () => {
    expect(formatInExtentPointName("To {point name}", "  Douglas Drive  ")).toBe("To Douglas Drive");
    expect(formatInExtentArrivalCopy("Douglas Drive")).toBe(
      "You've arrived at Douglas Drive. It's inside the modeled flooding area. Go higher or farther inland if you can, and follow official instructions.",
    );

    const copy = getInExtentTargetCopy("Douglas Drive");
    expect(copy.routeNavCardHeading).toBe("To Douglas Drive");
    expect(copy.goNowButtonSub).toBe("to Douglas Drive");
    expect(copy.accessible.pointSheet).toBe(copy.pointSheet);
    expect(copy.accessible.routeNavCard).toBe(copy.routeNavCard);
    expect(copy.accessible.goNowUnderDestination).toBe(copy.goNowUnderDestination);
    expect(copy.accessible.arrival).toBe(copy.arrival);

    expect(() => formatInExtentArrivalCopy("   ")).toThrow(RangeError);
    expect(() => getInExtentTargetCopy("")).toThrow(RangeError);
  });

  it("never contains forbidden words 'safe', 'out of danger', or 'evacuation zone'", () => {
    const formatted = getInExtentTargetCopy("North Ridge Assembly");
    const allStrings = [
      IN_EXTENT_POINT_SHEET_COPY,
      IN_EXTENT_ROUTE_NAV_CARD_COPY,
      IN_EXTENT_GO_NOW_UNDER_DESTINATION_COPY,
      IN_EXTENT_ARRIVAL_COPY_TEMPLATE,
      formatted.pointSheet,
      formatted.routeNavCardHeading,
      formatted.routeNavCard,
      formatted.goNowButtonSub,
      formatted.goNowUnderDestination,
      formatted.arrival,
      formatted.accessible.pointSheet,
      formatted.accessible.routeNavCard,
      formatted.accessible.goNowUnderDestination,
      formatted.accessible.arrival,
    ];
    for (const line of allStrings) {
      const lower = line.toLowerCase();
      expect(lower).not.toContain("safe");
      expect(lower).not.toContain("out of danger");
      expect(lower).not.toContain("evacuation zone");
    }
  });
});
