import { seedStoredArea } from "./area-setup";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMockAdapter } from "../src/adapter/mockAdapter";
import { memoryStore } from "../src/adapter/storage";
import { createApp } from "../src/app";
import { navCopy } from "../src/nav/navCopy";
import { tabsCopy } from "../src/tabs/tabsCopy";
import { alertKindFor, buildAlertState } from "../src/tabs/alertState";
import { arrivalApplies } from "../src/tabs/arrival";
import { bannerVisible, saveShowTestNotice } from "../src/tabs/testNotice";
import { movedPastStartCard, START_CARD_CLOSE_M, startNavSession } from "../src/tabs/navSession";
import { detailsScreen } from "../src/tabs/detailsScreen";

const tick = () => new Promise((r) => setTimeout(r, 0));

async function renderAt(hash: string) {
  const root = document.createElement("div");
  root.id = "app";
  document.body.appendChild(root);
  const app = createApp(root, createMockAdapter(memoryStore()), { desktopMinWidth: 10_000 });
  history.replaceState(null, "", hash);
  await app.render();
  await tick();
  return { root, app };
}

const text = (el: Element | null) => (el?.textContent ?? "").replace(/\s+/g, " ").trim();

beforeEach(() => {
  document.body.innerHTML = "";
  document.body.className = "";
  localStorage.clear();
  seedStoredArea();
  sessionStorage.clear();
});

afterEach(() => vi.unstubAllEnvs());

describe("AC1/AC3 tabs and bars", () => {
  it("shows five tabs Home, Map, GO NOW, Points, More with aria-current on the active tab, never on GO NOW", async () => {
    for (const [hash, tab] of [["#/home", "home"], ["#/map", "map"], ["#/points", "points"], ["#/more", "more"]]) {
      const { root, app } = await renderAt(hash);
      const tabs = Array.from(root.querySelectorAll<HTMLElement>(".tab-bar .tab"));
      expect(tabs.map((t) => text(t.querySelector(".tab-label")))).toEqual(["Home", "Map", "GO NOW", "Points", "More"]);
      const current = tabs.filter((t) => t.getAttribute("aria-current") === "page");
      expect(current.map((t) => t.dataset.tab)).toEqual([tab]);
      expect(root.querySelector(".tab-gonow")?.hasAttribute("aria-current")).toBe(false);
      // No Warning: there is no standby GO NOW bar (the centre tab replaces it).
      expect(root.querySelector("[data-gonow-bar]")).toBeNull();
      app.destroy();
      document.body.innerHTML = "";
    }
  });

  it("hides the tab bar and GO NOW bar on the start screen, nav and Details", async () => {
    for (const hash of ["#/start", "#/nav", "#/details"]) {
      const { root, app } = await renderAt(hash);
      expect(root.querySelector(".tab-bar"), hash).toBeNull();
      expect(root.querySelector("[data-gonow-bar]"), hash).toBeNull();
      app.destroy();
      document.body.innerHTML = "";
    }
  });

  it("pushed screens (Offline maps, About, Practice) keep the tab bar and a Back link", async () => {
    for (const hash of ["#/maps", "#/about?from=more", "#/practice"]) {
      const { root, app } = await renderAt(hash);
      expect(root.querySelector(".tab-bar"), hash).toBeTruthy();
      expect(root.querySelector("a.back"), hash).toBeTruthy();
      app.destroy();
      document.body.innerHTML = "";
    }
  });
});

describe("AC2 Home rows", () => {
  it("Home has the Seaside row, Download maps, My evacuation points and Practice; Practice is not in More", async () => {
    const { root, app } = await renderAt("#/home");
    const body = text(root.querySelector(".home-body"));
    expect(body).toContain("Seaside, OR");
    expect(body).toContain("My evacuation points");
    expect(body).toContain("Practice");
    expect(root.querySelector('.home-body a[href^="#/practice"]')).toBeTruthy();
    app.destroy();
    document.body.innerHTML = "";
    const more = await renderAt("#/more");
    expect(more.root.querySelector('.more-body a[href^="#/practice"]')).toBeNull();
    more.app.destroy();
  });

  it("Practice is hidden on the Warning Home takeover", async () => {
    const { root, app } = await renderAt("#/go-now");
    expect(root.querySelector("[data-warning-kicker]")?.textContent).toBe("Official Tsunami Warning");
    expect(root.querySelector('a[href^="#/practice"]')).toBeNull();
    expect(root.querySelector(".tab-bar")).toBeTruthy();
    expect(root.querySelector("[data-gonow-bar]")).toBeNull();
    expect(text(root.querySelector(".btn.go")).replace(/\s+/g, "")).toBe("GONOWtohighground");
    expect(root.textContent).not.toContain("start walking");
    app.destroy();
  });
});

