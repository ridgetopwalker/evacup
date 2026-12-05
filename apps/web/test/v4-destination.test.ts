import { seedStoredArea } from "./area-setup";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createMockAdapter } from "../src/adapter/mockAdapter";
import { memoryStore } from "../src/adapter/storage";
import { createApp } from "../src/app";
import { tabsCopy } from "../src/tabs/tabsCopy";
import { MOCK_POINTS } from "../src/adapter/mockData";
import {
  choosablePoints,
  chooseDestinationEnabled,
  clearChosen,
  destinationSub,
  getChosenId,
  setChooseDestinationFlag,
  setChosenId,
} from "../src/tabs/destination";
import { chooseWithConfirm, classifyPick, confirmPick, pointTagsHtml } from "../src/tabs/destinationUi";
import type { RouteStep } from "../src/adapter/types";
import { endNavSession, getNavView, setNavView, startNavSession } from "../src/tabs/navSession";
import { pointCardHtml } from "../src/map/pointCard";
import { navPhoneScreen } from "../src/screens/nav";
import { MOCK_ROUTE } from "../src/adapter/mockData";

const tick = () => new Promise((r) => setTimeout(r, 0));
const text = (el: Element | null) => (el?.textContent ?? "").replace(/\s+/g, " ").trim();

async function renderAt(hash: string) {
  const root = document.createElement("div");
  root.id = "app";
  document.body.appendChild(root);
  const app = createApp(root, createMockAdapter(memoryStore()), { desktopMinWidth: 10_000 });
  history.replaceState(null, "", hash);
  await app.render();
  await tick();
  return { root, app };
}

const official = MOCK_POINTS.find((p) => p.kind === "official")!;
const custom = MOCK_POINTS.find((p) => p.id === "custom-wahanna")!;
const hazardCustom = MOCK_POINTS.find((p) => p.id === "custom-avenue-u")!;

beforeEach(async () => {
  await new Promise((r) => setTimeout(r, 15));
  document.body.innerHTML = "";
  localStorage.clear();
  seedStoredArea();
  sessionStorage.clear();
  setChooseDestinationFlag(null);
});
afterEach(() => setChooseDestinationFlag(null));

describe("Lawyer 3:17 and 3:32 PM strings are verbatim", () => {
  it("copy matches the ruling", () => {
    expect(tabsCopy.subNearest).toBe("Nearest assembly area · {distance} {direction}, straight line");
    expect(tabsCopy.subChosenOfficial).toBe("You chose this assembly area · {distance} {direction}, straight line");
    expect(tabsCopy.subChosenCustom).toBe("My point · Not official · {distance} {direction}, straight line");
    expect(tabsCopy.chooserHint).toBe("Nearest first. Distances are straight line, not walking distance.");
    expect([tabsCopy.tagCurrent, tabsCopy.tagHazard, tabsCopy.tagNearest, tabsCopy.tagCustom]).toEqual([
      "Current destination",
      "In the hazard zone",
      "Nearest assembly area",
      "My point · Not official",
    ]);
    expect(tabsCopy.finding).toBe("Finding a way to {point name}…");
    expect(tabsCopy.toastChanged).toBe("Going to {point name}. New route found.");
    expect(tabsCopy.toastHazard).toBe("This point is in the hazard zone. Go higher or farther inland if you can.");
    expect(tabsCopy.toastFailed).toBe("Couldn't find a route to {point name}. Still going to {current point name}.");
    expect(tabsCopy.goHere).toBe("Go here");
    // 3:32 PM: v4.2 alert hazard confirm replaces the 3:17 wording.
    expect(tabsCopy.hazardConfirmTitle).toBe("Go to a point in the hazard zone?");
    expect(tabsCopy.hazardConfirmBody.startsWith("On this app's map, {point} is in the tsunami hazard zone")).toBe(true);
    expect(tabsCopy.hazardChooseAnother).toBe("Pick another");
    expect(tabsCopy.hazardGoAnyway).toBe("Go there anyway");
    expect(tabsCopy.c1CustomBody).toBe(
      "EvacUp didn't make this point and can't tell you if it's a good place to go. The map and data may be outdated. Follow official instructions.",
    );
    expect(tabsCopy.c2Next).toBe("I know the area");
    expect(tabsCopy.c3Check).toContain("EvacUp's map");
    expect(tabsCopy.goThere).toBe("Go there");
    expect(tabsCopy.checkLabel).toBe("Check {n} of {total}");
    expect(tabsCopy.advisoryLine).toBe("Follow official instructions.");
    expect([tabsCopy.viewMap, tabsCopy.viewDirections, tabsCopy.nextSteps, tabsCopy.change, tabsCopy.changeDestination, tabsCopy.goingTo]).toEqual([
      "Map",
      "Directions",
      "Next steps",
      "Change",
      "Change destination",
      "Going to",
    ]);
  });

  it("no new destination string says safe or time to safety", () => {
    const all = Object.values(tabsCopy).join(" | ");
    expect(all).not.toMatch(/\bsafe(ty)?\b/i);
    expect(all).not.toMatch(/time to safety/i);
  });

  it("start-screen sub lines: default, chosen official, chosen custom; no fix drops the distance part", () => {
    expect(destinationSub(official, false, "0.4 mi northeast")).toBe("Nearest assembly area · 0.4 mi northeast, straight line");
    expect(destinationSub(official, true, "0.4 mi northeast")).toBe("You chose this assembly area · 0.4 mi northeast, straight line");
    expect(destinationSub(custom, true, "250 ft west")).toBe("My point · Not official · 250 ft west, straight line");
    expect(destinationSub(official, false, "")).toBe("Nearest assembly area");
    expect(destinationSub(official, true, "")).toBe("You chose this assembly area");
    expect(destinationSub(custom, true, "")).toBe("My point · Not official");
  });
});

