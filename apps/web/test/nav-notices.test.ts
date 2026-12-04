import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMockAdapter } from "../src/adapter/mockAdapter";
import { memoryStore } from "../src/adapter/storage";
import { navPhoneScreen } from "../src/screens/nav";
import { navCopy } from "../src/nav/navCopy";
import {
  bindNavNoticeControls,
  clearDemoLocation,
  demoPlaceName,
  isDemoLocation,
  isOutsidePackBounds,
  reconcileDemoLocation,
  reexpandNoRoute,
  setDemoLocation,
  useDemoLocationLabel,
  noticeCopy,
  outsideAreaText,
  setNoRouteCollapsed,
  syncNoRouteControls,
  updateOutsideNotice,
} from "../src/nav/navNotices";

const plain = { frame: false, mockPill: false };
// Seaside pack bounds [west, south, east, north].
const SEASIDE: [number, number, number, number] = [-123.98, 45.94, -123.85, 46.05];
const EUGENE = { lat: 44.0521, lon: -123.0868 };

beforeEach(() => {
  document.body.innerHTML = "";
  sessionStorage.clear();
});

describe("outside the loaded pack bounds (on-device check)", () => {
  it("detects a Eugene fix as outside the Seaside pack and Seaside fixes as inside", () => {
    expect(isOutsidePackBounds(EUGENE.lat, EUGENE.lon, SEASIDE)).toBe(true);
    expect(isOutsidePackBounds(45.99, -123.92, SEASIDE)).toBe(false);
    expect(isOutsidePackBounds(45.99, -123.92, undefined)).toBe(false);
  });

  it("shows a compact dismissible outside-area notice; Practice adds Use demo location", async () => {
    const a = createMockAdapter(memoryStore());
    const r = await a.getRoute("go-now");
    const el = document.createElement("div");
    el.innerHTML = navPhoneScreen({ ...r, placeName: "Seaside, Oregon" }, plain, { practice: true });
    const notice = el.querySelector<HTMLElement>("[data-outside-notice]")!;
    expect(notice.hidden).toBe(true);
    expect(notice.querySelector(".map-notice-text")?.firstChild?.textContent).toBe("You're outside the Seaside, Oregon map area.");
    expect(notice.querySelector("[data-use-demo-location]")?.textContent).toBe("Use demo location (Seaside)");
    expect(notice.querySelector("[data-outside-dismiss]")?.getAttribute("aria-label")).toBe("Dismiss");
    const live = document.createElement("div");
    live.innerHTML = navPhoneScreen(r, plain, { practice: false });
    expect(live.querySelector("[data-use-demo-location]")).toBeNull();
  });

  it("dismiss hides the notice; returning inside resets the dismissal", async () => {
    const a = createMockAdapter(memoryStore());
    const root = document.createElement("div");
    root.innerHTML = navPhoneScreen(await a.getRoute("go-now"), plain);
    document.body.appendChild(root);
    bindNavNoticeControls(root);
    updateOutsideNotice(root, true);
    const notice = root.querySelector<HTMLElement>("[data-outside-notice]")!;
    expect(notice.hidden).toBe(false);
    (notice.querySelector("[data-outside-dismiss]") as HTMLButtonElement).click();
    expect(notice.hidden).toBe(true);
    updateOutsideNotice(root, true);
    expect(notice.hidden).toBe(true);
    updateOutsideNotice(root, false);
    updateOutsideNotice(root, true);
    expect(notice.hidden).toBe(false);
  });

  it("Use demo location hides the notice and recenters to the default start", async () => {
    const a = createMockAdapter(memoryStore());
    const root = document.createElement("div");
    root.innerHTML = navPhoneScreen(await a.getRoute("go-now"), plain, { practice: true });
    document.body.appendChild(root);
    let demo = 0;
    bindNavNoticeControls(root, { onDemoLocation: () => (demo += 1) });
    updateOutsideNotice(root, true);
    (root.querySelector("[data-use-demo-location]") as HTMLButtonElement).click();
    expect(demo).toBe(1);
    expect(root.querySelector<HTMLElement>("[data-outside-notice]")!.hidden).toBe(true);
    expect(sessionStorage.getItem("evacup.nav.demoLocation.v1")).toBe("1");
  });

  it("the outside-area text uses the region name", () => {
    expect(outsideAreaText("Seaside, Oregon")).toBe("You're outside the Seaside, Oregon map area.");
    expect(noticeCopy.outsideArea).toBe("You're outside the {region} map area.");
  });
});

