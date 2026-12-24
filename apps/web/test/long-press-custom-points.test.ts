import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createCoreAdapter } from "../src/adapter/coreAdapter";
import { memoryPackSource } from "../src/adapter/packSource";
import { memoryStore } from "../src/adapter/storage";
import type { GeoJsonFeatureCollection, LngLat } from "../src/adapter/types";
import { checkDangerZone, dangerZoneLabel } from "../src/map/customPointZone";
import { idleFlow, reduceFlow, type FlowEvent, type FlowState } from "../src/map/customPointFlow";
import { attachLongPress } from "../src/map/longPress";

const here = path.dirname(fileURLToPath(import.meta.url));
const lbDir = path.resolve(here, "../public/packs/long-beach-wa");

function lbFiles(): Record<string, Uint8Array> {
  const out: Record<string, Uint8Array> = {};
  for (const name of ["manifest.json", "attribution.json", "zones.json", "safe-points.json", "graph.json", "area-names.json", "routes.json"]) {
    out[name] = new Uint8Array(readFileSync(path.join(lbDir, name)));
  }
  return out;
}

/** The Long Beach zones as the map layers carry them (with tsunamiSource local/distant). */
async function lbZones(): Promise<GeoJsonFeatureCollection> {
  const a = createCoreAdapter({ pack: memoryPackSource(lbFiles()), pmtilesUrl: "packs/long-beach-wa/basemap.pmtiles", store: memoryStore() });
  return (await a.getMapLayers()).zones;
}

// Spots checked against the Long Beach pack: the beach by the boardwalk is in the hazard zones,
// the Long Beach Assembly Area and School Hill are official high-ground assembly areas.
const BEACH: LngLat = [-124.07, 46.3524];
const SAFE: LngLat = [-124.016485, 46.352417];

describe("danger-zone check for long-press custom points", () => {
  it("tells local and distant tsunami zones apart on the Long Beach pack", async () => {
    const zones = await lbZones();
    const beach = checkDangerZone(BEACH, zones);
    expect(beach.status).toBe("inside");
    expect(beach.local || beach.distant).toBe(true);
    expect(dangerZoneLabel(beach)).toMatch(/tsunami hazard zone/);
    const safe = checkDangerZone(SAFE, zones);
    expect(safe.status).toBe("outside");
    expect(dangerZoneLabel(safe)).toBe("");
  });

  it("names local, distant and both zones", () => {
    const sq = (x0: number, y0: number, x1: number, y1: number) => [[ [x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0] ]];
    const zones = {
      features: [
        { type: "Feature", properties: { hazard: "tsunami", tsunamiSource: "local" }, geometry: { type: "Polygon", coordinates: sq(0, 0, 2, 2) } },
        { type: "Feature", properties: { hazard: "tsunami", tsunamiSource: "distant" }, geometry: { type: "Polygon", coordinates: sq(1, 1, 3, 3) } },
        { type: "Feature", properties: { hazard: "tsunami", outsideHazard: true }, geometry: { type: "Polygon", coordinates: sq(5, 5, 6, 6) } },
      ],
    } as unknown as GeoJsonFeatureCollection;
    expect(checkDangerZone([0.5, 0.5], zones)).toMatchObject({ status: "inside", local: true, distant: false });
    expect(checkDangerZone([2.5, 2.5], zones)).toMatchObject({ status: "inside", local: false, distant: true });
    expect(checkDangerZone([1.5, 1.5], zones)).toMatchObject({ status: "inside", local: true, distant: true });
    expect(dangerZoneLabel(checkDangerZone([1.5, 1.5], zones))).toContain("local (Cascadia) and distant (Alaska)");
    // An "outside hazard" polygon is high ground, never a danger zone.
    expect(checkDangerZone([5.5, 5.5], zones).status).toBe("outside");
    expect(checkDangerZone([4, 4], zones).status).toBe("outside");
  });

  it("reports unknown when the pack has no tsunami zones", () => {
    expect(checkDangerZone([0, 0], { features: [] }).status).toBe("unknown");
    expect(checkDangerZone([0, 0], undefined).status).toBe("unknown");
  });
});

