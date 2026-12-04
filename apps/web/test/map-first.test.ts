import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { bindMoreSheet } from "../src/nav/moreSheet";
import { navPhoneScreen, instructionCardFor } from "../src/screens/nav";
import type { RouteView } from "../src/adapter/types";

const here = path.dirname(fileURLToPath(import.meta.url));
const css = readFileSync(path.join(here, "../src/app.css"), "utf8");

const route: RouteView = {
  destinationName: "Assembly Area",
  placeName: "Test",
  walkMinutes: 12,
  walkMiles: 0.6,
  driveMinutes: 3,
  driveMiles: 1,
  usesTrail: false,
  notes: ["", ""],
  start: [-123.9, 46.0],
  end: [-123.91, 46.01],
  geometry: [[-123.9, 46.0]],
  nextStep: {
    instruction: "Turn left onto Northwest Broadway Street",
    maneuver: "turn-left",
    name: "Northwest Broadway Street",
    distanceM: 120,
  },
  steps: [
    {
      instruction: "Turn left onto Northwest Broadway Street",
      maneuver: "turn-left",
      distanceM: 120,
      name: "Northwest Broadway Street",
    },
  ],
};

describe("map-first route view", () => {
  it("reserves at least 60% of the screen height for the map", () => {
    expect(css).toMatch(/\.route-map\s*\{[^}]*min-height:\s*60dvh/s);
  });

  it("has no Map only control and does not persist collapse chrome", () => {
    const html = navPhoneScreen(route, { frame: false, mockPill: false });
    expect(html).not.toContain("data-map-only");
    expect(html).not.toContain("Map only");
    const app = readFileSync(path.join(here, "../src/app.ts"), "utf8");
    expect(app).not.toContain("function bindNavChrome");
    expect(app).toContain("removeItem(LEGACY_NAV_CHROME_KEY)");
  });

  it("keeps the instruction arrow and distance outside the street truncation", () => {
    const html = navPhoneScreen(route, { frame: false, mockPill: false });
    const card = instructionCardFor(route);
    expect(card.street).toContain("Northwest Broadway Street");
    expect(card.lead).toBe("Turn left");
    expect(html).toContain("instr-arrow");
    expect(html).toContain('data-instr-distance');
    expect(html).toContain('data-instr-street');
    const streetRule = css.slice(css.indexOf(".instr-lead,"), css.indexOf(".instr-lead,") + 220);
    expect(streetRule).toContain("text-overflow: ellipsis");
    expect(streetRule).toContain("white-space: nowrap");
  });
});

describe("More sheet opens only on demand", () => {
  function open() {
    document.body.innerHTML = navPhoneScreen(route, { frame: false, mockPill: false });
    bindMoreSheet(document.body);
    const sheet = document.querySelector<HTMLElement>("#nav-sheet")!;
    expect(sheet.hidden).toBe(true);
    (document.querySelector("[data-more-open]") as HTMLButtonElement).click();
    expect(sheet.hidden).toBe(false);
    return sheet;
  }

  it("does not open from a swipe up on the bottom bar", () => {
    document.body.innerHTML = navPhoneScreen(route, { frame: false, mockPill: false });
    bindMoreSheet(document.body);
    const bar = document.querySelector<HTMLElement>("#nav-bar")!;
    bar.dispatchEvent(new PointerEvent("pointerdown", { clientY: 200 }));
    bar.dispatchEvent(new PointerEvent("pointerup", { clientY: 80 }));
    expect(document.querySelector<HTMLElement>("#nav-sheet")!.hidden).toBe(true);
  });

  it("closes on map pan, map zoom gesture, layer pick, reroute and arrival", () => {
    let sheet = open();
    const map = document.querySelector<HTMLElement>("[data-map]")!;
    map.dispatchEvent(new PointerEvent("pointerdown", { clientX: 0, clientY: 0 }));
    map.dispatchEvent(new PointerEvent("pointermove", { clientX: 40, clientY: 0 }));
    expect(sheet.hidden).toBe(true);

    sheet = open();
    document.querySelector<HTMLElement>("[data-map]")!.dispatchEvent(new Event("evacup:map-user-gesture"));
    expect(document.querySelector<HTMLElement>("#nav-sheet")!.hidden).toBe(true);

    sheet = open();
    sheet.querySelector<HTMLElement>("[data-layer-toggle]")?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(sheet.hidden).toBe(true);

    sheet = open();
    document.querySelector(".route-view")!.dispatchEvent(new Event("evacup:reroute"));
    expect(sheet.hidden).toBe(true);

    sheet = open();
    document.querySelector(".route-view")!.dispatchEvent(new Event("evacup:arrived"));
    expect(sheet.hidden).toBe(true);
  });
});
