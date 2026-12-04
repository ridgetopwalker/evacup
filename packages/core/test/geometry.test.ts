import { describe, expect, it } from "vitest";
import { classifyTsunamiZoneLocation } from "../src/index.js";
import type { Zone } from "../src/index.js";

const evacuation: Zone = {
  id: "local", sourceId: "synthetic", hazard: "tsunami", tsunamiSource: "local",
  geometry: { type: "Polygon", coordinates: [[[0, 0], [0.01, 0], [0.01, 0.01], [0, 0.01], [0, 0]]] },
};
const outside: Zone = { ...evacuation, id: "optional", outsideHazard: true };

describe("tsunami zone classification", () => {
  it("honors the outside-hazard flag on the same feature even when tagged local", () => {
    expect(classifyTsunamiZoneLocation([0.005, 0.005], { zones: [outside] })).toBe("outside");
  });

  it("prioritizes a separate evacuation polygon in either order", () => {
    for (const zones of [[outside, evacuation], [evacuation, outside]]) {
      expect(classifyTsunamiZoneLocation([0.005, 0.005], { zones })).toBe("inside");
    }
  });

  it("reports near a usable evacuation polygon and outside beyond its buffer", () => {
    expect(classifyTsunamiZoneLocation([-0.0001, 0.005], { zones: [outside, evacuation] }, 20)).toBe("near");
    expect(classifyTsunamiZoneLocation([-0.001, 0.005], { zones: [evacuation] }, 20)).toBe("outside");
  });

  it("limits outside-only coverage to the polygon", () => {
    expect(classifyTsunamiZoneLocation([0.005, 0.005], { zones: [{ ...outside, tsunamiSource: undefined }] })).toBe("outside");
    expect(classifyTsunamiZoneLocation([-0.001, 0.005], { zones: [outside] })).toBe("unknown");
  });

  it("reports unknown with null, empty or unusable zone data", () => {
    const empty: Zone = { ...evacuation, geometry: { type: "Polygon", coordinates: [] } };
    for (const zoneSet of [null, { zones: [] }, { zones: [empty] }]) {
      expect(classifyTsunamiZoneLocation([0, 0], zoneSet, 20)).toBe("unknown");
    }
  });
});