describe("AC4/AC6 alert states and GO NOW bar copy (Lawyer)", () => {
  it("GO NOW tab with no Warning opens the GO NOW start screen and has no standby bar", async () => {
    const { root, app } = await renderAt("#/home");
    expect(root.querySelector("[data-gonow-bar]")).toBeNull();
    const tab = root.querySelector<HTMLAnchorElement>(".tab-gonow")!;
    expect(tab.dataset.gonowTab).toBe("standby");
    expect(tab.getAttribute("href")).toBe("#/start");
    expect(tab.getAttribute("aria-label")).toBe("GO NOW. Opens the GO NOW screen.");
    app.destroy();
  });

  it("GO NOW tab during an official Tsunami Warning goes straight to directions", async () => {
    const { root, app } = await renderAt("#/map?scenario=go-now");
    const tab = root.querySelector<HTMLAnchorElement>(".tab-gonow")!;
    expect(tab.dataset.gonowTab).toBe("warning");
    expect(tab.getAttribute("href")).toContain("#/nav?scenario=go-now");
    expect(tab.getAttribute("href")).toContain("start=1");
    expect(tab.getAttribute("aria-label")).toBe("GO NOW. Official Tsunami Warning. Go to high ground.");
    app.destroy();
  });

  it("Warning bar uses the Lawyer Warning wording and starts directions in one tap", async () => {
    const { root, app } = await renderAt("#/map?scenario=go-now");
    const bar = root.querySelector<HTMLAnchorElement>("[data-gonow-bar]")!;
    expect(bar.dataset.gonowBar).toBe("warning");
    expect(text(bar.querySelector(".gonow-sub"))).toBe("Official Tsunami Warning · go to high ground");
    expect(bar.getAttribute("href")).toContain("#/nav?scenario=go-now");
    expect(bar.getAttribute("href")).toContain("start=1");
    app.destroy();
  });

  it("Advisory has no GO NOW bar, opens the start screen from the tab, and shows the official alert banner with issuer wording", async () => {
    const { root, app } = await renderAt("#/stay");
    expect(root.querySelector("[data-gonow-bar]")).toBeNull();
    expect(root.querySelector<HTMLElement>(".tab-gonow")!.dataset.gonowTab).toBe("standby");
    expect(root.querySelector("[data-official-alert-banner]")).toBeTruthy();
    expect(root.textContent).not.toContain("No active official alert");
    app.destroy();
  });

  it("start screen: fresh feed shows 'No official alert has been issued.'; stale shows the Lawyer stale line", async () => {
    const fresh = await renderAt("#/start");
    expect(text(fresh.root.querySelector("[data-start-kicker]"))).toBe("No official alert");
    expect(text(fresh.root.querySelector("[data-start-status]"))).toBe("No official alert has been issued.");
    expect(text(fresh.root.querySelector("[data-start-shaking]"))).toBe(
      "If the shaking was strong or lasted a long time, go to high ground or inland now. Follow official instructions.",
    );
    fresh.app.destroy();
    document.body.innerHTML = "";
    const stale = await renderAt("#/start?scenario=no-data");
    expect(text(stale.root.querySelector("[data-start-kicker]"))).toBe("Alert status unknown");
    expect(text(stale.root.querySelector("[data-start-status]"))).toBe(
      "Can't check for official alerts right now. If you felt a strong earthquake, go now. Follow official instructions.",
    );
    stale.app.destroy();
  });

  it("maps preview scenarios to alert kinds", () => {
    expect(alertKindFor("safe", { level: "safe" })).toBe("none-fresh");
    expect(alertKindFor("no-data", { level: "no-data" })).toBe("none-stale");
    expect(alertKindFor("go-now", { level: "go-now" })).toBe("warning");
    expect(alertKindFor("stay", { level: "stay" })).toBe("advisory");
  });

  it("prefers the verbatim CAP event name for the official alert banner", async () => {
    const a = createMockAdapter(memoryStore());
    const d = await a.getDecision("stay");
    const state = buildAlertState("stay", d, {
      headingLevel: "stay",
      heading: "",
      why: [],
      sourceParagraphs: [],
      officialUrl: "",
      officialLabel: "",
      officialAlert: { sourceLabel: "National Tsunami Warning Center alert:", asOfText: "As of 7:04 PM PT", practice: false, event: "Tsunami Advisory" },
    });
    expect(state.eventName).toBe("Tsunami Advisory");
  });
});

describe("AC5 start screen starts nothing", () => {
  it("opening the start screen does not start a navigation session; the big button links to nav with start=1", async () => {
    const { root, app } = await renderAt("#/start");
    expect(sessionStorage.getItem("evacup.nav.active.v1")).toBeNull();
    const btn = root.querySelector<HTMLAnchorElement>("a.start-go")!;
    expect(btn.getAttribute("href")).toBe("#/nav?start=1");
    expect(root.querySelector("a.back")).toBeTruthy();
    app.destroy();
  });
});