describe("condition: default is nearest; a choice lasts for this trip only", () => {
  it("the choice lives in sessionStorage only, never localStorage", () => {
    setChosenId(official.id);
    expect(getChosenId()).toBe(official.id);
    expect(JSON.stringify(Object.entries(localStorage))).not.toContain("dest");
    expect(sessionStorage.length).toBeGreaterThan(0);
  });

  it("the end of a trip (arrived or Stop) clears the choice and the view", () => {
    startNavSession();
    setChosenId(custom.id);
    setNavView("directions");
    endNavSession();
    expect(getChosenId()).toBeNull();
    expect(getNavView()).toBe("map");
  });

  it("every new GO NOW (tab) resets to the nearest point", async () => {
    setChosenId(custom.id);
    const { root, app } = await renderAt("#/home");
    root.querySelector<HTMLElement>(".tab-gonow")!.click();
    expect(getChosenId()).toBeNull();
    app.destroy();
  });

  it("the Warning bar resets the choice too", async () => {
    setChosenId(custom.id);
    const { root, app } = await renderAt("#/map?scenario=go-now");
    root.querySelector<HTMLElement>("[data-gonow-bar]")!.click();
    expect(getChosenId()).toBeNull();
    app.destroy();
  });

  it("a new trip starts in Map view", () => {
    setNavView("directions");
    endNavSession();
    startNavSession();
    expect(getNavView()).toBe("map");
  });
});

describe("condition: choosable points are official assembly areas and own points with a location", () => {
  it("excludes points without a location (and POIs are never in the list)", () => {
    const list = choosablePoints([...MOCK_POINTS, { id: "x", name: "No spot", kind: "custom", inZone: false, detail: "" }]);
    expect(list.map((p) => p.id)).not.toContain("x");
    expect(list.every((p) => p.kind === "official" || p.kind === "custom")).toBe(true);
  });

  it("chooser lists them nearest first with the hint, no tab bar and no map", async () => {
    const { root, app } = await renderAt("#/choose?from=start");
    expect(text(root.querySelector("[data-chooser-hint]"))).toBe(tabsCopy.chooserHint);
    expect(root.querySelectorAll("[data-choose-id]").length).toBe(choosablePoints(MOCK_POINTS).length);
    expect(root.querySelector(".tab-bar")).toBeNull();
    expect(root.querySelector("[data-map],[data-map-screen],.evac-map")).toBeNull();
    app.destroy();
  });
});

