import { beforeEach, describe, expect, it } from "vitest";
import { createMockAdapter } from "../src/adapter/mockAdapter";
import { memoryStore } from "../src/adapter/storage";
import { navPhoneScreen } from "../src/screens/nav";
import { navCopy } from "../src/nav/navCopy";
import {
  bindNavNoticeControls,
  isOutsidePackBounds,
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
    expect(notice.querySelector(".map-notice-text")?.textContent).toBe("You're outside the Seaside, Oregon map area.");
    expect(notice.querySelector("[data-use-demo-location]")?.textContent).toBe("Use demo location");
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
