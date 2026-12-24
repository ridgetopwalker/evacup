import { describe, expect, it } from "vitest";
import {
  DANGER_ZONE_REASONS,
  idleFlow,
  reduceFlow,
  type FlowEvent,
  type FlowState,
} from "../src/map/customPointFlow";
import { parseCustomPoints } from "../src/adapter/customPoints";

const inside = { status: "inside" as const, local: true, distant: false, unspecified: false };
const BEACH: [number, number] = [-124.07, 46.35];

function run(events: FlowEvent[], from: FlowState = idleFlow) {
  let state = from;
  const saves: unknown[] = [];
  for (const e of events) {
    const r = reduceFlow(state, e);
    state = r.state;
    if (r.save) saves.push(r.save);
  }
  return { state, saves };
}
const toWarn2: FlowEvent[] = [
  { type: "open", location: BEACH, check: inside },
  { type: "proceed" },
  { type: "continueAnyway" },
];

describe("second danger-zone warning: reason dropdown (Sean, Dec 21, 2026)", () => {
  it("offers exactly the three reasons Sean named", () => {
    expect(DANGER_ZONE_REASONS.map((r) => r.label)).toEqual(["Evacuation Structure", "Evacuation Berms", "Map Is Incorrect"]);
  });

  it("starts the second warning with no reason, so the final save is refused", () => {
    const w2 = run(toWarn2);
    expect(w2.state.step).toBe("warn2");
    expect(w2.state.reason).toBeNull();
    expect(run([{ type: "saveAnyway" }], w2.state).saves).toEqual([]);
  });

  it("saves after a reason is selected, and records the reason", () => {
    for (const r of DANGER_ZONE_REASONS) {
      const done = run([...toWarn2, { type: "reason", reason: r.value }, { type: "saveAnyway" }]);
      expect(done.saves).toEqual([{ name: "Custom point", location: BEACH, inDangerZone: true, reason: r.value }]);
    }
  });

  it("going back to the placeholder disables the final save again", () => {
    const s = run([...toWarn2, { type: "reason", reason: "map-incorrect" }, { type: "reason", reason: null }]);
    expect(run([{ type: "saveAnyway" }], s.state).saves).toEqual([]);
  });

  it("a previous reason never leaks into a new custom point", () => {
    const picked = run([...toWarn2, { type: "reason", reason: "evacuation-berms" }]).state;
    const cancelled = run([{ type: "cancel" }], picked).state;
    expect(cancelled.reason).toBeNull();
    const again = run([{ type: "proceed" }, { type: "continueAnyway" }], cancelled).state;
    expect(again.step).toBe("warn2");
    expect(again.reason).toBeNull();
    const fresh = run([...toWarn2, { type: "reason", reason: "evacuation-berms" }, { type: "saveAnyway" }, ...toWarn2]);
    expect(fresh.state.reason).toBeNull();
  });

  it("keeps a stored reason and ignores unknown values; older points without one still load", () => {
    const pts = parseCustomPoints([
      { id: "a", name: "A", kind: "custom", detail: "", location: BEACH, dangerZoneReason: "map-incorrect" },
      { id: "b", name: "B", kind: "custom", detail: "", location: BEACH, dangerZoneReason: "other" },
      { id: "c", name: "C", kind: "custom", detail: "", location: BEACH },
    ]);
    expect(pts.map((p) => p.dangerZoneReason)).toEqual(["map-incorrect", undefined, undefined]);
  });
});

import { pointsScreen } from "../src/screens/other";
import { pointCardHtml } from "../src/map/pointCard";
import { dangerZoneReasonText } from "../src/map/customPointFlow";
import type { EvacPoint } from "../src/adapter/types";

describe("saved danger-zone reason is shown (Sean, Dec 21, 2026)", () => {
  const base = { id: "custom-1", name: "Beach berm", kind: "custom" as const, detail: "", location: BEACH, inZone: true };
  const frame = { frame: false, mockPill: false } as never;

  it("formats the reason line", () => {
    expect(dangerZoneReasonText("evacuation-structure")).toBe("Reason: Evacuation Structure");
    expect(dangerZoneReasonText("evacuation-berms")).toBe("Reason: Evacuation Berms");
    expect(dangerZoneReasonText("map-incorrect")).toBe("Reason: Map Is Incorrect");
    expect(dangerZoneReasonText(undefined)).toBe("");
  });

  it("shows the reason on the Points list row", () => {
    const html = pointsScreen([{ ...base, dangerZoneReason: "evacuation-berms" } as EvacPoint], frame);
    expect(html).toContain("data-point-row-reason");
    expect(html).toContain("Reason: Evacuation Berms");
    const none = pointsScreen([base as EvacPoint], frame);
    expect(none).not.toContain("data-point-row-reason");
  });

  it("shows the reason on the map point card", () => {
    const html = pointCardHtml({ ...base, dangerZoneReason: "map-incorrect" } as EvacPoint, "");
    expect(html).toContain("data-point-reason");
    expect(html).toContain("Reason: Map Is Incorrect");
    expect(pointCardHtml(base as EvacPoint, "")).not.toContain("data-point-reason");
  });
});
