import type { RouteResult } from "@evacup/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CoreNavProgress } from "../src/nav/navProgress";

const update = vi.hoisted(() => vi.fn());
vi.mock("@evacup/core", () => ({ createRouteProgressTracker: () => ({ update }) }));

const route: Extract<RouteResult, { status: "ok" }> = {
  status: "ok", pathNodeIds: [], coordinates: [], distanceM: 0, etaSeconds: 0,
  targetSafePointId: "point", steps: [], snapDistanceM: 0,
};
const input = { steps: [], routeGeometry: [], position: [-123.92, 45.99] as const };
const offRoute = { stepIndex: 2, distanceToNextManeuverM: 100, offRoute: true, arrived: false };

afterEach(() => {
  update.mockReset();
  vi.restoreAllMocks();
});

describe("core navigation progress", () => {
  it("keeps the last progress through repeated tracker errors and warns once", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    update.mockReturnValueOnce(offRoute).mockImplementation(() => { throw new Error("Tracker update failed"); });
    const progress = new CoreNavProgress(route);
    const last = progress.getProgress(input);
    expect(last.offRoute).toBe(true);
    expect(progress.getProgress(input)).toEqual(last);
    expect(progress.getProgress(input)).toEqual(last);
    expect(warn).toHaveBeenCalledTimes(1);
    update.mockReturnValue({ ...offRoute, offRoute: false });
    expect(progress.getProgress(input).offRoute).toBe(false);
  });

  it("keeps the last progress when the position is missing", () => {
    update.mockReturnValue(offRoute);
    const progress = new CoreNavProgress(route);
    const last = progress.getProgress(input);
    expect(progress.getProgress({ steps: [], routeGeometry: [] })).toEqual(last);
    expect(update).toHaveBeenCalledTimes(1);
  });
});