describe("condition: custom points carry 'My point · Not official' everywhere", () => {
  it("tag in the chooser, start sub, destination row, Details and the point card", async () => {
    const chooser = await renderAt("#/choose?from=start");
    const customRow = chooser.root.querySelector(`[data-choose-id="${custom.id}"]`)!;
    expect(text(customRow)).toContain(tabsCopy.tagCustom);
    const officialRow = chooser.root.querySelector(`[data-choose-id="${official.id}"]`)!;
    expect(text(officialRow)).not.toContain(tabsCopy.tagCustom);
    chooser.app.destroy();
    document.body.innerHTML = "";

    setChosenId(custom.id);
    const start = await renderAt("#/start");
    expect(text(start.root.querySelector("[data-start-dest-sub]"))).toContain("My point · Not official");
    start.app.destroy();
    document.body.innerHTML = "";

    const details = await renderAt("#/details");
    expect(details.root.querySelector(".details-dest-tag")?.textContent).toBe(tabsCopy.tagCustom);
    details.app.destroy();

    const card = pointCardHtml(custom, "", { canGo: true });
    expect(card).toContain(tabsCopy.tagCustom);
    const row = navPhoneScreen(
      { ...MOCK_ROUTE, destinationCustom: true, steps: [{ instruction: "Turn left", maneuver: "turn-left", distanceM: 50 }, { instruction: "Arrive", maneuver: "arrive" }] },
      { frame: false, mockPill: false },
      { destinationTag: tabsCopy.tagCustom, canChange: true },
    );
    expect(row).toContain(`data-tag-custom>${tabsCopy.tagCustom}<`);
  });

  it("official points never get the custom tag", () => {
    expect(pointTagsHtml(official, { nearest: true })).not.toContain("Not official");
    expect(pointTagsHtml(official, { nearest: true })).toContain("Nearest assembly area");
  });
});

