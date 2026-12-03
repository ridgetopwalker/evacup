import { describe, expect, it } from "vitest";
import { createMockAdapter } from "../src/adapter/mockAdapter";
import { memoryStore } from "../src/adapter/storage";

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

import { levelFromAction } from "../src/adapter/types";

describe("core DecisionAction mapping", () => {
  it("maps core actions to UI levels", () => {
    expect(levelFromAction("GO")).toBe("go");
    expect(levelFromAction("GO_NOW")).toBe("go-now");
    expect(levelFromAction("STAY")).toBe("stay");
    expect(levelFromAction("NO_DATA")).toBe("no-data");
  });
});
