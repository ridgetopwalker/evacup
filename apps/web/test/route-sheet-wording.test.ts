import { describe, expect, it } from "vitest";
import { navPhoneScreen } from "../src/screens/nav";
import type { RouteView } from "../src/adapter/types";
import { detailsScreen, type DetailsOpts } from "../src/tabs/detailsScreen";

const detailsOpts: DetailsOpts = {
  scenario: "safe",
  practice: false,
  alert: { kind: "none-fresh", fresh: true, alertId: null, eventName: "", issuerLine: "" },
};

function route(partial: Partial<RouteView>): RouteView {
  return {
    destinationName: "Assembly Area",
    placeName: "Test",
    walkMinutes: 12,
    walkMiles: 1,
    driveMinutes: 3,
    driveMiles: 1,
    usesTrail: false,
    notes: ["", ""],
    start: [-123.9, 46.0],
    end: [-123.91, 46.01],
    geometry: [
      [-123.9, 46.0],
      [-123.91, 46.01],
    ],
    nextStep: { instruction: "Continue" },
    ...partial,
  };
}

describe("route sheet wording", () => {
  it("uses mile for exactly 1 and miles otherwise", () => {
    const one = detailsScreen(route({ walkMiles: 1, driveMiles: 1 }), { frame: false, mockPill: false }, detailsOpts);
    expect(one).toContain("1 mi");
    expect(one).toContain("for 1 mi.");
    expect(one).not.toContain("1 miles");

    const many = detailsScreen(route({ walkMiles: 0.6, driveMiles: 1.1 }), { frame: false, mockPill: false }, detailsOpts);
    expect(many).toContain("0.6 mi");
    expect(many).toContain("for 1.1 mi.");
  });

  it("does not show the synthetic sample note when the loaded pack has none", () => {
    const html = navPhoneScreen(route({ notes: ["1 mile.", ""] }), { frame: false, mockPill: false });
    expect(html).not.toMatch(/synthetic sample pack/i);
  });

  it("never shows the synthetic sample note on the route view, even if the pack has one", () => {
    const html = navPhoneScreen(
      route({ notes: ["1 mile.", "Synthetic sample pack, not an official map."] }),
      { frame: false, mockPill: false },
    );
    expect(html).not.toContain("Synthetic sample pack, not an official map.");
  });
});
