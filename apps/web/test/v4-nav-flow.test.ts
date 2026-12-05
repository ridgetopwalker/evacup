import { seedStoredArea } from "./area-setup";
import { beforeEach, describe, expect, it, vi } from "vitest";

// jsdom has no canvas: stand in for the one map so the nav screen (and its flows) can render.
const mapSpy = vi.hoisted(() => ({
  mountImpl: null as null | (() => Promise<Record<string, unknown>>),
  lastHandle: null as null | Record<string, unknown>,
  geometries: [] as unknown[],
  destroyedCount: 0,
}));
vi.mock("../src/ui/map", () => {
  const makeHandle = () => {
    const h = {
      destroy: vi.fn(() => {
        mapSpy.destroyedCount += 1;
      }),
      setVisibility: vi.fn(),
      resize: vi.fn(),
      setBearing: vi.fn(),
      setPitch: vi.fn(),
      easeToCenter: vi.fn(),
      setRoute: vi.fn(({ geometry }: { geometry: unknown }) => {
        mapSpy.geometries.push(geometry);
      }),
      setDangerZoneShown: vi.fn(),
      focusPoint: vi.fn(),
      clearFocus: vi.fn(),
    };
    mapSpy.lastHandle = h;
    return h;
  };
  return {
    mountMap: async () => (mapSpy.mountImpl ? mapSpy.mountImpl() : makeHandle()),
  };
});

import { createMockAdapter } from "../src/adapter/mockAdapter";
import { memoryStore } from "../src/adapter/storage";
import { createApp } from "../src/app";
import { MOCK_POINTS } from "../src/adapter/mockData";
import { tabsCopy } from "../src/tabs/tabsCopy";
import { getChosenId, setChooseDestinationFlag, setChosenId, setPendingChange } from "../src/tabs/destination";
import { getNavView, startNavSession } from "../src/tabs/navSession";
import { navCopy } from "../src/nav/navCopy";
import { navPhoneScreen } from "../src/screens/nav";
import type { RouteView } from "../src/adapter/types";

const text = (el: Element | null) => (el?.textContent ?? "").replace(/\s+/g, " ").trim();
const custom = MOCK_POINTS.find((p) => p.id === "custom-wahanna")!;
const hazardCustom = MOCK_POINTS.find((p) => p.id === "custom-avenue-u")!;

const STEPS = [
  { instruction: "Head north", maneuver: "start", distanceM: 10 },
  { instruction: "Turn right onto the trail", maneuver: "turn-right", distanceM: 200 },
  { instruction: "Turn left onto Oak Ave", maneuver: "turn-left", distanceM: 150, edgeName: "Oak Ave" },
  { instruction: "Arrive", maneuver: "arrive", distanceM: 0 },
] as const;

/** Mock adapter with route steps (the stock mock route has none) and a slower getRouteTo. */
function adapterWithSteps(delayMs = 60) {
  const a = createMockAdapter(memoryStore());
  const getRoute = a.getRoute.bind(a);
  const getRouteTo = a.getRouteTo.bind(a);
  a.getRoute = async (s) => ({ ...(await getRoute(s)), steps: STEPS.map((x) => ({ ...x })) });
  a.getRouteTo = async (id, start) => {
    await new Promise((r) => setTimeout(r, delayMs));
    const r = await getRouteTo(id, start);
    return r.noRoute ? r : { ...r, steps: STEPS.map((x) => ({ ...x })) };
  };
  return a;
}

async function renderAt(hash: string, adapter = adapterWithSteps()) {
  const root = document.createElement("div");
  root.id = "app";
  document.body.appendChild(root);
  const app = createApp(root, adapter, { desktopMinWidth: 10_000 });
  history.replaceState(null, "", hash);
  await app.render();
  await new Promise((r) => setTimeout(r, 0));
  return { root, app };
}

beforeEach(async () => {
  await new Promise((r) => setTimeout(r, 15));
  document.body.innerHTML = "";
  localStorage.clear();
  seedStoredArea();
  sessionStorage.clear();
  setChooseDestinationFlag(null);
  mapSpy.mountImpl = null;
  mapSpy.lastHandle = null;
  mapSpy.geometries = [];
  mapSpy.destroyedCount = 0;
});

