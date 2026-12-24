import { describe, expect, it } from "vitest";
import { navCopy } from "../src/nav/navCopy";
import { maneuverBannerText } from "../src/nav/navProgress";
import { localVoices } from "../src/nav/liveNav";
import { navPhoneScreen } from "../src/screens/nav";
import type { RouteView } from "../src/adapter/types";

const route: RouteView = {
  destinationName: "Assembly Area",
  placeName: "Test",
  walkMinutes: 12,
  walkMiles: 0.6,
  driveMinutes: 3,
  driveMiles: 0.8,
  usesTrail: false,
  notes: ["", ""],
  start: [-123.9, 46.0],
  end: [-123.91, 46.01],
  geometry: [
    [-123.9, 46.0],
    [-123.91, 46.01],
  ],
  nextStep: { instruction: "Turn left onto Broadway", maneuver: "turn-left", distanceM: 80, edgeName: "Broadway" },
  steps: [
    { instruction: "Start", maneuver: "start", distanceM: 0 },
    { instruction: "Turn left onto Broadway", maneuver: "turn-left", distanceM: 80, edgeName: "Broadway" },
    { instruction: "Arrive", maneuver: "arrive", distanceM: 10 },
  ],
};

describe("lawyer navigation copy", () => {
  it("keeps Lawyer-cleared copy and puts it in the Designer More sheet", () => {
    expect(navCopy.directionsDisclaimer).toBe(
      "Directions are a guide only. Roads, bridges and paths may be blocked or damaged. Watch where you go, and follow official instructions and road closures.",
    );
    expect(navCopy.drivingAddon).toBe("If you're driving, mount your phone or have a passenger use it.");
    const html = navPhoneScreen(route, { frame: false, mockPill: false });
    expect(html).toContain("data-compass-toggle");
    expect(html).toContain('aria-label="Heading up"');
    // Tabs layout: the step list moved to the Details screen; the start card shows the full disclaimer.
    expect(html).toContain("data-details-link");
    const start = navPhoneScreen(route, { frame: false, mockPill: false }, { startCard: true });
    expect(start).toContain(navCopy.directionsDisclaimer);
    expect(html).not.toContain("data-map-only");
  });

  it("does not call a route, ETA, or destination safe in nav copy", () => {
    const blob = Object.values(navCopy).join("\n").toLowerCase();
    expect(blob).not.toMatch(/\bsafe\b/);
    expect(blob).not.toContain("time to safety");
    const html = navPhoneScreen(route, { frame: false, mockPill: false }).toLowerCase();
    // Existing I'm safe control is pre-existing product copy, reported separately.
    const withoutExisting = html.replace(/class="[^"]*"/g, "").replace(/i(?:'|&#39;)m safe/g, "");
    expect(withoutExisting).not.toMatch(/reached safety|time to safety|safe route/);
  });

  it("formats the next-turn banner with distance and street", () => {
    expect(maneuverBannerText(route.nextStep, 80)).toBe("In 260 ft, turn left onto Broadway");
    expect(maneuverBannerText(route.nextStep, 80, {})).toContain("ft");
  });
});

describe("spoken directions voice filter", () => {
  it("keeps only on-device voices", () => {
    const voices = [
      { localService: true, name: "local" },
      { localService: false, name: "network" },
    ] as SpeechSynthesisVoice[];
    const synth = { getVoices: () => voices };
    Object.defineProperty(globalThis, "speechSynthesis", { value: synth, configurable: true });
    expect(localVoices().map((v) => v.name)).toEqual(["local"]);
  });
});
