import { beforeEach, describe, expect, it, vi } from "vitest";

/** Fake MapLibre map: records camera calls; "load" fires only when the test says so. */
const calls: { name: string; arg?: unknown }[] = [];
const sources = new Map<string, unknown>();
let fire: Record<string, (() => void)[]> = {};
vi.mock("maplibre-gl", () => {
  class FakeMap {
    zoom = 12;
    constructor(_o: unknown) {}
    on(ev: string, fn: () => void) {
      (fire[ev] ??= []).push(fn);
    }
    once(ev: string, fn: () => void) {
      this.on(ev, fn);
    }
    off() {}
    addSource(id: string, spec: { data: unknown }) {
      sources.set(id, spec.data);
    }
    addLayer() {}
    getSource(id: string) {
      if (!sources.has(id)) return undefined;
      return { setData: (data: unknown) => sources.set(id, data) };
    }
    getLayer() {
      return undefined;
    }
    getCanvas() {
      return document.createElement("canvas");
    }
    setLayoutProperty() {}
    resize() {
      calls.push({ name: "resize" });
    }
    fitBounds(b: unknown) {
      calls.push({ name: "fitBounds", arg: b });
    }
    project() {
      return { x: 0, y: 0 };
    }
    getZoom() {
      return this.zoom;
    }
    setZoom(z: number) {
      this.zoom = z;
      calls.push({ name: "setZoom", arg: z });
    }
    jumpTo(o: unknown) {
      calls.push({ name: "jumpTo", arg: o });
    }
    flyTo(o: unknown) {
      calls.push({ name: "flyTo", arg: o });
    }
    easeTo(o: unknown) {
      calls.push({ name: "easeTo", arg: o });
    }
    remove() {}
  }
  const mod = { Map: FakeMap, setWorkerUrl: () => undefined, addProtocol: () => undefined };
  return { ...mod, default: mod };
});
vi.mock("maplibre-gl/dist/maplibre-gl.css", () => ({}));
vi.mock("maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url", () => ({ default: "worker.js" }));

import { FOCUS_ZOOM, focusCamera, mountMap } from "../src/ui/map";
import { createMockAdapter } from "../src/adapter/mockAdapter";
import { memoryStore } from "../src/adapter/storage";
import type { RouteView } from "../src/adapter/types";

const layers = { bounds: [-123.99, 45.95, -123.88, 46.05] } as never;
const P: [number, number] = [-123.92, 45.99];

function setup() {
  document.body.innerHTML = '<div class="map-wrap"><div id="m"></div><aside data-map-point-card></aside></div>';
  const el = document.getElementById("m")!;
  Object.defineProperty(el, "clientHeight", { value: 700 });
  Object.defineProperty(el, "clientWidth", { value: 390 });
  const card = document.querySelector<HTMLElement>("[data-map-point-card]")!;
  card.getBoundingClientRect = () => ({ height: 220 }) as DOMRect;
  return el;
}
const load = () => (fire.load ?? []).forEach((f) => f());

beforeEach(() => {
  calls.length = 0;
  sources.clear();
  fire = {};
});

