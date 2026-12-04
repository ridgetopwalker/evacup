import { describe, expect, it } from "vitest";
import { aboutBackHref, aboutHref, creditsBackHref, creditsHref, parseRoute } from "../src/router";

describe("parseRoute", () => {
  it("defaults to home", () => {
    expect(parseRoute("").name).toBe("home");
    expect(parseRoute("#/").name).toBe("home");
  });
  it("parses each screen", () => {
    for (const n of ["home", "go", "go-now", "nav", "stay", "alert", "practice", "points", "maps", "no-data", "flood", "distant", "about"] as const) {
      expect(parseRoute(`#/${n}`).name).toBe(n);
    }
    expect(parseRoute("#/credits").name).toBe("about");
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
  it("About Back returns to the caller, or home when from is missing or unknown", () => {
    expect(aboutHref("nav")).toBe("#/about?from=nav");
    expect(aboutBackHref(parseRoute("#/about?from=nav"))).toBe("#/nav?scenario=go-now");
    expect(aboutBackHref(parseRoute("#/about?from=points"))).toBe("#/points");
    expect(aboutBackHref(parseRoute("#/about?from=maps"))).toBe("#/maps");
    expect(aboutBackHref(parseRoute("#/about?from=home"))).toBe("#/home");
    expect(aboutBackHref(parseRoute("#/about"))).toBe("#/home");
    expect(aboutBackHref(parseRoute("#/about?from=javascript:alert(1)"))).toBe("#/home");
    // #/credits is an alias for About and still restores the caller.
    expect(creditsHref("nav")).toBe("#/about?from=nav");
    expect(creditsBackHref(parseRoute("#/credits?from=nav"))).toBe("#/nav?scenario=go-now");
  });
  it("About links forward practice, scenario and desktop, and Back restores them", () => {
    const href = aboutHref("nav", { practice: true, scenario: "go", desktop: true });
    expect(href).toBe("#/about?from=nav&scenario=go&practice=1&desktop=1");
    const back = aboutBackHref(parseRoute(href));
    expect(back).toBe("#/nav?scenario=go&practice=1&desktop=1");
  });
  it("parses flood lowLying and dismiss, and distant", () => {
    expect(parseRoute("#/flood").name).toBe("flood");
    expect(parseRoute("#/flood").scenario).toBe("flash-flood");
    expect(parseRoute("#/flood").lowLying).toBeUndefined();
    expect(parseRoute("#/flood?lowLying=yes").lowLying).toBe(true);
    expect(parseRoute("#/flood?lowLying=no").lowLying).toBe(false);
    expect(parseRoute("#/flood?dismiss=1").dismissFloodAsk).toBe(true);
    expect(parseRoute("#/distant").name).toBe("distant");
    expect(parseRoute("#/distant").scenario).toBe("distant");
  });
});