describe("no-route fallback is dismissible (Sean 2:44 PM PT)", () => {
  it("adds an X (48px target, aria-label) and keeps Lawyer's full wording", async () => {
    const a = createMockAdapter(memoryStore());
    const r = { ...(await a.getRoute("go-now")), noRoute: true };
    const el = document.createElement("div");
    el.innerHTML = navPhoneScreen(r, plain);
    expect(el.querySelector(".route-view")?.getAttribute("data-route-state")).toBe("no-route");
    const x = el.querySelector("[data-no-route-dismiss]")!;
    expect(x.getAttribute("aria-label")).toBe("Dismiss");
    expect(el.querySelector("[data-instr-text]")?.textContent).toBe(navCopy.noRoute);
    const chip = el.querySelector<HTMLElement>("[data-no-route-chip]")!;
    expect(chip.hidden).toBe(true);
    expect(chip.textContent).toBe("No route found");
  });

  it("X collapses to the chip; tapping the chip restores the full text", async () => {
    const a = createMockAdapter(memoryStore());
    const r = { ...(await a.getRoute("go-now")), noRoute: true };
    const root = document.createElement("div");
    root.innerHTML = navPhoneScreen(r, plain);
    document.body.appendChild(root);
    bindNavNoticeControls(root);
    const view = root.querySelector<HTMLElement>(".route-view")!;
    (root.querySelector("[data-no-route-dismiss]") as HTMLButtonElement).click();
    expect(view.dataset.noRouteCollapsed).toBe("1");
    expect(root.querySelector<HTMLElement>("[data-no-route-chip]")!.hidden).toBe(false);
    (root.querySelector("[data-no-route-chip]") as HTMLButtonElement).click();
    expect(view.dataset.noRouteCollapsed).toBe("0");
    expect(root.querySelector<HTMLElement>("[data-no-route-chip]")!.hidden).toBe(true);
  });

  it("syncNoRouteControls adds the X and chip after a reroute returns no route, and removes them when a route is found", async () => {
    const a = createMockAdapter(memoryStore());
    const root = document.createElement("div");
    root.innerHTML = navPhoneScreen(await a.getRoute("go-now"), plain);
    expect(root.querySelector("[data-no-route-dismiss]")).toBeNull();
    syncNoRouteControls(root, true);
    expect(root.querySelector("[data-no-route-dismiss]")).toBeTruthy();
    expect(root.querySelector("[data-no-route-chip]")).toBeTruthy();
    setNoRouteCollapsed(false);
    syncNoRouteControls(root, false);
    expect(root.querySelector("[data-no-route-dismiss]")).toBeNull();
    expect(root.querySelector("[data-no-route-chip]")).toBeNull();
  });
});

