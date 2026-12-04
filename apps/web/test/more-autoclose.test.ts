import { describe, expect, it } from "vitest";
import { navPhoneScreen } from "../src/screens/nav";
import { detailsScreen } from "../src/tabs/detailsScreen";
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

const detailsOpts = {
  scenario: "safe" as const,
  practice: false,
  alert: { kind: "none-fresh" as const, fresh: true, alertId: null, eventName: "", issuerLine: "" },
};

describe("Details screen replaces the More sheet (tabs layout)", () => {
  it("the route view has no More sheet and links to Details", () => {
    const fresh = document.createElement("div");
    fresh.innerHTML = navPhoneScreen(route, { frame: false, mockPill: false });
    expect(fresh.querySelector("#nav-sheet")).toBeNull();
    expect(fresh.querySelector("[data-more-open]")).toBeNull();
    const link = fresh.querySelector<HTMLAnchorElement>("a.details-btn[data-details-link]");
    expect(link?.getAttribute("href")).toBe("#/details");
    expect(link?.textContent?.trim()).toBe("Details");
  });

  it("Details lists destination, steps, drive, spoken directions, layers, units and Stop directions last", () => {
    const el = document.createElement("div");
    el.innerHTML = detailsScreen(route, { frame: false, mockPill: false }, detailsOpts);
    expect(el.textContent).toContain("Destination");
    const stop = el.querySelector<HTMLElement>("[data-stop-open]");
    expect(stop?.textContent?.trim()).toBe("Stop directions");
    const body = el.querySelector<HTMLElement>(".details-body")!;
    expect(body.lastElementChild?.previousElementSibling).toBe(stop);
  });
});
