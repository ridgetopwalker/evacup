import { describe, expect, it } from "vitest";
import { navPhoneScreen, navDesktopScreen } from "../src/screens/nav";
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
  nextStep: { instruction: "Continue" },
};

describe("no collapsible route chrome", () => {
  it("phone and desktop route views have no Map only or collapse toggles", () => {
    const phone = navPhoneScreen(route, { frame: false, mockPill: false });
    const desk = navDesktopScreen(route, { frame: false, mockPill: false });
    for (const html of [phone, desk]) {
      expect(html).not.toContain("data-map-only");
      expect(html).not.toContain("data-collapse-turn");
      expect(html).not.toContain("data-collapse-weather");
    }
    expect(phone).toContain("data-instr-card");
    expect(phone).toContain("data-details-link");
  });
});
