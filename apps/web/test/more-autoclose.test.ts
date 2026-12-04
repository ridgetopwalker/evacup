import { describe, expect, it } from "vitest";
import { bindMoreSheet } from "../src/nav/moreSheet";
import { navPhoneScreen } from "../src/screens/nav";
import type { RouteView } from "../src/adapter/types";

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
  nextStep: { instruction: "Continue", maneuver: "continue" },
};

function setup() {
  document.body.innerHTML = navPhoneScreen(route, { frame: false, mockPill: false });
  bindMoreSheet(document.body);
  const sheet = document.querySelector<HTMLElement>("#nav-sheet")!;
  (document.querySelector("[data-more-open]") as HTMLButtonElement).click();
  return sheet;
}

describe("More sheet auto-close", () => {
  it("starts closed and closes on map pan, zoom, layer pick, reroute and arrival", () => {
    const fresh = document.createElement("div");
    fresh.innerHTML = navPhoneScreen(route, { frame: false, mockPill: false });
    expect(fresh.querySelector<HTMLElement>("#nav-sheet")!.hidden).toBe(true);

    let sheet = setup();
    expect(sheet.hidden).toBe(false);
    const map = document.querySelector<HTMLElement>("[data-map]")!;
    map.dispatchEvent(new PointerEvent("pointerdown", { clientX: 0, clientY: 0 }));
    map.dispatchEvent(new PointerEvent("pointermove", { clientX: 30, clientY: 0 }));
    expect(sheet.hidden).toBe(true);

    sheet = setup();
    document.querySelector<HTMLElement>("[data-map]")!.dispatchEvent(new WheelEvent("wheel"));
    expect(document.querySelector<HTMLElement>("#nav-sheet")!.hidden).toBe(true);

    sheet = setup();
    const layer = sheet.querySelector<HTMLElement>("[data-layer-toggle]");
    layer?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(sheet.hidden).toBe(true);

    sheet = setup();
    document.querySelector(".route-view")!.dispatchEvent(new Event("evacup:more-close"));
    expect(sheet.hidden).toBe(true);
  });
});