describe("nav flows (map stubbed)", () => {
  it("redraws the full turn card in place when the destination and first maneuver change", async () => {
    const adapter = adapterWithSteps(0);
    const initial: RouteView = { ...(await adapter.getRoute("safe")), steps: [{ instruction: "Turn left", maneuver: "turn-left" }] };
    vi.spyOn(adapter, "getRoute").mockResolvedValue(initial);
    const right: RouteView = {
      ...(await adapter.getRouteTo(custom.id)),
      steps: [{ instruction: "Turn right onto Oak Ave", maneuver: "turn-right", distanceM: 200, edgeName: "Oak Ave" }],
    };
    const arrived: RouteView = {
      ...(await adapter.getRouteTo(hazardCustom.id)),
      steps: [{ instruction: "Arrive", maneuver: "arrive", distanceM: 0 }],
    };
    let finishChange: (r: RouteView) => void = () => undefined;
    vi.spyOn(adapter, "getRouteTo").mockImplementation(() => new Promise((resolve) => { finishChange = resolve; }));
    setPendingChange(custom.id);
    const { root, app } = await renderAt("#/nav", adapter);
    const card = () => root.querySelector("[data-instr-card]")!;
    const live = () => root.querySelector("[data-nav-live]")!;
    const arrow = () => card().querySelector(".instr-arrow svg")!.outerHTML;
    const leftArrow = arrow();
    const firstCard = card();
    const firstLive = live();
    expect(card().querySelector("[data-instr-distance]")).toBeNull();

    const fresh = document.createElement("div");
    fresh.innerHTML = navPhoneScreen(right, { frame: false, mockPill: false });
    await vi.waitFor(() => expect(adapter.getRouteTo).toHaveBeenCalledTimes(1));
    finishChange(right);
    await vi.waitFor(() => expect(getChosenId()).toBe(custom.id));
    expect(card()).toBe(firstCard);
    expect(live()).toBe(firstLive);
    expect(arrow()).not.toBe(leftArrow);
    expect(card().innerHTML).toBe(fresh.querySelector("[data-instr-card]")!.innerHTML);
    expect(text(card().querySelector("[data-instr-distance]"))).toBeTruthy();
    expect(live().getAttribute("aria-live")).toBe("polite");
    expect(text(live())).toBe(text(fresh.querySelector("[data-nav-live]")));

    setPendingChange(hazardCustom.id);
    await app.render();
    const secondCard = card();
    await vi.waitFor(() => expect(adapter.getRouteTo).toHaveBeenCalledTimes(2));
    finishChange(arrived);
    await vi.waitFor(() => expect(getChosenId()).toBe(hazardCustom.id));
    expect(card()).toBe(secondCard);
    expect(card().querySelector("[data-instr-distance]")).toBeNull();
    expect(card().classList.contains("msg")).toBe(true);
    expect(text(card().querySelector(".instr-sub"))).toBe(navCopy.arrivedInHazard);
    expect(text(live())).toContain(navCopy.arrivedInHazard);
    app.destroy();
  });

  it("the hazard line stays on the destination row once chosen", async () => {
    setChosenId(hazardCustom.id);
    startNavSession();
    sessionStorage.setItem("evacup.nav.startCard.v1", "closed");
    const nav = await renderAt("#/nav");
    expect(text(nav.root.querySelector("[data-dir-dest] [data-dest-hazard]"))).toBe(tabsCopy.toastHazard);
    expect(text(nav.root.querySelector("[data-dir-dest] [data-tag-custom]"))).toBe(tabsCopy.tagCustom);
    nav.app.destroy();
  });

  it("with the nearest default there is no hazard line on the destination row", async () => {
    startNavSession();
    sessionStorage.setItem("evacup.nav.startCard.v1", "closed");
    const nav = await renderAt("#/nav");
    expect(nav.root.querySelector("[data-dir-dest] [data-dest-hazard]")).toBeNull();
    nav.app.destroy();
  });

  it("mid-trip change shows 'Finding a way to …', then the toast; no start card appears; session kept", async () => {
    startNavSession();
    sessionStorage.setItem("evacup.nav.startCard.v1", "closed");
    sessionStorage.setItem("evacup.dest.pending.v1", custom.id);
    const { root, app } = await renderAt("#/nav");
    expect(text(root.querySelector("[data-nav-toast]"))).toBe(`Finding a way to ${custom.name}…`);
    await new Promise((r) => setTimeout(r, 150));
    expect(text(root.querySelector("[data-toast-main]"))).toBe(`Going to ${custom.name}. New route found.`);
    expect(root.querySelector("[data-toast-hazard]")).toBeNull();
    expect(root.querySelector("[data-start-card]")).toBeNull();
    expect(getChosenId()).toBe(custom.id);
    expect(sessionStorage.getItem("evacup.nav.active.v1")).toBe("1");
    expect(text(root.querySelector("[data-dir-dest-name]"))).toBe(`To ${custom.name}`);
    app.destroy();
  });

  it("with a hazard point the toast adds the hazard line, and the row keeps it", async () => {
    startNavSession();
    sessionStorage.setItem("evacup.nav.startCard.v1", "closed");
    sessionStorage.setItem("evacup.dest.pending.v1", hazardCustom.id);
    const { root, app } = await renderAt("#/nav");
    await new Promise((r) => setTimeout(r, 150));
    expect(text(root.querySelector("[data-toast-hazard]"))).toBe(tabsCopy.toastHazard);
    expect(text(root.querySelector("[data-dir-dest] [data-dest-hazard]"))).toBe(tabsCopy.toastHazard);
    app.destroy();
  });

  it("an unreachable point keeps the old route and shows the failure line", async () => {
    startNavSession();
    sessionStorage.setItem("evacup.nav.startCard.v1", "closed");
    sessionStorage.setItem("evacup.dest.pending.v1", "custom-wahanna");
    const adapter = adapterWithSteps(5);
    const orig = adapter.getRouteTo.bind(adapter);
    adapter.getRouteTo = async (id, start) => ({ ...(await orig(id, start)), noRoute: true });
    const root = document.createElement("div");
    document.body.appendChild(root);
    const app = createApp(root, adapter, { desktopMinWidth: 10_000 });
    history.replaceState(null, "", "#/nav");
    await app.render();
    await new Promise((r) => setTimeout(r, 150));
    expect(text(root.querySelector("[data-toast-main]"))).toMatch(/^Couldn't find a route to Friend's house on Wahanna Road\. Still going to .+\.$/);
    expect(getChosenId()).toBeNull();
    app.destroy();
  });

  it("the Map | Directions choice is kept for the trip and applied on re-render", async () => {
    startNavSession();
    sessionStorage.setItem("evacup.nav.startCard.v1", "closed");
    const { root, app } = await renderAt("#/nav");
    expect(root.querySelector(".route-view")!.getAttribute("data-nav-view")).toBe("map");
    root.querySelector<HTMLElement>('[data-nav-view-tab="directions"]')!.click();
    expect(root.querySelector(".route-view")!.getAttribute("data-nav-view")).toBe("directions");
    expect(root.querySelector('[data-nav-view-tab="directions"]')!.getAttribute("aria-selected")).toBe("true");
    expect(text(root.querySelector("[data-view-live]"))).toBe("Directions view");
    expect(getNavView()).toBe("directions");
    app.destroy();
    document.body.innerHTML = "";
    const again = await renderAt("#/nav");
    expect(again.root.querySelector(".route-view")!.getAttribute("data-nav-view")).toBe("directions");
    again.root.querySelector<HTMLElement>('[data-nav-view-tab="map"]')!.click();
    expect(text(again.root.querySelector("[data-view-live]"))).toBe("Map view");
    again.app.destroy();
  });

  it("Change in the Directions view opens the chooser from nav; the toast closes with its X", async () => {
    startNavSession();
    sessionStorage.setItem("evacup.nav.startCard.v1", "closed");
    sessionStorage.setItem("evacup.dest.pending.v1", custom.id);
    const { root, app } = await renderAt("#/nav");
    await new Promise((r) => setTimeout(r, 150));
    root.querySelector<HTMLElement>("[data-toast-dismiss]")!.click();
    expect(root.querySelector("[data-nav-toast]")).toBeNull();
    expect(root.querySelector<HTMLAnchorElement>(".dir-change")!.getAttribute("href")).toContain("#/choose");
    expect(root.querySelector<HTMLAnchorElement>(".dir-change")!.getAttribute("href")).toContain("from=nav");
    app.destroy();
  });

  it("arrival uses the new destination (I've arrived keeps the id of the chosen point)", async () => {
    setChosenId(custom.id);
    startNavSession();
    sessionStorage.setItem("evacup.nav.startCard.v1", "closed");
    const { root, app } = await renderAt("#/nav");
    root.querySelector<HTMLElement>("[data-arrived]")!.click();
    const saved = JSON.stringify(Object.entries(sessionStorage)) + JSON.stringify(Object.entries(localStorage));
    expect(saved).toContain(custom.id);
    expect(getChosenId()).toBeNull();
    app.destroy();
  });

  it("Finding 2: mid-trip change keeps the GPS-start route in place without calling getRoute or re-routing from default", async () => {
    const gpsFix: [number, number] = [-123.9255, 45.9911];
    const hasPerms = "permissions" in navigator;
    const hasGeo = "geolocation" in navigator;
    const origPerms = navigator.permissions;
    const origGeo = navigator.geolocation;
    Object.defineProperty(navigator, "permissions", {
      configurable: true,
      value: { query: async () => ({ state: "granted" }) },
    });
    Object.defineProperty(navigator, "geolocation", {
      configurable: true,
      value: {
        getCurrentPosition: (ok: PositionCallback) =>
          ok({ coords: { latitude: gpsFix[1], longitude: gpsFix[0], accuracy: 10 } } as GeolocationPosition),
        watchPosition: () => 1,
        clearWatch: () => undefined,
      },
    });
    try {
      startNavSession();
      sessionStorage.setItem("evacup.nav.startCard.v1", "closed");
      sessionStorage.setItem("evacup.dest.pending.v1", custom.id);
      const adapter = adapterWithSteps(10);
      const getRouteSpy = vi.spyOn(adapter, "getRoute");
      const origTo = adapter.getRouteTo.bind(adapter);
      const gpsGeom: [number, number][] = [gpsFix, [-123.928, 45.985], [custom.location![0], custom.location![1]]];
      const getRouteToSpy = vi.spyOn(adapter, "getRouteTo").mockImplementation(async (id, start) => {
        const r = await origTo(id, start);
        return { ...r, start: start ?? r.start, geometry: start ? gpsGeom : r.geometry };
      });
      const { root, app } = await renderAt("#/nav", adapter);
      expect(getRouteSpy).toHaveBeenCalledTimes(1);
      await new Promise((r) => setTimeout(r, 80));
      // getRouteTo called once with the live GPS fix, never again without a fix; getRoute never called again.
      expect(getRouteToSpy).toHaveBeenCalledTimes(1);
      expect(getRouteToSpy).toHaveBeenCalledWith(custom.id, gpsFix);
      expect(getRouteSpy).toHaveBeenCalledTimes(1);
      expect(mapSpy.geometries).toContainEqual(gpsGeom);
      expect(text(root.querySelector("[data-toast-main]"))).toBe(`Going to ${custom.name}. New route found.`);
      expect(text(root.querySelector("[data-dir-dest-name]"))).toBe(`To ${custom.name}`);
      // Visiting Details and Chooser mid-trip reads activeRoute without re-routing.
      history.replaceState(null, "", "#/details");
      await app.render();
      expect(getRouteSpy).toHaveBeenCalledTimes(1);
      expect(getRouteToSpy).toHaveBeenCalledTimes(1);
      expect(text(root.querySelector(".details-body .v"))).toBe(`To ${custom.name}`);
      history.replaceState(null, "", "#/choose?from=details");
      await app.render();
      expect(getRouteSpy).toHaveBeenCalledTimes(1);
      expect(getRouteToSpy).toHaveBeenCalledTimes(1);
      // Returning to nav and tapping "I've arrived" records the in-place chosen destination.
      history.replaceState(null, "", "#/nav");
      await app.render();
      expect(getRouteSpy).toHaveBeenCalledTimes(1);
      expect(getRouteToSpy).toHaveBeenCalledTimes(1);
      root.querySelector<HTMLElement>("[data-arrived]")!.click();
      expect(JSON.stringify(Object.entries(localStorage))).toContain(custom.id);
      app.destroy();
    } finally {
      if (hasPerms) Object.defineProperty(navigator, "permissions", { configurable: true, value: origPerms });
      else delete (navigator as unknown as Record<string, unknown>).permissions;
      if (hasGeo) Object.defineProperty(navigator, "geolocation", { configurable: true, value: origGeo });
      else delete (navigator as unknown as Record<string, unknown>).geolocation;
    }
  });

  it("Finding 2: failed mid-trip getRouteTo leaves route, map, and chosen destination untouched without re-rendering", async () => {
    setChosenId(custom.id);
    startNavSession();
    sessionStorage.setItem("evacup.nav.startCard.v1", "closed");
    sessionStorage.setItem("evacup.dest.pending.v1", hazardCustom.id);
    const adapter = adapterWithSteps(10);
    const origTo = adapter.getRouteTo.bind(adapter);
    const getRouteSpy = vi.spyOn(adapter, "getRoute");
    const getRouteToSpy = vi.spyOn(adapter, "getRouteTo").mockImplementation(async (id, start) => {
      if (id === hazardCustom.id) return { ...(await origTo(id, start)), noRoute: true };
      return origTo(id, start);
    });
    const { root, app } = await renderAt("#/nav", adapter);
    const callsBefore = getRouteSpy.mock.calls.length;
    const destroyedBefore = mapSpy.destroyedCount;
    await new Promise((r) => setTimeout(r, 80));
    expect(getRouteToSpy).toHaveBeenCalledWith(hazardCustom.id, undefined);
    // Failure did NOT call core.getRoute, did NOT destroy/remount map, and kept chosen destination intact.
    expect(getRouteSpy.mock.calls.length).toBe(callsBefore);
    expect(mapSpy.destroyedCount).toBe(destroyedBefore);
    expect(getChosenId()).toBe(custom.id);
    expect(text(root.querySelector("[data-dir-dest-name]"))).toBe(`To ${custom.name}`);
    expect(text(root.querySelector("[data-toast-main]"))).toBe(
      `Couldn't find a route to ${hazardCustom.name}. Still going to ${custom.name}.`,
    );
    app.destroy();
  });

  it("Finding 7: repeated nav renders do not leak root click listeners and destroy removes tab listeners", async () => {
    startNavSession();
    sessionStorage.setItem("evacup.nav.startCard.v1", "closed");
    const root = document.createElement("div");
    root.id = "app";
    document.body.appendChild(root);
    let rootClicks = 0;
    const origAdd = root.addEventListener.bind(root);
    const origRemove = root.removeEventListener.bind(root);
    vi.spyOn(root, "addEventListener").mockImplementation((type, fn, opts) => {
      if (type === "click") rootClicks += 1;
      return origAdd(type, fn as EventListenerOrEventListenerObject, opts);
    });
    vi.spyOn(root, "removeEventListener").mockImplementation((type, fn, opts) => {
      if (type === "click") rootClicks -= 1;
      return origRemove(type, fn as EventListenerOrEventListenerObject, opts);
    });
    let docKeydowns = 0;
    const docAdd = document.addEventListener.bind(document);
    const docRem = document.removeEventListener.bind(document);
    const docAddSpy = vi.spyOn(document, "addEventListener").mockImplementation((type, fn, opts) => {
      if (type === "keydown") docKeydowns += 1;
      return docAdd(type, fn as EventListenerOrEventListenerObject, opts);
    });
    const docRemSpy = vi.spyOn(document, "removeEventListener").mockImplementation((type, fn, opts) => {
      if (type === "keydown") docKeydowns -= 1;
      return docRem(type, fn as EventListenerOrEventListenerObject, opts);
    });
    let winPopstates = 0;
    const winAdd = window.addEventListener.bind(window);
    const winRem = window.removeEventListener.bind(window);
    const winAddSpy = vi.spyOn(window, "addEventListener").mockImplementation((type, fn, opts) => {
      if (String(type) === "popstate") winPopstates += 1;
      return winAdd(type, fn as EventListenerOrEventListenerObject, opts);
    });
    const winRemSpy = vi.spyOn(window, "removeEventListener").mockImplementation((type, fn, opts) => {
      if (String(type) === "popstate") winPopstates -= 1;
      return winRem(type, fn as EventListenerOrEventListenerObject, opts);
    });
    try {
      const app = createApp(root, adapterWithSteps(5), { desktopMinWidth: 10_000 });
      history.replaceState(null, "", "#/nav");
      await app.render();
      const afterFirst = rootClicks;
      await app.render();
      await app.render();
      expect(rootClicks).toBe(afterFirst);
      expect(docKeydowns).toBe(1);
      expect(winPopstates).toBe(1);
      app.destroy();
      // Tab, nav notice, and area click listeners are removed (the one-time danger-zone listener remains).
      expect(rootClicks).toBe(afterFirst - 3);
      expect(docKeydowns).toBe(0);
      expect(winPopstates).toBe(0);
    } finally {
      docAddSpy.mockRestore();
      docRemSpy.mockRestore();
      winAddSpy.mockRestore();
      winRemSpy.mockRestore();
    }
  });

  it("Finding 7: a superseded async map mount destroys its stale handle and leaves the newer handle active", async () => {
    let resolveFirst!: (h: Record<string, unknown>) => void;
    let resolveSecond!: (h: Record<string, unknown>) => void;
    const staleHandle = {
      destroy: vi.fn(),
      setVisibility: vi.fn(),
      resize: vi.fn(),
      setBearing: vi.fn(),
      setPitch: vi.fn(),
      easeToCenter: vi.fn(),
      setRoute: vi.fn(),
      setDangerZoneShown: vi.fn(),
      focusPoint: vi.fn(),
      clearFocus: vi.fn(),
    };
    const freshHandle = {
      destroy: vi.fn(),
      setVisibility: vi.fn(),
      resize: vi.fn(),
      setBearing: vi.fn(),
      setPitch: vi.fn(),
      easeToCenter: vi.fn(),
      setRoute: vi.fn(),
      setDangerZoneShown: vi.fn(),
      focusPoint: vi.fn(),
      clearFocus: vi.fn(),
    };
    let count = 0;
    mapSpy.mountImpl = () => {
      count += 1;
      return new Promise((res) => {
        if (count === 1) resolveFirst = res;
        else resolveSecond = res;
      });
    };
    startNavSession();
    sessionStorage.setItem("evacup.nav.startCard.v1", "closed");
    const root = document.createElement("div");
    root.id = "app";
    document.body.appendChild(root);
    const app = createApp(root, adapterWithSteps(5), { desktopMinWidth: 10_000 });
    history.replaceState(null, "", "#/nav");
    const r1 = app.render();
    await new Promise((r) => setTimeout(r, 10));
    const r2 = app.render();
    await new Promise((r) => setTimeout(r, 10));
    resolveSecond(freshHandle);
    await r2;
    resolveFirst(staleHandle);
    await r1;
    expect(staleHandle.destroy).toHaveBeenCalledTimes(1);
    expect(freshHandle.destroy).toHaveBeenCalledTimes(0);
    app.destroy();
    expect(freshHandle.destroy).toHaveBeenCalledTimes(1);
  });

  it("Finding 7: a superseded async Map-tab mount destroys its stale handle", async () => {
    let resolveStale!: (h: Record<string, unknown>) => void;
    const staleHandle = {
      destroy: vi.fn(),
      setVisibility: vi.fn(),
      resize: vi.fn(),
      setBearing: vi.fn(),
      setPitch: vi.fn(),
      easeToCenter: vi.fn(),
      setRoute: vi.fn(),
      setDangerZoneShown: vi.fn(),
      focusPoint: vi.fn(),
      clearFocus: vi.fn(),
    };
    mapSpy.mountImpl = () =>
      new Promise((res) => {
        resolveStale = res;
      });
    const root = document.createElement("div");
    root.id = "app";
    document.body.appendChild(root);
    const app = createApp(root, adapterWithSteps(5), { desktopMinWidth: 10_000 });
    history.replaceState(null, "", "#/map");
    const rMap = app.render();
    await new Promise((r) => setTimeout(r, 15));
    // Navigate away before mountMap resolves.
    history.replaceState(null, "", "#/home");
    await app.render();
    resolveStale(staleHandle);
    await rMap;
    expect(staleHandle.destroy).toHaveBeenCalledTimes(1);
    app.destroy();
  });
});
