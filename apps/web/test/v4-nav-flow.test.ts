import { beforeEach, describe, expect, it, vi } from "vitest";

// jsdom has no canvas: stand in for the one map so the nav screen (and its flows) can render.
vi.mock("../src/ui/map", () => {
  const handle = {
    destroy() {},
    setVisibility() {},
    resize() {},
    setBearing() {},
    setPitch() {},
    easeToCenter() {},
    setRouteGeometry() {},
    setDangerZoneShown() {},
    focusPoint() {},
    clearFocus() {},
  };
  return { mountMap: async () => handle };
});

import { createMockAdapter } from "../src/adapter/mockAdapter";
import { memoryStore } from "../src/adapter/storage";
import { createApp } from "../src/app";
import { MOCK_POINTS } from "../src/adapter/mockData";
import { tabsCopy } from "../src/tabs/tabsCopy";
import { getChosenId, setChooseDestinationFlag, setChosenId } from "../src/tabs/destination";
import { getNavView, startNavSession } from "../src/tabs/navSession";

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
  sessionStorage.clear();
  setChooseDestinationFlag(null);
});

describe("nav flows (map stubbed)", () => {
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
});