describe("condition: hazard-zone points", () => {
  function setup() {
    const root = document.createElement("div");
    root.innerHTML = '<div class="phone"><button id="row">row</button></div>';
    document.body.appendChild(root);
    root.querySelector<HTMLElement>("#row")!.focus();
    return root;
  }

  it("no alert: a hazard point gets the 3 step checks, not the alert confirm", () => {
    const root = setup();
    let chose = 0;
    confirmPick(root, hazardCustom, { alertActive: false, nearestId: official.id, currentId: official.id }, () => chose++);
    expect(chose).toBe(0);
    expect(root.querySelector("[data-hazard-scrim]")).toBeNull();
    expect(text(root.querySelector("[data-risk-step]"))).toBe("Check 1 of 3");
    root.querySelector<HTMLElement>("[data-risk-next]")!.click();
    expect(text(root.querySelector("[data-risk-step]"))).toBe("Check 2 of 3");
    expect(text(root.querySelector("[data-risk-next]"))).toBe("I know the area");
    root.querySelector<HTMLElement>("[data-risk-next]")!.click();
    expect(text(root.querySelector("[data-risk-step]"))).toBe("Check 3 of 3");
    const next = root.querySelector<HTMLElement>("[data-risk-next]")!;
    expect(next.textContent).toBe("Go there");
    expect(next.getAttribute("aria-disabled")).toBe("true");
    next.click();
    expect(chose).toBe(0);
    const box = root.querySelector<HTMLInputElement>("[data-risk-box]")!;
    box.checked = true;
    box.dispatchEvent(new Event("change"));
    expect(next.getAttribute("aria-disabled")).toBeNull();
    next.click();
    expect(chose).toBe(1);
    expect(root.querySelector("[data-risk-scrim]")).toBeNull();
  });

  it("no alert: custom point = 2 checks with the C1 custom body; official non-nearest = 1; nearest and current = none", () => {
    const root = setup();
    let chose = 0;
    confirmPick(root, custom, { alertActive: false, nearestId: official.id, currentId: official.id }, () => chose++);
    expect(text(root.querySelector("[data-risk-step]"))).toBe("Check 1 of 2");
    expect(text(root.querySelector("#risk-body"))).toContain("EvacUp didn't make this point and can't tell you if it's a good place to go.");
    expect(document.activeElement).toBe(root.querySelector("[data-risk-other]"));
    root.querySelector<HTMLElement>("[data-risk-next]")!.click();
    expect(text(root.querySelector("[data-risk-next]"))).toBe("I know the area");
    root.querySelector<HTMLElement>("[data-risk-next]")!.click();
    expect(chose).toBe(1);
    document.body.innerHTML = "";
    const r2 = setup();
    const far = { ...official, id: "far-official", name: "Far hill" };
    confirmPick(r2, far, { alertActive: false, nearestId: official.id }, () => chose++);
    expect(r2.querySelector("[data-risk-step]")).toBeNull();
    expect(text(r2.querySelector("[data-risk-next]"))).toBe("Go there");
    r2.querySelector<HTMLElement>("[data-risk-next]")!.click();
    expect(chose).toBe(2);
    confirmPick(r2, official, { alertActive: false, nearestId: official.id }, () => chose++);
    expect(chose).toBe(3);
    expect(classifyPick(official, { currentId: official.id })).toBeNull();
  });

  it("Pick another, Esc, scrim and Back end the sequence at every step; a passed point is not asked twice", () => {
    for (const how of ["button", "esc", "scrim", "back"] as const) {
      sessionStorage.clear();
      document.body.innerHTML = "";
      const root = setup();
      let chose = 0;
      confirmPick(root, custom, { alertActive: false, nearestId: official.id }, () => chose++);
      root.querySelector<HTMLElement>("[data-risk-next]")!.click();
      if (how === "button") root.querySelector<HTMLElement>("[data-risk-other]")!.click();
      if (how === "esc") document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      if (how === "scrim") root.querySelector<HTMLElement>("[data-risk-scrim]")!.click();
      if (how === "back") window.dispatchEvent(new PopStateEvent("popstate"));
      expect(chose, how).toBe(0);
      expect(root.querySelector("[data-risk-scrim]"), how).toBeNull();
    }
    sessionStorage.clear();
    document.body.innerHTML = "";
    const root = setup();
    let chose = 0;
    confirmPick(root, custom, { alertActive: false, nearestId: official.id }, () => chose++);
    root.querySelector<HTMLElement>("[data-risk-next]")!.click();
    root.querySelector<HTMLElement>("[data-risk-next]")!.click();
    confirmPick(root, custom, { alertActive: false, nearestId: official.id }, () => chose++);
    expect(chose).toBe(2);
  });

  it("official alert (Warning, Watch, Advisory): only a hazard-zone pick gets ONE confirm; nothing else is asked", () => {
    const root = setup();
    let chose = 0;
    confirmPick(root, custom, { alertActive: true, nearestId: official.id }, () => chose++);
    expect(chose).toBe(1);
    confirmPick(root, { ...official, id: "far-official" }, { alertActive: true, nearestId: official.id }, () => chose++);
    expect(chose).toBe(2);
    expect(root.querySelector("[data-risk-scrim]")).toBeNull();
    confirmPick(root, hazardCustom, { alertActive: true, nearestId: official.id }, () => chose++);
    expect(chose).toBe(2);
    expect(root.querySelector("[data-risk-scrim]")).toBeNull();
    expect(root.querySelector("[data-hazard-scrim]")).toBeTruthy();
  });

  it("an alert starting mid-check collapses: non-zone proceeds, zone becomes the one alert confirm", async () => {
    const { ALERT_START_EVENT } = await import("../src/tabs/destinationUi");
    const root = setup();
    let chose = 0;
    confirmPick(root, custom, { alertActive: false, nearestId: official.id }, () => chose++);
    document.dispatchEvent(new Event(ALERT_START_EVENT));
    expect(chose).toBe(1);
    expect(root.querySelector("[data-risk-scrim]")).toBeNull();
    document.body.innerHTML = "";
    const r2 = setup();
    confirmPick(r2, hazardCustom, { alertActive: false, nearestId: official.id }, () => chose++);
    document.dispatchEvent(new Event(ALERT_START_EVENT));
    expect(chose).toBe(1);
    expect(r2.querySelector("[data-risk-scrim]")).toBeNull();
    expect(r2.querySelector("[data-hazard-scrim]")).toBeTruthy();
  });

  it("Warning + inZone true: confirm with the v4.2 text; 'Pick another' is primary and focused", () => {
    const root = setup();
    let chose = 0;
    chooseWithConfirm(root, hazardCustom, true, () => chose++);
    expect(chose).toBe(0);
    expect(text(root.querySelector("#hz-title"))).toBe("Go to a point in the hazard zone?");
    expect(text(root.querySelector("#hz-body"))).toContain(`On this app's map, ${hazardCustom.name} is in the tsunami hazard zone`);
    const other = root.querySelector<HTMLElement>("[data-hazard-other]")!;
    const anyway = root.querySelector<HTMLElement>("[data-hazard-anyway]")!;
    expect(other.textContent).toBe("Pick another");
    expect(anyway.textContent).toBe("Go there anyway");
    expect(other.className).toContain("stop-keep");
    expect(anyway.className).toContain("stop-stop");
    expect(document.activeElement).toBe(other);
  });

  it("Esc, outside tap and 'Choose another point' all pick 'Pick another'", () => {
    for (const how of ["esc", "scrim", "button"] as const) {
      document.body.innerHTML = "";
      const root = setup();
      let chose = 0;
      chooseWithConfirm(root, hazardCustom, true, () => chose++);
      if (how === "esc") document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      if (how === "scrim") root.querySelector<HTMLElement>("[data-hazard-scrim]")!.click();
      if (how === "button") root.querySelector<HTMLElement>("[data-hazard-other]")!.click();
      expect(chose, how).toBe(0);
      expect(root.querySelector("[data-hazard-scrim]"), how).toBeNull();
    }
  });

  it("system Back (popstate) also picks 'Pick another'", () => {
    const root = setup();
    let chose = 0;
    chooseWithConfirm(root, hazardCustom, true, () => chose++);
    window.dispatchEvent(new PopStateEvent("popstate"));
    expect(chose).toBe(0);
    expect(root.querySelector("[data-hazard-scrim]")).toBeNull();
  });

  it("'Go there anyway' commits", () => {
    const root = setup();
    let chose = 0;
    chooseWithConfirm(root, hazardCustom, true, () => chose++);
    root.querySelector<HTMLElement>("[data-hazard-anyway]")!.click();
    expect(chose).toBe(1);
    expect(root.querySelector("[data-hazard-scrim]")).toBeNull();
  });

  it("Warning + inZone false or unknown: no confirm, and no hazard tag", () => {
    const root = setup();
    let chose = 0;
    chooseWithConfirm(root, custom, true, () => chose++);
    expect(chose).toBe(1);
    expect(pointTagsHtml(custom, {})).not.toContain("hazard zone");
    expect(pointTagsHtml({ ...custom, inZone: undefined as unknown as boolean }, {})).not.toContain("hazard zone");
  });

  it("tag and point-card line appear only when the data says inZone true", () => {
    expect(pointTagsHtml(hazardCustom, {})).toContain("In the hazard zone");
    expect(pointCardHtml(hazardCustom, "").includes("data-point-hazard")).toBe(true);
    expect(pointCardHtml(custom, "").includes("data-point-hazard")).toBe(false);
  });

  it("the hazard line stays in Details for the whole trip once chosen", async () => {
    setChosenId(hazardCustom.id);
    startNavSession();
    const details = await renderAt("#/details");
    expect(text(details.root.querySelector("[data-dest-hazard]"))).toBe(tabsCopy.toastHazard);
    details.app.destroy();
  });

  it("not chosen: no hazard line (nearest default)", async () => {
    const details = await renderAt("#/details");
    expect(details.root.querySelector("[data-dest-hazard]")).toBeNull();
    details.app.destroy();
  });
});