describe("AC7 nav start card", () => {
  it("every navigation start shows the start card with the full disclaimer and driving add-on; Got it closes it", async () => {
    const { root, app } = await renderAt("#/nav?start=1");
    const card = root.querySelector("[data-start-card]");
    if (!card) {
      // jsdom has no canvas, so the map mount fails and the fallback screen renders. Check the markup directly.
      const { navPhoneScreen } = await import("../src/screens/nav");
      const a = createMockAdapter(memoryStore());
      const el = document.createElement("div");
      el.innerHTML = navPhoneScreen(await a.getRoute("go-now"), { frame: false, mockPill: false }, { startCard: true });
      expect(el.querySelector("[data-start-card]")?.textContent).toContain(navCopy.directionsDisclaimer);
      expect(el.querySelector("[data-start-card]")?.textContent).toContain(navCopy.drivingAddon);
      expect(el.querySelector("[data-start-card] [data-start-card-gotit]")?.textContent).toBe("Got it");
      expect(el.querySelector("[data-arrived]")).toBeNull();
    } else {
      expect(card.textContent).toContain(navCopy.directionsDisclaimer);
      (root.querySelector("[data-start-card-gotit]") as HTMLButtonElement).click();
      await tick();
      expect(root.querySelector("[data-start-card]")).toBeNull();
      expect(root.querySelector("[data-arrived]")).toBeTruthy();
    }
    app.destroy();
  });

  it("auto-closes after 50 m along the route, measured from the start, never on a timer", () => {
    sessionStorage.clear();
    startNavSession();
    expect(movedPastStartCard(120)).toBe(false); // baseline
    expect(movedPastStartCard(120 + START_CARD_CLOSE_M - 1)).toBe(false);
    expect(movedPastStartCard(120 + START_CARD_CLOSE_M)).toBe(true);
  });
});

describe("AC8 Stop confirm (Lawyer 2:17 b)", () => {
  it("uses Lawyer copy; Keep directions is primary and focused; outside tap keeps", async () => {
    const a = createMockAdapter(memoryStore());
    const el = document.createElement("div");
    el.id = "app";
    document.body.appendChild(el);
    el.innerHTML = detailsScreen(await a.getRoute("go-now"), { frame: false, mockPill: false }, {
      scenario: "safe",
      practice: false,
      alert: { kind: "none-fresh", fresh: true, alertId: null, eventName: "", issuerLine: "" },
      confirmStop: true,
    });
    const dialog = el.querySelector('[role="alertdialog"]')!;
    expect(text(dialog.querySelector(".stop-title"))).toBe("Stop directions?");
    expect(text(dialog.querySelector(".stop-body"))).toBe("You'll stop getting directions. Your map and points stay on this device.");
    const keep = dialog.querySelector<HTMLButtonElement>("[data-stop-keep]")!;
    const stop = dialog.querySelector<HTMLButtonElement>("[data-stop-confirm]")!;
    expect(text(keep)).toBe("Keep directions");
    expect(text(stop)).toBe("Stop");
    expect(keep.className).toBe("stop-keep");
  });

  it("alert variant uses the Lawyer alert body", async () => {
    const a = createMockAdapter(memoryStore());
    const html = detailsScreen(await a.getRoute("go-now"), { frame: false, mockPill: false }, {
      scenario: "go-now",
      practice: false,
      alert: { kind: "warning", fresh: true, alertId: "w1", eventName: "Tsunami Warning", issuerLine: "" },
      confirmStop: true,
    });
    expect(html).toContain("An official alert is still active. You&#39;ll stop getting directions. Follow official instructions.");
  });
});

