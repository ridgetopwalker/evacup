import { describe, expect, it } from "vitest";
import { navPhoneScreen } from "../src/screens/nav";
import { formatDistance } from "../src/nav/navProgress";
import { navCopy, SHOW_DEFAULT_VIEW_GUIDE_LINE } from "../src/nav/navCopy";
import type { RouteView } from "../src/adapter/types";

const route: RouteView = {
  destinationName: "Broadway St/Hilltop Dr",
  placeName: "Seaside, Oregon",
  walkMinutes: 25,
  walkMiles: 0.9,
  driveMinutes: 3,
  driveMiles: 1,
  usesTrail: false,
  notes: ["", "Synthetic sample pack, not an official map."],
  start: [-123.9, 46.0],
  end: [-123.91, 46.01],
  geometry: [[-123.9, 46.0], [-123.91, 46.01]],
  nextStep: { instruction: "Turn left onto Broadway Street", maneuver: "turn-left", distanceM: 122, edgeName: "Broadway Street" },
  steps: [
    { instruction: "Start", maneuver: "start", distanceM: 0 },
    { instruction: "Turn left onto Broadway Street", maneuver: "turn-left", distanceM: 122, edgeName: "Broadway Street" },
  ],
};

describe("distance units", () => {
  it("defaults to imperial feet and miles", () => {
    expect(formatDistance(122)).toBe("400 ft");
    expect(formatDistance(483)).toBe("0.3 mi");
  });
  it("can format metric", () => {
    expect(formatDistance(80, "metric")).toBe("80 m");
    expect(formatDistance(1500, "metric")).toBe("1.5 km");
  });
});

describe("designer route view", () => {
  it("orientation button defaults to Heading up with accessible label", () => {
    const html = navPhoneScreen(route, { frame: false, mockPill: false });
    expect(html).toMatch(/data-compass-toggle[^>]*aria-label="Heading up"/);
    expect(html).toContain(">Heading up<");
  });

  it("drops the short guide line: the start card shows the full disclaimer at every navigation start", () => {
    expect(SHOW_DEFAULT_VIEW_GUIDE_LINE).toBe(false);
    const steady = navPhoneScreen(route, { frame: false, mockPill: false });
    expect(steady).not.toContain("data-default-guide-line");
    const start = navPhoneScreen(route, { frame: false, mockPill: false }, { startCard: true });
    expect(start).toContain("data-start-card");
    expect(start).toContain(navCopy.directionsDisclaimer);
    const el = document.createElement("div");
    el.innerHTML = start;
    expect(el.querySelector("[data-start-card]")?.textContent).toContain(navCopy.drivingAddon);
  });

  it("drops Map only, header, layers panel and weather strip from the default map", () => {
    const html = navPhoneScreen(route, { frame: false, mockPill: false }, );
    expect(html).not.toContain("data-map-only");
    expect(html).not.toContain("header-nav");
    expect(html).not.toContain("data-layer-panel");
    expect(html).not.toContain("data-weather");
    expect(html).toContain("© OpenStreetMap contributors");
    expect(html).not.toMatch(/synthetic sample pack/i);
  });
});