describe("small phone + Warning point card (Lawyer 3:32 PM)", () => {
  it("assembly and custom cards flag the Warning, keep the detail in the accessible name; hazard line stays", () => {
    const el = document.createElement("div");
    el.innerHTML = pointCardHtml({ ...custom, detail: "Corner lot" }, "", { warning: true });
    const card = el.querySelector("[data-map-point-card]")!;
    expect(card.getAttribute("data-warning")).toBe("1");
    expect(card.getAttribute("aria-label")).toBe(`${custom.name}. Corner lot`);
    expect(card.querySelector("[data-point-detail]")).toBeTruthy(); // hidden by CSS only on small phones
    el.innerHTML = pointCardHtml({ ...hazardCustom, detail: "x" }, "", { warning: true });
    expect(el.querySelector("[data-point-hazard]")).toBeTruthy();
  });

  it("CSS hides only the assembly/custom detail line; the POI disclaimer is shrunk, never hidden", async () => {
    const fs = await import("node:fs");
    const css = fs.readFileSync("src/app.css", "utf8");
    expect(css).toMatch(/\.map-point-card\[data-warning="1"\] \.point-card-detail \{ display: none; \}/);
    expect(css).not.toMatch(/\.poi-card-source[^{]*\{[^}]*display: none/);
    expect(css).toMatch(/\.poi-card:not\(\.map-point-card\) \.poi-card-source \{ font-size: 14px/);
  });
});

describe("Go here, Change and the start screen", () => {
  it("point card has a Go here button for located points; none without a location", () => {
    expect(pointCardHtml(official, "", { canGo: true })).toContain("Go here");
    expect(pointCardHtml(official, "")).not.toContain("data-point-go");
    expect(pointCardHtml({ ...official, location: undefined }, "", { canGo: true })).not.toContain("data-point-go");
  });

  it("Go here with no Warning goes to the start screen with that destination (never one-tap nav)", async () => {
    const { root, app } = await renderAt(`#/map?focus=${official.id}&from=points`);
    root.querySelector<HTMLElement>("[data-point-go]")!.click();
    expect(location.hash).toContain("#/start");
    expect(location.hash).not.toContain("nav");
    expect(getChosenId()).toBe(official.id);
    app.destroy();
  });

  it("Go here during a Warning goes straight to the nav start card with that destination", async () => {
    const { root, app } = await renderAt(`#/map?scenario=go-now&focus=${official.id}&from=points`);
    root.querySelector<HTMLElement>("[data-point-go]")!.click();
    expect(location.hash).toContain("#/nav");
    expect(location.hash).toContain("start=1");
    expect(getChosenId()).toBe(official.id);
    app.destroy();
  });

  it("Go here on a hazard point during a Warning asks first and does not navigate", async () => {
    const { root, app } = await renderAt(`#/map?scenario=go-now&focus=${hazardCustom.id}&from=points`);
    const before = location.hash;
    root.querySelector<HTMLElement>("[data-point-go]")!.click();
    expect(root.querySelector("[data-hazard-scrim]")).toBeTruthy();
    expect(location.hash).toBe(before);
    expect(getChosenId()).toBeNull();
    app.destroy();
  });

  it("start screen shows 'Going to', the name, the sub and Change", async () => {
    const { root, app } = await renderAt("#/start");
    expect(text(root.querySelector(".start-dest-kicker"))).toBe("Going to");
    expect(root.querySelector("[data-start-dest-name]")?.textContent).toBe(official.name);
    expect(text(root.querySelector("[data-start-dest-sub]"))).toBe("Nearest assembly area");
    expect(root.querySelector<HTMLAnchorElement>("[data-dest-change]")!.getAttribute("href")).toContain("#/choose");
    app.destroy();
  });

  it("choosing at the start screen shows 'You chose this assembly area' and starts nothing", async () => {
    setChosenId(official.id);
    const { root, app } = await renderAt("#/start");
    expect(text(root.querySelector("[data-start-dest-sub]"))).toBe("You chose this assembly area");
    expect(sessionStorage.getItem("evacup.nav.active.v1")).toBeNull();
    app.destroy();
  });

  it("choosing from the chooser at the start screen returns to it; from nav it requests a reroute", async () => {
    const a = await renderAt("#/choose?from=start");
    a.root.querySelector<HTMLElement>(`[data-choose-id="${custom.id}"]`)!.click();
    for (let i = 0; i < 2; i++) a.root.querySelector<HTMLElement>("[data-risk-next]")!.click();
    expect(getChosenId()).toBe(custom.id);
    expect(location.hash).toContain("#/start");
    a.app.destroy();
    document.body.innerHTML = "";
    clearChosen();
    startNavSession();
    const b = await renderAt("#/choose?from=nav");
    b.root.querySelector<HTMLElement>(`[data-choose-id="${custom.id}"]`)!.click();
    for (let i = 0; i < 2; i++) b.root.querySelector<HTMLElement>("[data-risk-next]")!.click();
    expect(location.hash).toContain("#/nav");
    expect(sessionStorage.getItem("evacup.dest.pending.v1")).toBe(custom.id);
    expect(sessionStorage.getItem("evacup.nav.active.v1")).toBe("1");
    b.app.destroy();
  });

  it("during a Warning, picking a hazard point in the chooser asks first", async () => {
    startNavSession();
    const { root, app } = await renderAt("#/choose?from=nav&scenario=go-now");
    const before = location.hash;
    root.querySelector<HTMLElement>(`[data-choose-id="${hazardCustom.id}"]`)!.click();
    expect(root.querySelector("[data-hazard-scrim]")).toBeTruthy();
    expect(sessionStorage.getItem("evacup.dest.pending.v1")).toBeNull();
    expect(location.hash).toBe(before);
    app.destroy();
  });

});

describe("flag off: nearest-only", () => {
  it("no Change, no Go here, no chooser", async () => {
    setChooseDestinationFlag(false);
    expect(chooseDestinationEnabled()).toBe(false);
    setChosenId(custom.id);
    expect(getChosenId()).toBeNull();
    expect(pointCardHtml(official, "")).not.toContain("Go here");
    const start = await renderAt("#/start");
    expect(start.root.querySelector("[data-dest-change]")).toBeNull();
    start.app.destroy();
    document.body.innerHTML = "";
    const details = await renderAt("#/details");
    expect(details.root.querySelector("[data-dest-change]")).toBeNull();
    details.app.destroy();
    document.body.innerHTML = "";
    await renderAt("#/choose?from=start");
    expect(location.hash).toContain("#/home");
  });

  it("is ON by default", () => {
    expect(chooseDestinationEnabled()).toBe(true);
  });
});

describe("Map | Directions (Sean 3:09 c)", () => {
  const steps: RouteStep[] = [
    { instruction: "Head north", maneuver: "start", distanceM: 10 },
    { instruction: "Turn left onto Main St", maneuver: "turn-left", distanceM: 120, edgeName: "Main St" },
    { instruction: "Turn right onto Oak Ave", maneuver: "turn-right", distanceM: 300, edgeName: "Oak Ave" },
    { instruction: "Arrive", maneuver: "arrive", distanceM: 0 },
  ];
  const opts = { frame: false, mockPill: false };

  it("control: tablist labelled View, two tabs with aria-selected, hidden without steps", () => {
    const html = navPhoneScreen({ ...MOCK_ROUTE, steps }, opts, { canChange: true });
    const el = document.createElement("div");
    el.innerHTML = html;
    const sw = el.querySelector("[data-view-switch]")!;
    expect(sw.getAttribute("role")).toBe("tablist");
    expect(sw.getAttribute("aria-label")).toBe("View");
    const tabs = [...sw.querySelectorAll("[role=tab]")];
    expect(tabs.map((t) => text(t))).toEqual(["Map", "Directions"]);
    expect(tabs.map((t) => t.getAttribute("aria-selected"))).toEqual(["true", "false"]);
    const none = document.createElement("div");
    none.innerHTML = navPhoneScreen({ ...MOCK_ROUTE, steps: [], noRoute: true }, opts, { view: "directions" });
    expect(none.querySelector("[data-view-switch]")).toBeNull();
    expect(none.querySelector(".route-view")!.getAttribute("data-nav-view")).toBe("map");
  });

  it("Directions view: pinned card, destination row with Change, Next steps, remaining step rows; no extra map", () => {
    const el = document.createElement("div");
    el.innerHTML = navPhoneScreen({ ...MOCK_ROUTE, steps, destinationName: "Hill" }, opts, { view: "directions", canChange: true });
    expect(el.querySelector(".route-view")!.getAttribute("data-nav-view")).toBe("directions");
    expect(el.querySelector("[data-instr-card]")).toBeTruthy();
    expect(text(el.querySelector("[data-dir-dest-name]"))).toBe("To Hill");
    expect(text(el.querySelector(".dir-change"))).toBe("Change");
    expect(text(el.querySelector(".dir-next"))).toBe("Next steps");
    const rows = [...el.querySelectorAll(".dir-step")];
    expect(rows.length).toBe(2);
    expect(rows[1]!.className).toContain("is-arrive");
    expect(el.querySelectorAll("[data-map]").length).toBe(1);
  });

  it("without the flag the destination row has no Change button", () => {
    const el = document.createElement("div");
    el.innerHTML = navPhoneScreen({ ...MOCK_ROUTE, steps }, opts, { view: "directions", canChange: false });
    expect(el.querySelector(".dir-change")).toBeNull();
  });

  it("the choice is remembered for the trip", () => {
    startNavSession();
    setNavView("directions");
    expect(getNavView()).toBe("directions");
    endNavSession();
    expect(getNavView()).toBe("map");
  });

  it("Details has no 'All steps' and starts with Change destination", async () => {
    const { root, app } = await renderAt("#/details");
    expect(root.textContent).not.toContain("All steps");
    const first = root.querySelector(".details-body .sec.first")!;
    expect(text(first.querySelector(".details-change"))).toBe("Change destination");
    app.destroy();
  });
});