describe("two-step danger-zone confirmation state machine", () => {
  const outside = { status: "outside" as const, local: false, distant: false, unspecified: false };
  const inside = { status: "inside" as const, local: true, distant: false, unspecified: false };
  const run = (events: FlowEvent[], start: FlowState = idleFlow) => {
    let state = start;
    const saves: unknown[] = [];
    for (const e of events) {
      const r = reduceFlow(state, e);
      state = r.state;
      if (r.save) saves.push(r.save);
    }
    return { state, saves };
  };
  const open = (check: typeof outside | typeof inside): FlowEvent => ({ type: "open", location: SAFE, check });

  it("outside the danger zone: menu, one confirm, saved", () => {
    const { state, saves } = run([open(outside), { type: "name", name: "Hill house" }, { type: "proceed" }]);
    expect(state.step).toBe("confirm");
    expect(saves).toEqual([]);
    const done = run([{ type: "continueAnyway" }], state);
    expect(done.saves).toEqual([{ name: "Hill house", location: SAFE, inDangerZone: false }]);
  });

  it("inside the danger zone: needs two separate confirmations before saving", () => {
    const first = run([open(inside), { type: "proceed" }]);
    expect(first.state.step).toBe("warn1");
    expect(first.saves).toEqual([]);
    const second = run([{ type: "continueAnyway" }], first.state);
    expect(second.state.step).toBe("warn2");
    expect(second.saves).toEqual([]);
    // The final-save event does nothing before the second warning is showing.
    expect(run([{ type: "saveAnyway" }], first.state).saves).toEqual([]);
    // Sean (Dec 21, 2026): the final save also needs a reason picked on the second warning.
    expect(run([{ type: "saveAnyway" }], second.state).saves).toEqual([]);
    const done = run([{ type: "reason", reason: "evacuation-structure" }, { type: "saveAnyway" }], second.state);
    expect(done.saves).toEqual([
      { name: "Custom point", location: SAFE, inDangerZone: true, reason: "evacuation-structure" },
    ]);
  });

  it("cancel at either warning saves nothing", () => {
    const w1 = run([open(inside), { type: "proceed" }]).state;
    expect(run([{ type: "cancel" }], w1)).toMatchObject({ state: { step: "menu" }, saves: [] });
    const w2 = run([{ type: "continueAnyway" }], w1).state;
    expect(run([{ type: "cancel" }], w2)).toMatchObject({ state: { step: "menu" }, saves: [] });
  });

  it("unknown zone data is treated with care: two confirmations", () => {
    const unknown = { status: "unknown" as const, local: false, distant: false, unspecified: false };
    expect(run([{ type: "open", location: SAFE, check: unknown }, { type: "proceed" }]).state.step).toBe("warn1");
  });

  it("crosshair fine-tuning moves the candidate and applies the same rule at Set here", () => {
    const adj = run([open(inside), { type: "adjust" }]);
    expect(adj.state.step).toBe("adjust");
    const moved = run([{ type: "moved", location: BEACH, check: inside }], adj.state);
    expect(moved.state.location).toEqual(BEACH);
    // Moved onto safe ground: one confirm, saved at the new centre.
    const safe = run([{ type: "moved", location: SAFE, check: outside }, { type: "setHere" }], moved.state);
    expect(safe.state.step).toBe("confirm");
    expect(run([{ type: "continueAnyway" }], safe.state).saves).toEqual([{ name: "Custom point", location: SAFE, inDangerZone: false }]);
    // Still in the zone: both warnings.
    expect(run([{ type: "setHere" }], moved.state).state.step).toBe("warn1");
    const back = run([{ type: "setHere" }, { type: "cancel" }], moved.state);
    expect(back.state.step).toBe("adjust");
  });
});