describe("navigation route sources", () => {
  const nextRoute = {
    start: [-123.93, 45.99],
    end: [-123.90, 45.97],
    geometry: [[-123.93, 45.99], [-123.92, 45.98], [-123.90, 45.97]],
  } satisfies Pick<RouteView, "start" | "end" | "geometry">;

  function expectNewRouteSources() {
    expect(sources.get("route")).toMatchObject({ geometry: { type: "LineString", coordinates: nextRoute.geometry } });
    expect(sources.get("start")).toMatchObject({ geometry: { type: "Point", coordinates: nextRoute.start } });
    expect(sources.get("end")).toMatchObject({ geometry: { type: "Point", coordinates: nextRoute.end } });
  }

  it("draws and frames the latest complete route when the map loads", async () => {
    const oldRoute = await createMockAdapter(memoryStore()).getRoute("go-now");
    const handle = await mountMap(setup(), oldRoute, { layers });
    handle.setRoute!(nextRoute);
    expect(sources.has("route")).toBe(false);
    load();
    expectNewRouteSources();
    expect(calls.find((call) => call.name === "fitBounds")?.arg).toEqual([[-123.93, 45.97], [-123.90, 45.99]]);
    handle.destroy();
  });

  it("updates the route and both markers after load", async () => {
    const oldRoute = await createMockAdapter(memoryStore()).getRoute("go-now");
    const handle = await mountMap(setup(), oldRoute, { layers });
    load();
    expect(sources.get("start")).toMatchObject({ geometry: { coordinates: oldRoute.start } });
    expect(sources.get("end")).toMatchObject({ geometry: { coordinates: oldRoute.end } });
    handle.setRoute!(nextRoute);
    expectNewRouteSources();
    handle.destroy();
  });
});

describe("Map opened from a Points row is focused on the point (Sean 4:03 PM)", () => {
  it("camera: centred on the point at z16, bottom padding = card height + margin", () => {
    const cam = focusCamera(P, 220, 700);
    expect(cam.center).toEqual(P);
    expect(cam.zoom).toBe(FOCUS_ZOOM);
    expect(FOCUS_ZOOM).toBe(16);
    expect(cam.padding.bottom).toBe(244);
    expect(focusCamera(P, 0, 700).padding.bottom).toBe(0);
    // A huge card never hides the whole map.
    expect(focusCamera(P, 900, 700).padding.bottom).toBeLessThanOrEqual(700 - 72 - 120);
  });

  it("focus given at mount is applied after the load-time area fit (root cause: fitBounds overrode it)", async () => {
    const el = setup();
    await mountMap(el, undefined, { layers, focus: { location: P, name: "Hill" } });
    expect(calls.find((c) => c.name === "jumpTo" || c.name === "flyTo")).toBeUndefined();
    load();
    const fit = calls.findIndex((c) => c.name === "fitBounds");
    const jump = calls.findIndex((c) => c.name === "jumpTo");
    expect(fit).toBeGreaterThanOrEqual(0);
    expect(jump).toBeGreaterThan(fit);
    const cam = calls[jump]!.arg as ReturnType<typeof focusCamera>;
    expect(cam.center).toEqual(P);
    expect(cam.zoom).toBe(16);
    expect(cam.padding.bottom).toBe(244);
    // Nothing moves the camera after the focus.
    expect(calls.slice(jump + 1).some((c) => ["fitBounds", "setZoom", "jumpTo", "flyTo"].includes(c.name))).toBe(false);
    expect(el.dataset.mapFocus).toBe("1");
  });

  it("focusPoint called before load is queued, not lost", async () => {
    const el = setup();
    const h = await mountMap(el, undefined, { layers });
    h.focusPoint?.(P, "Hill");
    expect(calls.some((c) => c.name === "flyTo" || c.name === "jumpTo")).toBe(false);
    load();
    const last = calls.filter((c) => c.name === "jumpTo").pop();
    expect((last?.arg as { center: number[] }).center).toEqual(P);
  });

  it("without focus (Home area row) the map stays on the area view", async () => {
    const el = setup();
    await mountMap(el, undefined, { layers });
    load();
    expect(calls.some((c) => c.name === "fitBounds")).toBe(true);
    expect(calls.some((c) => c.name === "jumpTo" || c.name === "flyTo")).toBe(false);
  });

  it("after load, a point tap flies to the point at z16", async () => {
    const el = setup();
    const h = await mountMap(el, undefined, { layers });
    load();
    h.focusPoint?.(P, "Hill");
    const fly = calls.filter((c) => c.name === "flyTo" || c.name === "jumpTo").pop();
    expect((fly?.arg as { zoom: number }).zoom).toBe(16);
  });
});