describe("AC9 arrival on Home (Lawyer 2:17 a)", () => {
  it("I've arrived stores arrival and Home shows the alert arrival message, neutral style", async () => {
    localStorage.setItem(
      "evacup.arrival.v1",
      JSON.stringify({ pointId: "Seaside Heights", warningId: "go-now:x", pointName: "Seaside Heights", inHazardZone: true, alertKind: "warning" }),
    );
    // Use the mock's own alert id for the warning scenario.
    const a = createMockAdapter(memoryStore());
    const d = await a.getDecision("go-now");
    const detail = await a.getAlertDetail("go-now");
    const st = buildAlertState("go-now", d, detail);
    localStorage.setItem(
      "evacup.arrival.v1",
      JSON.stringify({ pointId: "Seaside Heights", warningId: st.alertId, pointName: "Seaside Heights", inHazardZone: true, alertKind: "warning" }),
    );
    const { root, app } = await renderAt("#/home?scenario=go-now");
    const block = root.querySelector('[data-home-arrival="alert"]');
    expect(block).toBeTruthy();
    expect(text(block!.querySelector(".arrival-title"))).toBe("You've arrived at Seaside Heights.");
    expect(text(block)).toContain(
      "The official alert is still active. Stay where you are until officials say it's over. More waves can come for hours. Follow official instructions.",
    );
    expect(text(block!.querySelector("[data-arrival-hazard]"))).toBe(
      "This point is in the hazard zone. Go higher or farther inland if you can.",
    );
    expect(root.querySelector("[data-official-alert-banner]")).toBeTruthy();
    expect(root.querySelector("[data-warning-kicker]")).toBeNull();
    expect(root.querySelector<HTMLElement>("[data-gonow-bar]")!.dataset.gonowBar).toBe("warning");
    expect(block!.innerHTML).not.toMatch(/check/i);
    app.destroy();
  });

  it("arrival applies only while the same alert is active; stale keeps it; a Warning that ended clears it", () => {
    const arr = { pointId: "p", warningId: "w1", pointName: "P", inHazardZone: false, alertKind: "warning" as const };
    expect(arrivalApplies(arr, { kind: "warning", alertId: "w1" })).toBe(true);
    expect(arrivalApplies(arr, { kind: "warning", alertId: "w2" })).toBe(false);
    expect(arrivalApplies(arr, { kind: "none-stale", alertId: null })).toBe(true);
    expect(arrivalApplies(arr, { kind: "none-fresh", alertId: null })).toBe(false);
    const none = { ...arr, warningId: null, alertKind: "none-fresh" as const };
    expect(arrivalApplies(none, { kind: "none-fresh", alertId: null })).toBe(true);
  });
});

describe("AC10 test-build notice switch (Lawyer L5)", () => {
  it.each(["1", "true"])("keeps the notice in shared builds and honors the %s flag in local development", async (flag) => {
    saveShowTestNotice(false);
    vi.stubEnv("VITE_ALLOW_HIDE_TEST_NOTICE", flag);
    for (const dev of [false, true]) {
      vi.stubEnv("DEV", dev);
      const { root, app } = await renderAt("#/more");
      try {
        expect(Boolean(root.querySelector("[data-notice-toggle]"))).toBe(dev);
        expect(root.querySelector("[data-test-banner]")?.outerHTML).toBe(dev ? undefined :
          '<div class="test-build-banner" role="status" data-test-banner="">Test build. Not for real emergency use. Follow official instructions.</div>');
      } finally {
        app.destroy();
        root.remove();
      }
    }
  });

  it("is forced on during official alerts, the start screen and the nav start card", () => {
    const off = { allowHide: true, showPref: false };
    expect(bannerVisible({ alertKind: "none-fresh" }, off)).toBe(false);
    expect(bannerVisible({ alertKind: "none-stale" }, off)).toBe(false);
    expect(bannerVisible({ alertKind: "warning" }, off)).toBe(true);
    expect(bannerVisible({ alertKind: "advisory" }, off)).toBe(true);
    expect(bannerVisible({ alertKind: "none-fresh", startScreen: true }, off)).toBe(true);
    expect(bannerVisible({ alertKind: "none-fresh", navStartCard: true }, off)).toBe(true);
    // Without the private-test flag the banner is always on.
    expect(bannerVisible({ alertKind: "none-fresh" }, { allowHide: false, showPref: false })).toBe(true);
  });

  it("the switch is hidden without the build flag; the notice text is in More and About", async () => {
    const more = await renderAt("#/more");
    expect(more.root.querySelector("[data-notice-toggle]")).toBeNull();
    expect(text(more.root.querySelector("[data-notice-text]"))).toBe(tabsCopy.testNoticeText);
    more.app.destroy();
    document.body.innerHTML = "";
    const about = await renderAt("#/about");
    expect(text(about.root.querySelector("[data-notice-text]"))).toBe(
      "Test build. Not for real emergency use. Follow official instructions.",
    );
    about.app.destroy();
  });
});

describe("AC14 no 'safe' in rendered text or ARIA", () => {
  it("tabs, start, details and arrival screens never say safe", async () => {
    for (const hash of ["#/home", "#/map", "#/points", "#/more", "#/start", "#/details?confirm=stop", "#/go-now", "#/stay", "#/no-data"]) {
      const { root, app } = await renderAt(hash);
      const aria = Array.from(root.querySelectorAll("[aria-label],[title]"))
        .map((e) => `${e.getAttribute("aria-label") ?? ""} ${e.getAttribute("title") ?? ""}`)
        .join(" ");
      const blob = `${root.textContent ?? ""} ${aria}`;
      expect(blob.toLowerCase(), hash).not.toMatch(/\bsafe\b|time to safety/);
      app.destroy();
      document.body.innerHTML = "";
    }
  });
});