describe("custom point persistence per pack", () => {
  it("saves, lists with zone status, renames, removes, and keeps other packs' points", async () => {
    const store = memoryStore();
    const a = createCoreAdapter({ pack: memoryPackSource(lbFiles()), pmtilesUrl: "packs/long-beach-wa/basemap.pmtiles", store });
    const packId = (await a.getAreaPack!()).packId;
    const safe = await a.addCustomPoint({ name: "My hill", location: SAFE });
    const beach = await a.addCustomPoint({ name: "Beach", location: BEACH });
    expect(safe.inZone).toBe(false);
    expect(beach.inZone).toBe(true);
    // A point from another pack stays stored but is not listed here.
    const raw = JSON.parse(store.get("evacup.points.custom.v1")!) as Record<string, unknown>[];
    expect(raw.every((p) => p.packId === packId)).toBe(true);
    raw.push({ id: "custom-other", name: "Other area", kind: "custom", detail: "", packId: "another-pack", location: [0, 0] });
    store.set("evacup.points.custom.v1", JSON.stringify(raw));
    let listed = (await a.listPoints()).filter((p) => p.kind === "custom");
    expect(listed.map((p) => p.name).sort()).toEqual(["Beach", "My hill"]);
    await a.renameCustomPoint!(safe.id, "Grandma's hill");
    await a.removeCustomPoint!(beach.id);
    listed = (await a.listPoints()).filter((p) => p.kind === "custom");
    expect(listed.map((p) => p.name)).toEqual(["Grandma's hill"]);
    const after = JSON.parse(store.get("evacup.points.custom.v1")!) as { id: string }[];
    expect(after.some((p) => p.id === "custom-other")).toBe(true);
    // Reload: a fresh adapter on the same store still sees the saved point.
    const b = createCoreAdapter({ pack: memoryPackSource(lbFiles()), pmtilesUrl: "packs/long-beach-wa/basemap.pmtiles", store });
    expect((await b.listPoints()).some((p) => p.name === "Grandma's hill")).toBe(true);
    // Routable as a destination.
    const route = await b.getRouteTo(safe.id, SAFE);
    expect(route.destinationName).toBe("Grandma's hill");
  });

  it("still shows custom points saved by older builds (no packId)", async () => {
    const store = memoryStore();
    store.set("evacup.points.custom.v1", JSON.stringify([{ id: "custom-old", name: "Old spot", kind: "custom", detail: "", location: SAFE }]));
    const a = createCoreAdapter({ pack: memoryPackSource(lbFiles()), pmtilesUrl: "packs/long-beach-wa/basemap.pmtiles", store });
    expect((await a.listPoints()).some((p) => p.id === "custom-old")).toBe(true);
  });
});

describe("long-press detection", () => {
  let el: HTMLElement;
  beforeEach(() => {
    vi.useFakeTimers();
    el = document.createElement("div");
    el.getBoundingClientRect = () => ({ left: 0, top: 0, right: 400, bottom: 800, width: 400, height: 800, x: 0, y: 0, toJSON: () => ({}) });
    document.body.appendChild(el);
  });
  afterEach(() => {
    vi.useRealTimers();
    el.remove();
  });
  const pointer = (type: string, x: number, y: number, extra: Record<string, unknown> = {}) => {
    const e = new MouseEvent(type, { bubbles: true, clientX: x, clientY: y, button: 0 });
    Object.assign(e, { pointerId: 1, pointerType: "touch", ...extra });
    el.dispatchEvent(e);
  };

  it("fires after holding still for 500 ms and swallows the click that follows", () => {
    const hits: unknown[] = [];
    attachLongPress(el, { toLngLat: (x, y) => [x, y], onLongPress: (p) => hits.push(p) });
    pointer("pointerdown", 50, 60);
    vi.advanceTimersByTime(499);
    expect(hits).toHaveLength(0);
    vi.advanceTimersByTime(2);
    expect(hits).toEqual([{ x: 50, y: 60, lngLat: [50, 60] }]);
    pointer("pointerup", 50, 60);
    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    const below = vi.fn();
    el.addEventListener("click", below);
    el.dispatchEvent(click);
    expect(below).not.toHaveBeenCalled();
  });

  it("cancels when the finger moves more than 10 px, lifts early, or a second finger lands", () => {
    const hit = vi.fn();
    attachLongPress(el, { toLngLat: (x, y) => [x, y], onLongPress: hit });
    pointer("pointerdown", 50, 60);
    pointer("pointermove", 62, 60);
    vi.advanceTimersByTime(600);
    pointer("pointerup", 62, 60);
    pointer("pointerdown", 50, 60);
    vi.advanceTimersByTime(300);
    pointer("pointerup", 50, 60);
    vi.advanceTimersByTime(600);
    pointer("pointerdown", 50, 60);
    pointer("pointerdown", 90, 90, { pointerId: 2 });
    vi.advanceTimersByTime(600);
    expect(hit).not.toHaveBeenCalled();
  });

  it("small finger jitter under 10 px still counts, and right-click opens the menu", () => {
    const hit = vi.fn();
    attachLongPress(el, { toLngLat: (x, y) => [x, y], onLongPress: hit, rightClickOpens: true });
    pointer("pointerdown", 50, 60);
    pointer("pointermove", 55, 64);
    vi.advanceTimersByTime(600);
    expect(hit).toHaveBeenCalledTimes(1);
    const ctx = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 10, clientY: 20, button: 2 });
    Object.assign(ctx, { pointerType: "mouse" });
    el.dispatchEvent(ctx);
    expect(ctx.defaultPrevented).toBe(true);
    expect(hit).toHaveBeenCalledTimes(2);
  });
});
