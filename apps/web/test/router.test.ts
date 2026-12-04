import { describe, expect, it } from "vitest";
import { creditsBackHref, creditsHref, parseRoute } from "../src/router";

describe("parseRoute", () => {
  it("defaults to home", () => {
    expect(parseRoute("").name).toBe("home");
    expect(parseRoute("#/").name).toBe("home");
  });
  it("parses each screen", () => {
    for (const n of ["home", "go", "go-now", "nav", "stay", "alert", "practice", "points", "maps", "no-data"] as const) {
      expect(parseRoute(`#/${n}`).name).toBe(n);
    }
  });
  it("unknown routes are not-found", () => {
    expect(parseRoute("#/nope").name).toBe("not-found");
  });
  it("reads practice, frame and scenario flags", () => {
    const r = parseRoute("#/go-now?practice=1", "?frame=1");
    expect(r.practice).toBe(true);
    expect(r.frame).toBe(true);
    expect(parseRoute("#/nav?scenario=go").scenario).toBe("go");
    expect(parseRoute("#/nav").scenario).toBe("go-now");
    expect(parseRoute("#/nav?practice=1").practice).toBe(true);
  });
  it("exposes no-data from the hash router", () => {
    const r = parseRoute("#/no-data");
    expect(r.name).toBe("no-data");
    expect(r.scenario).toBe("no-data");
  });
  it("credits Back returns to the caller, or maps when from is missing or unknown", () => {
    expect(creditsHref("nav")).toBe("#/credits?from=nav");
    expect(creditsBackHref(parseRoute("#/credits?from=nav"))).toBe("#/nav?scenario=go-now");
    expect(creditsBackHref(parseRoute("#/credits?from=points"))).toBe("#/points");
    expect(creditsBackHref(parseRoute("#/credits?from=maps"))).toBe("#/maps");
    expect(creditsBackHref(parseRoute("#/credits"))).toBe("#/maps");
    expect(creditsBackHref(parseRoute("#/credits?from=javascript:alert(1)"))).toBe("#/maps");
  });
});
