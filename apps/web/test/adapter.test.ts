import { describe, expect, it } from "vitest";
import { createMockAdapter, parseCustomPoints } from "../src/adapter/mockAdapter";
import { memoryStore, readBoolean, readJson } from "../src/adapter/storage";
import { levelFromAction } from "../src/adapter/types";

describe("mock adapter (STUB for @evacup/core)", () => {
  it("returns the four decision levels", async () => {
    const a = createMockAdapter(memoryStore());
    expect((await a.getDecision("safe")).level).toBe("safe");
    expect((await a.getDecision("go")).windowText).toMatch(/Leave within ~1 hr/);
    expect((await a.getDecision("go-now")).headline).toBe("GO NOW");
    expect((await a.getDecision("stay")).headline).toBe("STAY");
  });
  it("marks practice decisions", async () => {
    const a = createMockAdapter(memoryStore());
    expect((await a.getDecision("go-now", { practice: true })).practice).toBe(true);
  });
  it("stores custom points only in the local store", async () => {
    const store = memoryStore();
    const a = createMockAdapter(store);
    const before = (await a.listPoints()).length;
    await a.addCustomPoint({ name: "  Grandma's hill  " });
    const pts = await a.listPoints();
    expect(pts.length).toBe(before + 1);
    expect(pts.at(-1)?.name).toBe("Grandma's hill");
    expect(store.get("evacup.points.custom.v1")).toContain("Grandma's hill");
  });
  it("persists the auto-download setting locally", async () => {
    const a = createMockAdapter(memoryStore());
    expect((await a.getMapPack()).autoDownloadOnAlert).toBe(true);
    await a.setAutoDownload(false);
    expect((await a.getMapPack()).autoDownloadOnAlert).toBe(false);
  });
});

describe("core DecisionAction mapping", () => {
  it("maps core actions to UI levels", () => {
    expect(levelFromAction("GO")).toBe("go");
    expect(levelFromAction("GO_NOW")).toBe("go-now");
    expect(levelFromAction("STAY")).toBe("stay");
    expect(levelFromAction("NO_DATA")).toBe("no-data");
  });
});

describe("storage validation", () => {
  it("ignores invalid custom-point payloads", () => {
    expect(parseCustomPoints(null)).toEqual([]);
    expect(parseCustomPoints("nope")).toEqual([]);
    expect(parseCustomPoints([{ id: 1, name: "x" }])).toEqual([]);
    expect(
      parseCustomPoints([
        { id: "ok", name: "Hill", kind: "custom", inZone: false, detail: "yours" },
        { id: "bad", name: "Nope", kind: "other", inZone: false, detail: "x" },
      ]),
    ).toHaveLength(1);
  });
  it("readBoolean only accepts booleans", () => {
    const s = memoryStore();
    s.set("k", JSON.stringify("yes"));
    expect(readBoolean(s, "k", true)).toBe(true);
    s.set("k", JSON.stringify(false));
    expect(readBoolean(s, "k", true)).toBe(false);
    s.set("k", "{not json");
    expect(readJson(s, "k")).toBeNull();
  });
  it("getAlertDetail comes from the adapter, not a hardcoded URL in the result shape", async () => {
    const a = createMockAdapter(memoryStore());
    const d = await a.getAlertDetail("go-now");
    expect(d.officialUrl).toMatch(/^https:\/\//);
    expect(d.officialLabel.length).toBeGreaterThan(0);
    expect(d.why.length).toBeGreaterThan(0);
  });
});