describe("Lawyer 2:55 PM PT conditions", () => {
  afterEach(() => vi.useRealTimers());

  it("collapsed chip: 'No route found' without an alert, the alert wording during an official alert", async () => {
    const a = createMockAdapter(memoryStore());
    const r = { ...(await a.getRoute("go-now")), noRoute: true };
    const plainEl = document.createElement("div");
    plainEl.innerHTML = navPhoneScreen(r, plain, { alertActive: false });
    expect(plainEl.querySelector("[data-no-route-chip]")?.textContent).toBe("No route found");
    const alertEl = document.createElement("div");
    alertEl.innerHTML = navPhoneScreen(r, plain, { alertActive: true });
    expect(alertEl.querySelector("[data-no-route-chip]")?.textContent).toBe("No route found. Go to high ground or inland now.");
    expect(alertEl.querySelector("[data-no-route-chip]")?.getAttribute("aria-label")).toBe("Show the full no-route message");
    // Lawyer's full fallback wording is unchanged.
    expect(alertEl.querySelector("[data-instr-text]")?.textContent).toBe(navCopy.noRoute);
  });

  it("syncNoRouteControls updates the chip wording when the alert state changes", async () => {
    const a = createMockAdapter(memoryStore());
    const root = document.createElement("div");
    root.innerHTML = navPhoneScreen(await a.getRoute("go-now"), plain);
    syncNoRouteControls(root, true, false);
    expect(root.querySelector("[data-no-route-chip]")?.textContent).toBe("No route found");
    syncNoRouteControls(root, true, true);
    expect(root.querySelector("[data-no-route-chip]")?.textContent).toBe("No route found. Go to high ground or inland now.");
  });

  it("never auto-collapses: the fallback stays expanded without a tap, even after a long time", async () => {
    vi.useFakeTimers();
    const a = createMockAdapter(memoryStore());
    const r = { ...(await a.getRoute("go-now")), noRoute: true };
    const root = document.createElement("div");
    root.innerHTML = navPhoneScreen(r, plain);
    document.body.appendChild(root);
    bindNavNoticeControls(root);
    const view = root.querySelector<HTMLElement>(".route-view")!;
    expect(view.dataset.noRouteCollapsed).toBe("0");
    vi.advanceTimersByTime(60 * 60 * 1000);
    expect(view.dataset.noRouteCollapsed).toBe("0");
    expect(root.querySelector<HTMLElement>("[data-no-route-chip]")!.hidden).toBe(true);
    // Only the user's tap collapses it.
    (root.querySelector("[data-no-route-dismiss]") as HTMLButtonElement).click();
    expect(view.dataset.noRouteCollapsed).toBe("1");
    expect(sessionStorage.getItem("evacup.nav.noRouteCollapsed.v1")).toBe("1");
  });

  it("a new route attempt re-expands the full fallback", async () => {
    const a = createMockAdapter(memoryStore());
    const r = { ...(await a.getRoute("go-now")), noRoute: true };
    const root = document.createElement("div");
    root.innerHTML = navPhoneScreen(r, plain);
    document.body.appendChild(root);
    bindNavNoticeControls(root);
    (root.querySelector("[data-no-route-dismiss]") as HTMLButtonElement).click();
    const view = root.querySelector<HTMLElement>(".route-view")!;
    expect(view.dataset.noRouteCollapsed).toBe("1");
    reexpandNoRoute(root);
    expect(view.dataset.noRouteCollapsed).toBe("0");
    expect(root.querySelector<HTMLElement>("[data-no-route-chip]")!.hidden).toBe(true);
    expect(sessionStorage.getItem("evacup.nav.noRouteCollapsed.v1")).toBeNull();
  });

  it("out-of-area notice has the cleared sub-line under the main line", async () => {
    const a = createMockAdapter(memoryStore());
    const r = await a.getRoute("go-now");
    const el = document.createElement("div");
    el.innerHTML = navPhoneScreen({ ...r, placeName: "Seaside, Oregon" }, plain, { practice: true });
    const sub = el.querySelector("[data-outside-notice] [data-outside-sub]")!;
    expect(sub.textContent).toBe("Directions and points only work inside this area. Follow official instructions.");
    expect(noticeCopy.outsideAreaSub).toBe("Directions and points only work inside this area. Follow official instructions.");
    expect(el.querySelector("[data-outside-notice] .map-notice-text")?.textContent).toContain("You're outside the Seaside, Oregon map area.");
  });

  it("demo button label comes from the pack region, Practice only", async () => {
    expect(demoPlaceName("Seaside, Oregon")).toBe("Seaside");
    expect(useDemoLocationLabel("Seaside, Oregon")).toBe("Use demo location (Seaside)");
    expect(useDemoLocationLabel("Astoria, Oregon")).toBe("Use demo location (Astoria)");
    expect(useDemoLocationLabel("Newport")).toBe("Use demo location (Newport)");
    const a = createMockAdapter(memoryStore());
    const r = await a.getRoute("go-now");
    const astoria = document.createElement("div");
    astoria.innerHTML = navPhoneScreen({ ...r, placeName: "Astoria, Oregon" }, plain, { practice: true });
    expect(astoria.querySelector("[data-use-demo-location]")?.textContent).toBe("Use demo location (Astoria)");
    const real = document.createElement("div");
    real.innerHTML = navPhoneScreen(r, plain, { practice: false });
    expect(real.querySelector("[data-use-demo-location]")).toBeNull();
    expect(real.querySelector("[data-demo-line]")).toBeNull();
  });

  it("no demo button and no demo line during an official alert, even in Practice markup", async () => {
    const a = createMockAdapter(memoryStore());
    const r = await a.getRoute("go-now");
    sessionStorage.setItem("evacup.nav.demoLocation.v1", "1");
    const el = document.createElement("div");
    el.innerHTML = navPhoneScreen(r, plain, { practice: true, alertActive: true });
    expect(el.querySelector("[data-use-demo-location]")).toBeNull();
    expect(el.querySelector("[data-demo-line]")).toBeNull();
    expect(reconcileDemoLocation(true, true)).toBe(false);
    expect(isDemoLocation()).toBe(false);
  });

  it("while the demo location is on, a persistent line says it is not where you are", async () => {
    const a = createMockAdapter(memoryStore());
    const root = document.createElement("div");
    root.innerHTML = navPhoneScreen(await a.getRoute("go-now"), plain, { practice: true, demoLocation: false });
    document.body.appendChild(root);
    bindNavNoticeControls(root);
    const line = root.querySelector<HTMLElement>("[data-demo-line]")!;
    expect(line.hidden).toBe(true);
    updateOutsideNotice(root, true);
    (root.querySelector("[data-use-demo-location]") as HTMLButtonElement).click();
    expect(line.hidden).toBe(false);
    expect(line.textContent).toBe("Demo location. This is not where you are.");
    expect(noticeCopy.demoActive).toBe("Demo location. This is not where you are.");
    // Stored flag renders the line on a fresh render too (persistent).
    const again = document.createElement("div");
    again.innerHTML = navPhoneScreen(await a.getRoute("go-now"), plain, { practice: true });
    expect(again.querySelector<HTMLElement>("[data-demo-line]")!.hidden).toBe(false);
  });

  it("the demo location clears when Practice ends", () => {
    setDemoLocation(true);
    expect(reconcileDemoLocation(true, false)).toBe(true);
    expect(reconcileDemoLocation(false, false)).toBe(false);
    expect(isDemoLocation()).toBe(false);
    setDemoLocation(true);
    const root = document.createElement("div");
    root.innerHTML = '<p data-demo-line>x</p>';
    clearDemoLocation(root);
    expect(isDemoLocation()).toBe(false);
    expect(root.querySelector<HTMLElement>("[data-demo-line]")!.hidden).toBe(true);
  });

  it("turn card hidden while outside the area; returns after the demo location or when back inside", async () => {
    const a = createMockAdapter(memoryStore());
    const root = document.createElement("div");
    root.innerHTML = navPhoneScreen(await a.getRoute("go-now"), plain, { practice: true });
    document.body.appendChild(root);
    bindNavNoticeControls(root);
    const view = root.querySelector<HTMLElement>(".route-view")!;
    expect(view.dataset.outsideArea).toBe("0");
    updateOutsideNotice(root, true);
    expect(view.dataset.outsideArea).toBe("1");
    updateOutsideNotice(root, false);
    expect(view.dataset.outsideArea).toBe("0");
    updateOutsideNotice(root, true);
    (root.querySelector("[data-use-demo-location]") as HTMLButtonElement).click();
    expect(view.dataset.outsideArea).toBe("0");
    // The CSS hides the card slot for data-outside-area="1".
    const css = readFileSync(join(process.cwd(), "src/app.css"), "utf8");
    expect(css).toMatch(/\.route-view\[data-outside-area="1"\] > \.instr-slot \{ display: none; \}/);
  });

  it("the on-device check never logs or sends the fix", () => {
    for (const f of ["src/nav/navNotices.ts", "src/tabs/navSession.ts"]) {
      const src = readFileSync(join(process.cwd(), f), "utf8");
      expect(src).not.toMatch(/console\.|fetch\(|sendBeacon|XMLHttpRequest|WebSocket|localStorage/);
    }
    const app = readFileSync(join(process.cwd(), "src/app.ts"), "utf8");
    const handler = app.slice(app.indexOf('"evacup:nav-fix"'), app.indexOf("bindNavNoticeControls(root"));
    expect(handler).not.toMatch(/console\.|fetch\(|sendBeacon|localStorage/);
  });
});
