import { seedAdapterArea } from "./area-setup";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as coreEngine from "@evacup/core";
import { createApp } from "../src/app";
import { createMockAdapter } from "../src/adapter/mockAdapter";
import { createCoreAdapter, getLastWalkRoute, zoneGeometryUnion } from "../src/adapter/coreAdapter";
import { memoryPackSource } from "../src/adapter/packSource";
import { browserStore, memoryStore } from "../src/adapter/storage";
import { MOCK_POINTS } from "../src/adapter/mockData";
import type { LngLat } from "../src/adapter/types";
import { goNowStartScreen } from "../src/tabs/startScreen";
import { tabsCopy } from "../src/tabs/tabsCopy";
import { buildAlertState, isOfficialAlert, isTsunamiAlert } from "../src/tabs/alertState";
import { getChosenId, isPassed, markPassed, setChooseDestinationFlag, setChosenId } from "../src/tabs/destination";
import { ALERT_START_EVENT, chooseWithConfirm, confirmPick, pointTagsHtml } from "../src/tabs/destinationUi";
import { closeStartCard, startNavSession } from "../src/tabs/navSession";
import { pointCardHtml } from "../src/map/pointCard";
import { closePoiCard, showPoiCard } from "../src/map/poiDetail";
import { mapTabScreen } from "../src/tabs/mapTab";
import { pointsScreen } from "../src/screens/other";
import { t } from "../src/i18n/en";
import * as testNotice from "../src/tabs/testNotice";

vi.mock("../src/ui/map", () => ({
  mountMap: async () => ({ destroy: vi.fn(), setVisibility: vi.fn(), setRoute: vi.fn() }),
}));

const here = path.dirname(fileURLToPath(import.meta.url));
const appCss = readFileSync(path.resolve(here, "../src/app.css"), "utf8");
const samplePackDir = path.resolve(here, "../public/packs/seaside-sample");
const alertsDir = path.resolve(here, "../public/packs/alerts");

const tick = () => new Promise((r) => setTimeout(r, 0));
const historyPop = () => new Promise<PopStateEvent>((resolve) => window.addEventListener("popstate", resolve, { once: true }));
const text = (el: Element | null) => (el?.textContent ?? "").replace(/\s+/g, " ").trim();

const official = MOCK_POINTS.find((p) => p.kind === "official")!;
const custom = MOCK_POINTS.find((p) => p.id === "custom-wahanna")!;
const hazardCustom = MOCK_POINTS.find((p) => p.id === "custom-avenue-u")!;

async function renderAt(hash: string, adapter = createMockAdapter(memoryStore())) {
  const root = document.createElement("div");
  root.id = "app";
  document.body.appendChild(root);
  await seedAdapterArea(adapter);
  const app = createApp(root, adapter, { desktopMinWidth: 10_000 });
  history.replaceState(null, "", hash);
  await app.render();
  await tick();
  return { root, app };
}

function makeSampleCoreAdapter(store = memoryStore()) {
  const files: Record<string, Uint8Array> = {};
  for (const name of ["manifest.json", "zones.json", "safe-points.json", "graph.json", "attribution.json"]) {
    files[name] = new Uint8Array(readFileSync(path.join(samplePackDir, name)));
  }
  return createCoreAdapter({
    pack: memoryPackSource(files),
    alerts: {
      warningXml: readFileSync(path.join(alertsDir, "warning.xml"), "utf8"),
      advisoryXml: readFileSync(path.join(alertsDir, "advisory.xml"), "utf8"),
      exerciseXml: readFileSync(path.join(alertsDir, "exercise.xml"), "utf8"),
      flashFloodXml: readFileSync(path.join(alertsDir, "flash-flood-warning.xml"), "utf8"),
    },
    pmtilesUrl: "/packs/seaside-sample/basemap.pmtiles",
    store,
    allowUnsigned: true,
  });
}

beforeEach(() => {
  document.body.innerHTML = "";
  document.body.className = "";
  localStorage.clear();
  sessionStorage.clear();
  setChooseDestinationFlag(null);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  setChooseDestinationFlag(null);
});

describe("active routing during a Warning", () => {
  it("keeps the chosen router through Details, the chooser, a live GPS reroute, and a failed change", async () => {
    const core = makeSampleCoreAdapter(browserStore());
    const chosen = (await core.listPoints()).find((p) => p.id === "high-end")!;
    const unreachable = await core.addCustomPoint({ name: "Isolated point", location: [-123.96, 45.988] });
    const initialFix: LngLat = [-123.958, 45.984];
    const fix: LngLat = [-123.96, 45.98];
    const gps = { coords: { longitude: fix[0], latitude: fix[1], accuracy: 5 } } as GeolocationPosition;
    const watch = vi.fn((_onFix: PositionCallback) => 1);
    const sendBeacon = vi.fn();
    vi.stubGlobal("navigator", {
      permissions: { query: async () => ({ state: "granted" }) },
      geolocation: { watchPosition: watch, clearWatch: vi.fn(), getCurrentPosition: (onFix: PositionCallback) => onFix({ ...gps,
        coords: { ...gps.coords, longitude: initialFix[0], latitude: initialFix[1] } }) },
      sendBeacon,
    });
    const fetch = vi.fn();
    const webSocket = vi.fn();
    vi.stubGlobal("fetch", fetch);
    vi.stubGlobal("WebSocket", webSocket);
    const xhrSend = vi.spyOn(XMLHttpRequest.prototype, "send").mockImplementation(() => undefined);
    const logs = (["log", "info", "debug", "warn", "error"] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation(() => undefined),
    );
    expect(localStorage.getItem("evacup.points.custom.v1")).toContain(JSON.stringify(unreachable.location));
    setChosenId(chosen.id);
    expect(sessionStorage.getItem("evacup.dest.chosen.v1")).toContain(chosen.id);
    startNavSession();
    closeStartCard();
    const createRouter = vi.spyOn(coreEngine, "createRouter");
    const { root, app } = await renderAt("#/nav?scenario=go-now", core);
    try {
      const chosenRouter = createRouter.mock.results[0]?.value;
      expect(chosenRouter).toBeDefined();
      const reroute = vi.spyOn(chosenRouter, "reroute");
      const initial = getLastWalkRoute()!;
      expect(initial.targetSafePointId).toBe(chosen.id);
      expect(initial.coordinates[0]).toEqual(initialFix);
      expect(initial.coordinates[0]).not.toEqual(fix);
      const follow = async (link: string, screen: string) => {
        root.querySelector<HTMLAnchorElement>(link)!.click();
        await vi.waitFor(() => expect(root.querySelector(screen)).toBeTruthy());
        expect(getLastWalkRoute()).toBe(initial);
      };
      await follow("[data-details-link]", ".details-body");
      await follow("[data-dest-change]", "[data-chooser-list]");
      expect(root.querySelector("[data-choose-id][aria-current=true]")?.getAttribute("data-choose-id")).toBe(chosen.id);
      await follow(".chooser-header .back", ".details-body");
      await follow(".details-header .back", ".route-view");
      const onFix = watch.mock.calls.at(-1)![0];
      for (let i = 0; i < 3 && !reroute.mock.calls.length; i += 1) onFix(gps);
      expect(reroute).toHaveBeenCalledWith(initial, { lon: fix[0], lat: fix[1], accuracyM: 5 }, { mode: "walk" });
      const fromLiveFix = getLastWalkRoute()!;
      expect(fromLiveFix.targetSafePointId).toBe(chosen.id);
      expect(fromLiveFix.coordinates[0]).toEqual(fix);

      root.querySelector<HTMLAnchorElement>("[data-details-link]")!.click();
      await vi.waitFor(() => expect(root.querySelector(".details-body")).toBeTruthy());
      root.querySelector<HTMLAnchorElement>("[data-dest-change]")!.click();
      await vi.waitFor(() => expect(root.querySelector("[data-chooser-list]")).toBeTruthy());
      root.querySelector<HTMLButtonElement>(`[data-choose-id="${unreachable.id}"]`)!.click();
      root.querySelector<HTMLButtonElement>("[data-hazard-anyway]")?.click();
      await vi.waitFor(() => expect(text(root.querySelector("[data-toast-main]"))).toBe(
        `Couldn't find a route to ${unreachable.name}. Still going to ${chosen.name}.`,
      ));
      expect(getLastWalkRoute()).toBe(fromLiveFix);
      expect(getChosenId()).toBe(chosen.id);
      expect(text(root.querySelector("[data-dir-dest-name]"))).toBe(`To ${chosen.name}`);
      root.querySelector(".route-view")!.dispatchEvent(new CustomEvent("evacup:reroute", { detail: { lon: fix[0], lat: fix[1], accuracyM: 5 } }));
      expect(reroute).toHaveBeenCalledTimes(2);
      expect(reroute.mock.calls[1]?.[0]).toBe(fromLiveFix);
      expect(getLastWalkRoute()?.targetSafePointId).toBe(chosen.id);
      expect(fetch).not.toHaveBeenCalled();
      expect(sendBeacon).not.toHaveBeenCalled();
      expect(xhrSend).not.toHaveBeenCalled();
      expect(webSocket).not.toHaveBeenCalled();
      for (const log of logs) expect(JSON.stringify(log.mock.calls)).not.toMatch(/-123\.96|45\.98/);
    } finally {
      app.destroy();
    }
  });
});

describe("Lawyer 08:41 GO NOW start-screen copy", () => {
  const shakingLine = "If the shaking was strong or lasted a long time, go to high ground or inland now. Follow official instructions.";
  const freshStatus = "No official alert has been issued.";

  it.each([
    { label: "custom outside the zone", point: custom, goSub: `to ${custom.name}`, customAdvice: true },
    { label: "custom in the zone", point: hazardCustom, goSub: `to ${hazardCustom.name}`, customAdvice: true },
    { label: "official in the zone", point: { ...official, inZone: true }, goSub: `to ${official.name}`, customAdvice: false },
    { label: "official outside the zone", point: { ...official, inZone: false }, goSub: "to high ground", customAdvice: false },
    { label: "official with unknown zone", point: { ...official, inZone: undefined }, goSub: "to high ground", customAdvice: false },
    { label: "default nearest", point: undefined, goSub: "to high ground", customAdvice: false },
  ])("shows the shaking sentence and GO NOW sub for $label", async ({ point, goSub, customAdvice }) => {
    const adapter = createMockAdapter(memoryStore());
    if (point) {
      vi.spyOn(adapter, "listPoints").mockResolvedValue([point]);
      setChosenId(point.id);
    }
    const { root, app } = await renderAt("#/start", adapter);
    const go = root.querySelector("a.start-go")!;
    expect(text(go.querySelector(".go-main"))).toBe("GO NOW");
    expect(text(go.querySelector(".sub"))).toBe(goSub);
    expect(go.getAttribute("aria-label")).toBe(`GO NOW ${goSub}`);
    expect(text(root.querySelector("[data-start-shaking]"))).toBe(shakingLine);
    expect(text(root.querySelector("[data-start-status=fresh]"))).toBe(freshStatus);

    const dest = root.querySelector("[data-start-dest]")!;
    expect(dest.getAttribute("data-dest-chosen")).toBe(point ? "1" : "0");
    const advice = dest.querySelector("[data-start-dest-advice]");
    if (customAdvice) {
      const sub = dest.querySelector("[data-start-dest-sub]")!;
      expect(text(sub)).toBe("My point · Not official");
      expect(sub.nextElementSibling).toBe(advice);
      expect(text(advice)).toBe(tabsCopy.startCustomAdvice);
      expect(advice?.closest("[hidden], [aria-hidden=true]")).toBeNull();
    } else {
      expect(advice).toBeNull();
    }
    app.destroy();
  });

  it("keeps the exact stale-feed line on the custom start screen", async () => {
    setChosenId(custom.id);
    const { root, app } = await renderAt("#/start?scenario=no-data");
    expect(text(root.querySelector("[data-start-shaking]"))).toBe(shakingLine);
    expect(text(root)).not.toContain(freshStatus);
    expect(text(root.querySelector("[data-start-status=stale]"))).toBe(
      "Can't check for official alerts right now. If you felt a strong earthquake, go now. Follow official instructions.",
    );
    app.destroy();
  });

  it("keeps the custom hint and GO NOW panel in one scroll flow with 48px controls", async () => {
    setChosenId(custom.id);
    const { root, app } = await renderAt("#/start");
    const style = document.createElement("style");
    style.textContent = readFileSync(path.resolve(here, "../src/styles.css"), "utf8") + appCss;
    document.head.append(style);
    try {
      const advice = root.querySelector("[data-start-dest-advice]")!;
      const body = advice.closest(".start-body")!;
      const go = root.querySelector("[data-start-nav]")!;
      const panel = go.closest(".bottom")!;
      const stage = body.parentElement!;
      expect(body.nextElementSibling).toBe(panel);

      // jsdom cannot measure layout. Check the flow and sizing rules at all breakpoints.
      const rules = Array.from(style.sheet!.cssRules).flatMap((rule) =>
        rule instanceof CSSMediaRule ? Array.from(rule.cssRules) : [rule],
      ).filter((rule): rule is CSSStyleRule => rule instanceof CSSStyleRule);
      const values = (element: Element, property: string) => rules
        .filter((rule) => element.matches(rule.selectorText))
        .map((rule) => rule.style.getPropertyValue(property))
        .filter(Boolean);

      expect(values(stage, "overflow-y")).toContain("auto");
      expect(values(body, "overflow")).toContain("visible");
      expect(values(body, "flex-shrink")).toContain("0");
      for (const element of [panel, go]) {
        expect(values(element, "position")).not.toContain("fixed");
        expect(values(element, "position")).not.toContain("sticky");
      }
      expect(values(advice, "display")).not.toContain("none");
      expect(values(advice, "-webkit-line-clamp")).toEqual([]);
      expect(values(advice, "text-overflow")).not.toContain("ellipsis");
      for (const property of ["overflow", "overflow-x", "overflow-y"]) {
        expect(values(advice, property)).not.toContain("hidden");
      }
      for (const control of stage.querySelectorAll("a, button")) {
        for (const property of ["min-width", "min-height"]) {
          const sizes = values(control, property);
          expect(sizes.length).toBeGreaterThan(0);
          for (const size of sizes) expect(parseFloat(size)).toBeGreaterThanOrEqual(48);
        }
      }
    } finally {
      style.remove();
      app.destroy();
    }
  });
});

describe("Finding 3: Advisory/Watch start screen follows Lawyer 3:17 ruling verbatim", () => {
  it.each([
    { kind: "advisory" as const, event: "Tsunami Advisory", point: official },
    { kind: "other" as const, event: "Tsunami Watch", point: custom },
  ])("shows only the three issuer and instructions texts plus Back for $event with a $point.kind destination", ({ kind, event, point }) => {
    const headline = `${event} issued for Oregon coast`;
    const html = goNowStartScreen(
      { frame: false, mockPill: false },
      {
        alert: {
          kind,
          fresh: true,
          alertId: "stay:1",
          eventName: event,
          issuerLine: "NTWC · As of 12:18 PM PT",
          official: {
            sourceLabel: "NTWC:",
            asOfText: "As of 12:18 PM PT",
            practice: false,
            event,
            headline,
          },
          tsunami: true,
        },
        scenario: "stay",
        practice: false,
        backHref: "#/home?scenario=stay",
        destination: { point, chosen: true, distanceText: "0.4 mi northeast", canChange: true },
      },
    );
    const el = document.createElement("div");
    el.innerHTML = html;
    expect(el.querySelector("[data-start-kicker]")?.textContent).toBe(event);
    expect(el.querySelector("h1")?.textContent).toBe(headline);
    expect(text(el)).toBe(`Back${event}${headline}Follow official instructions.`);
    expect(el.querySelector("[data-start-dest], [data-dest-change], .start-go, [data-start-nav], .start-headline, [data-start-status], .start-rows")).toBeNull();
    expect(el.querySelectorAll("a")).toHaveLength(1);
    expect(el.textContent).not.toContain("Strong earthquake?");
  });

  it("falls back to issuerLine when official.headline is absent, and forces test-build banner on", async () => {
    vi.stubEnv("VITE_ALLOW_HIDE_TEST_NOTICE", "1");
    localStorage.setItem(testNotice.TEST_NOTICE_PREF_KEY, "0");
    setChosenId(custom.id);
    const core = createMockAdapter(memoryStore());
    const state = buildAlertState("stay", await core.getDecision("stay"), await core.getAlertDetail("stay"));
    const { root, app } = await renderAt("#/start?scenario=stay", core);
    const banner = "Test build. Not for real emergency use. Follow official instructions.";
    expect(text(root.querySelector("[data-test-banner]"))).toBe(banner);
    expect(text(root.querySelector("h1"))).toBe(state.issuerLine);
    expect(text(root)).toBe(`${banner} Back${state.eventName}${state.issuerLine}Follow official instructions.`);
    expect(root.querySelector("[data-official-alert-banner], [data-start-dest], [data-dest-change], .start-go")).toBeNull();
    expect(root.querySelectorAll("a")).toHaveLength(1);
    app.destroy();
  });
});

describe("Finding 4: non-tsunami alerts do not get the tsunami fast path", () => {
  it("isTsunamiAlert is false for flash-flood while isOfficialAlert remains true", async () => {
    const adapter = createMockAdapter(memoryStore());
    const floodDecision = await adapter.getDecision("flash-flood");
    const floodState = buildAlertState("flash-flood", floodDecision, undefined, false);
    expect(floodState.kind).toBe("other");
    expect(isOfficialAlert(floodState.kind)).toBe(true);
    expect(isTsunamiAlert(floodState)).toBe(false);

    const advisoryDecision = await adapter.getDecision("stay");
    const advisoryState = buildAlertState("stay", advisoryDecision, undefined, false);
    expect(isTsunamiAlert(advisoryState)).toBe(true);
  });

  it("with a flash-flood alert, a hazard pick asks 3 checks; with a tsunami Advisory it asks 1 confirm", async () => {
    const flood = await renderAt("#/choose?from=start&scenario=flash-flood");
    flood.root.querySelector<HTMLElement>(`[data-choose-id="${hazardCustom.id}"]`)!.click();
    expect(flood.root.querySelector("[data-hazard-scrim]")).toBeNull();
    expect(text(flood.root.querySelector("[data-risk-step]"))).toBe("Check 1 of 3");
    let popped = historyPop();
    flood.app.destroy();
    await popped;
    document.body.innerHTML = "";

    const adv = await renderAt("#/choose?from=start&scenario=stay");
    adv.root.querySelector<HTMLElement>(`[data-choose-id="${hazardCustom.id}"]`)!.click();
    expect(adv.root.querySelector("[data-risk-scrim]")).toBeNull();
    expect(adv.root.querySelector("[data-hazard-scrim]")).toBeTruthy();
    popped = historyPop();
    adv.app.destroy();
    await popped;
  });
});

describe("Finding 5: Map tab resets horizontal margins", () => {
  it(".tab-map resets margin-left and margin-right to 0", () => {
    expect(appCss).toMatch(/\.tab-map\s*\{[^}]*margin-left:\s*0;[^}]*margin-right:\s*0;/);
  });
});

describe("Finding 6: More tab has Layers row in spec order", () => {
  it("renders Show test-build notice, Distance units, Offline maps, Layers (#/layers), About in order", async () => {
    const { root, app } = await renderAt("#/more");
    const body = root.querySelector(".more-body")!;
    const notice = body.querySelector("[data-notice-row]")!;
    const units = body.querySelector("[data-settings-units]")!;
    const links = Array.from(body.querySelectorAll<HTMLAnchorElement>(".more-links a.row-link"));
    const labels = links.map((a) => text(a.querySelector(".label")));
    expect(labels.slice(0, 3)).toEqual(["Offline maps", "Layers", "About"]);
    expect(links[1]!.getAttribute("href")).toBe("#/layers");
    expect(notice.compareDocumentPosition(units) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(units.compareDocumentPosition(links[0]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    app.destroy();
  });
});

describe("Finding 8: OSM credit sits bottom-left with 48dp hit area and links offline to #/about", () => {
  it("places desktop nav map buttons above the attribution chip", () => {
    const desktopButtons = appCss.match(/(?:^|\n)\[data-nav-route\] \.route-map-buttons\s*\{([^}]*)\}/);
    expect(desktopButtons?.[1] ?? "").toMatch(/bottom:\s*56px;/);
  });

  it("Map tab credit links to #/about (offline, no openstreetmap.org) and CSS pins .route-credit bottom-left", () => {
    const html = mapTabScreen(
      { frame: false, mockPill: false },
      {
        scenario: "safe",
        practice: false,
        alert: { kind: "none-fresh", fresh: true, alertId: null, eventName: "", issuerLine: "" },
      },
    );
    const el = document.createElement("div");
    el.innerHTML = html;
    const credit = el.querySelector<HTMLAnchorElement>("[data-map-credit]")!;
    expect(credit.getAttribute("href")).toMatch(/^#\/about\?from=map\b/);
    expect(credit.getAttribute("href")).not.toContain("openstreetmap.org");
    expect(credit.getAttribute("target")).toBeNull();
    expect(text(credit)).toBe("© OpenStreetMap contributors");

    expect(appCss).toMatch(/\.map-legal\.route-credit\s*\{[^}]*left:\s*8px;[^}]*right:\s*auto;[^}]*justify-content:\s*flex-start;/);
    expect(appCss).toMatch(/\.route-credit\s+\.map-osm-attr\s*\{[^}]*min-height:\s*48px;/);
  });
});

describe("Finding 9: Details Spoken directions switch hides without local voices and works with a local voice", () => {
  it("CSS gives [hidden] precedence on .details-body .row", () => {
    expect(appCss).toMatch(/\.details-body\s+\.row\[hidden\]\s*\{\s*display:\s*none;\s*\}/);
  });

  it("hides the voice row when no localService voice exists and toggles stored preference when one exists", async () => {
    const origSpeech = (globalThis as { speechSynthesis?: unknown }).speechSynthesis;
    vi.stubGlobal("SpeechSynthesisUtterance", class {});
    const listeners = new Set<EventListener>();
    const speak = vi.fn();
    const cancel = vi.fn();
    let voices = [{ localService: false, name: "Cloud Voice", lang: "en-US" }];
    Object.defineProperty(globalThis, "speechSynthesis", {
      configurable: true,
      value: {
        getVoices: () => voices,
        speak,
        cancel,
        resume: vi.fn(),
        addEventListener: (_t: string, fn: EventListener) => listeners.add(fn),
        removeEventListener: (_t: string, fn: EventListener) => listeners.delete(fn),
      },
    });
    try {
      const noLocal = await renderAt("#/details");
      expect(noLocal.root.querySelector<HTMLElement>("[data-voice-row]")!.hidden).toBe(true);
      expect(noLocal.root.querySelector<HTMLElement>("[data-voice-toggle]")!.hidden).toBe(true);
      noLocal.app.destroy();
      expect(listeners.size).toBe(0);
      document.body.innerHTML = "";

      voices = [{ localService: true, name: "Local Voice", lang: "en-US" }];
      const withLocal = await renderAt("#/details");
      const row = withLocal.root.querySelector<HTMLElement>("[data-voice-row]")!;
      const toggle = withLocal.root.querySelector<HTMLButtonElement>("[data-voice-toggle]")!;
      expect(row.hidden).toBe(false);
      expect(toggle.hidden).toBe(false);
      expect(toggle.getAttribute("aria-checked")).toBe("false");
      toggle.click();
      expect(speak).toHaveBeenCalledOnce();
      expect(localStorage.getItem("evacup.nav.voice.v1")).toBe("1");
      expect(toggle.getAttribute("aria-checked")).toBe("true");
      expect(toggle.classList.contains("off")).toBe(false);
      cancel.mockClear();
      toggle.click();
      expect(cancel).toHaveBeenCalledOnce();
      expect(localStorage.getItem("evacup.nav.voice.v1")).toBe("0");
      expect(toggle.getAttribute("aria-checked")).toBe("false");
      expect(toggle.classList.contains("off")).toBe(true);
      withLocal.app.destroy();
      expect(listeners.size).toBe(0);
    } finally {
      vi.unstubAllGlobals();
      if (origSpeech === undefined) delete (globalThis as { speechSynthesis?: unknown }).speechSynthesis;
      else Object.defineProperty(globalThis, "speechSynthesis", { configurable: true, value: origSpeech });
    }
  });
});

describe("Finding 10: Step-3 checkbox row 48px and disabled Go there dashed grey outline", () => {
  it("CSS sets min-height: 48px on .risk-check and dashed grey outline on .risk-next[aria-disabled='true']", () => {
    expect(appCss).toMatch(/\.risk-check\s*\{[^}]*min-height:\s*48px;/);
    expect(appCss).toMatch(/\.risk-next\[aria-disabled="true"\]\s*\{[^}]*border-style:\s*dashed;[^}]*border-color:\s*#8fa3ae;/);
  });
});

describe("Finding 11: listPoints recomputes custom points' inZone live", () => {
  it("recomputes a stale inZone: false custom point inside the hazard zone to true, and leaves unlocated points undefined", async () => {
    const store = memoryStore();
    store.set(
      "evacup.points.custom.v1",
      JSON.stringify([
        {
          id: "custom-stale-in",
          name: "Stale beach spot",
          kind: "custom",
          inZone: false,
          detail: "Your point.",
          location: [-123.959, 45.982], // inside synthetic-local-strip
        },
        {
          id: "custom-stale-out",
          name: "Stale hill spot",
          kind: "custom",
          inZone: true,
          detail: "Your point.",
          location: [-123.95, 45.982], // outside hazard zone
        },
        {
          id: "custom-unlocated",
          name: "No coords spot",
          kind: "custom",
          inZone: false,
          detail: "Your point.",
        },
      ]),
    );
    const core = makeSampleCoreAdapter(store);
    const pts = await core.listPoints();
    expect(pts.find((p) => p.id === "custom-stale-in")?.inZone).toBe(true);
    expect(pts.find((p) => p.id === "custom-stale-out")?.inZone).toBe(false);
    const unlocated = pts.find((p) => p.id === "custom-unlocated")!;
    expect(unlocated.inZone).toBeUndefined();
    expect(pointTagsHtml(unlocated)).not.toContain("hazard");
    expect(pointCardHtml(unlocated, "")).not.toContain("data-point-hazard");
  });
});

describe("Finding 12: DOGAMI source line appears exactly once on DOGAMI official point cards and never on non-DOGAMI points", () => {
  it("synthetic/unknown-source official card renders no DOGAMI source line", async () => {
    const core = makeSampleCoreAdapter();
    const pts = await core.listPoints();
    const off = pts.find((p) => p.kind === "official")!;
    const source = t("dogamiSourceLine");
    expect(off.detail).not.toContain(source);
    const el = document.createElement("div");
    el.innerHTML = pointCardHtml(off, "0.2 mi east", { canGo: true });
    const card = el.querySelector<HTMLElement>("[data-map-point-card]")!;
    expect(card.textContent ?? "").not.toContain(source);
    expect(card.querySelector(".point-card-source")).toBeNull();
    expect(card.getAttribute("aria-label") ?? "").not.toContain(source);
  });

  it("DOGAMI official points show the DOGAMI line in Points rows, once on the map card (visible + aria-label), and never on custom points", async () => {
    const files: Record<string, Uint8Array> = {};
    for (const name of ["zones.json", "graph.json"]) {
      files[name] = new Uint8Array(readFileSync(path.join(samplePackDir, name)));
    }
    const manifest = JSON.parse(readFileSync(path.join(samplePackDir, "manifest.json"), "utf8")) as {
      sources: Array<Record<string, unknown>>;
      files: Array<{ path: string; bytes: number; sha256: string }>;
      [key: string]: unknown;
    };
    manifest.sources = [
      manifest.sources[0]!,
      { ...manifest.sources[0], id: "dogami-o-13-19", disclaimerSet: "dogami-or" },
    ];
    const safePoints = JSON.parse(readFileSync(path.join(samplePackDir, "safe-points.json"), "utf8")) as Array<Record<string, unknown>>;
    for (const pt of safePoints) pt.sourceId = "dogami-o-13-19";
    const spBytes = new TextEncoder().encode(JSON.stringify(safePoints));
    files["safe-points.json"] = spBytes;
    const spEntry = manifest.files.find((f) => f.path === "safe-points.json");
    if (spEntry) {
      spEntry.bytes = spBytes.byteLength;
      spEntry.sha256 = createHash("sha256").update(spBytes).digest("hex");
    }
    files["manifest.json"] = new TextEncoder().encode(JSON.stringify(manifest));
    const attr = JSON.parse(readFileSync(path.join(samplePackDir, "attribution.json"), "utf8")) as Record<string, unknown>;
    delete attr.syntheticNote;
    files["attribution.json"] = new TextEncoder().encode(JSON.stringify(attr));

    const core = createCoreAdapter({
      pack: memoryPackSource(files),
      alerts: {
        warningXml: readFileSync(path.join(alertsDir, "warning.xml"), "utf8"),
        advisoryXml: readFileSync(path.join(alertsDir, "advisory.xml"), "utf8"),
        exerciseXml: readFileSync(path.join(alertsDir, "exercise.xml"), "utf8"),
        flashFloodXml: readFileSync(path.join(alertsDir, "flash-flood-warning.xml"), "utf8"),
      },
      pmtilesUrl: "/packs/seaside-sample/basemap.pmtiles",
      store: memoryStore(),
      allowUnsigned: true,
    });
    const addedCustom = await core.addCustomPoint({ name: "Hilltop meeting spot", location: [-123.95, 45.982] });
    const pts = await core.listPoints();
    const off = pts.find((p) => p.kind === "official")!;
    const cust = pts.find((p) => p.id === addedCustom.id)!;
    const source = t("dogamiSourceLine");

    // Official DOGAMI point detail and Points list row contain the DOGAMI line.
    expect(off.detail).toContain(source);
    const pointsHost = document.createElement("div");
    pointsHost.innerHTML = pointsScreen(pts, { frame: false, mockPill: false });
    const offRow = pointsHost.querySelector<HTMLElement>(`[data-point-row="${off.id}"]`)!;
    expect(text(offRow)).toContain(source);

    // Official DOGAMI map point card shows the DOGAMI line once in visible text and once in aria-label.
    const cardHost = document.createElement("div");
    cardHost.innerHTML = pointCardHtml(off, "0.2 mi east", { canGo: true });
    const card = cardHost.querySelector<HTMLElement>("[data-map-point-card]")!;
    expect((card.textContent ?? "").split(source).length - 1).toBe(1);
    expect(text(card.querySelector(".point-card-detail"))).toBe(`${t("officialSafePoint")}.`);
    expect(text(card.querySelector(".point-card-source"))).toBe(source);
    const aria = card.getAttribute("aria-label") ?? "";
    expect(aria.split(source).length - 1).toBe(1);

    // Custom point never shows the DOGAMI line in Points list or map point card.
    const custRow = pointsHost.querySelector<HTMLElement>(`[data-point-row="${cust.id}"]`)!;
    expect(text(custRow)).not.toContain(source);
    const custHost = document.createElement("div");
    custHost.innerHTML = pointCardHtml(cust, "0.3 mi east", { canGo: true });
    const custCard = custHost.querySelector<HTMLElement>("[data-map-point-card]")!;
    expect(custCard.textContent ?? "").not.toContain(source);
    expect(custCard.querySelector(".point-card-source")).toBeNull();
    expect(custCard.getAttribute("aria-label") ?? "").not.toContain(source);
  });
});

describe("Finding 13: POI card open/close syncs data-card-open", () => {
  it("showPoiCard sets data-card-open=1 and closing clears it to 0", () => {
    const host = document.createElement("div");
    host.className = "tab-map";
    host.dataset.cardOpen = "0";
    document.body.appendChild(host);
    const card = showPoiCard(host, { name: "Seaside Hospital", kind: "hospital", inHazard: true });
    expect(host.dataset.cardOpen).toBe("1");
    card.querySelector<HTMLButtonElement>("[data-poi-close]")!.click();
    expect(host.querySelector("[data-poi-card]")).toBeNull();
    expect(host.dataset.cardOpen).toBe("0");

    showPoiCard(host, { name: "Seaside Fire", kind: "fire_station", inHazard: false });
    expect(host.dataset.cardOpen).toBe("1");
    closePoiCard(host);
    expect(host.dataset.cardOpen).toBe("0");
  });
});

it("keeps the DOGAMI attribution and POI disclaimer visible at 14px or larger across point-card layouts", () => {
  const sourceRules = [...appCss.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter(([, selector]) => /\.(?:point-card-source|poi-card-source)\b/.test(selector!));
  const fontSizes = [];
  for (const [, , declarations] of sourceRules) {
    expect(declarations).not.toMatch(/\b(?:display\s*:\s*none|visibility\s*:\s*(?:hidden|collapse))\b/);
    for (const [, fontSize] of declarations!.matchAll(/\bfont-size\s*:\s*([^;]+)/g)) fontSizes.push(fontSize);
  }
  expect(appCss).toMatch(/(?:^|\n)\.poi-card-source\s*\{[^}]*font-size:\s*\d+px;/);
  for (const size of fontSizes) {
    expect(size).toMatch(/^\d+px$/);
    expect(parseFloat(size!)).toBeGreaterThanOrEqual(14);
  }
});

describe("Finding 14: start-screen Back resets destination/passed; chooser from start forces test banner", () => {
  it("clicking Back on start screen clears chosen and passed state", async () => {
    setChosenId(custom.id);
    markPassed(custom.id);
    const { root, app } = await renderAt("#/start");
    const back = root.querySelector<HTMLAnchorElement>("a.back")!;
    expect(back.hasAttribute("data-reset-dest")).toBe(true);
    back.click();
    expect(getChosenId()).toBeNull();
    expect(isPassed(custom.id)).toBe(false);
    await vi.waitFor(() => expect(root.querySelector(".tab-bar")).toBeTruthy());
    app.destroy();
  });

  it("chooser opened from start screen forces test-build banner on even when hidden by switch", async () => {
    vi.stubEnv("VITE_ALLOW_HIDE_TEST_NOTICE", "1");
    localStorage.setItem(testNotice.TEST_NOTICE_PREF_KEY, "0");
    const fromStart = await renderAt("#/choose?from=start");
    expect(fromStart.root.querySelector("[data-test-banner]")).toBeTruthy();
    fromStart.app.destroy();
    document.body.innerHTML = "";

    const fromNav = await renderAt("#/choose?from=nav");
    expect(fromNav.root.querySelector("[data-test-banner]")).toBeNull();
    fromNav.app.destroy();
  });
});

describe("Finding 15: cleanup (details hazard amber/svg, dialog history, 14px POI source, strict outsideHazard)", () => {
  it("(a) & (d): CSS styles .details-body .details-dest-hazard amber, warning svg flex: none, and small-phone .poi-card-source 14px", () => {
    expect(appCss).toMatch(/\.details-body\s+\.details-dest-hazard\s*\{[^}]*color:\s*#7a4e00;/);
    expect(appCss).toMatch(/\.dir-dest-hazard\s+svg,\s*\.details-dest-hazard\s+svg\s*\{\s*flex:\s*none;\s*\}/);
    expect(appCss).toMatch(/\.poi-card:not\(\.map-point-card\)\s+\.poi-card-source\s*\{\s*font-size:\s*14px;/);
  });

  it("(c): confirming a risk or alert dialog cleans up its dummy history entry and onAlert collapse pushes only once", async () => {
    const root = document.createElement("div");
    root.innerHTML = '<div class="phone"><button id="b">b</button></div>';
    document.body.appendChild(root);

    const pushSpy = vi.spyOn(history, "pushState");
    const replaceSpy = vi.spyOn(history, "replaceState");
    const backSpy = vi.spyOn(history, "back");

    let committed = 0;
    confirmPick(root, hazardCustom, { alertActive: false, nearestId: official.id }, () => committed++);
    expect(pushSpy).toHaveBeenCalledTimes(1);
    // Collapsing mid-check to alert hazard confirm replaces state rather than pushing a second entry.
    document.dispatchEvent(new Event(ALERT_START_EVENT));
    expect(pushSpy).toHaveBeenCalledTimes(1);
    expect(replaceSpy).toHaveBeenCalledWith({ evacupHazardConfirm: true }, "");
    // Confirming clears the dummy state marker and pops the dummy entry when commit doesn't navigate.
    let popped = historyPop();
    root.querySelector<HTMLButtonElement>("[data-hazard-anyway]")!.click();
    expect(committed).toBe(1);
    expect((history.state as { evacupHazardConfirm?: boolean; evacupRiskCheck?: boolean } | null)?.evacupHazardConfirm).toBeUndefined();
    expect((history.state as { evacupHazardConfirm?: boolean; evacupRiskCheck?: boolean } | null)?.evacupRiskCheck).toBeUndefined();
    expect(backSpy).toHaveBeenCalledTimes(1);
    await popped;

    // Direct chooseWithConfirm also replaces dummy state and pops on confirm.
    pushSpy.mockClear();
    backSpy.mockClear();
    chooseWithConfirm(root, hazardCustom, true, () => committed++);
    expect(pushSpy).toHaveBeenCalledTimes(1);
    popped = historyPop();
    root.querySelector<HTMLButtonElement>("[data-hazard-anyway]")!.click();
    expect(committed).toBe(2);
    expect((history.state as { evacupHazardConfirm?: boolean } | null)?.evacupHazardConfirm).toBeUndefined();
    expect(backSpy).toHaveBeenCalledTimes(1);
    await popped;
  });

  it("(e): zoneGeometryUnion includes tsunami zones unless outsideHazard === true", () => {
    const sq = (x: number) => ({
      type: "Polygon" as const,
      coordinates: [[[x, 0], [x + 1, 0], [x + 1, 1], [x, 1], [x, 0]]],
    });
    const union = zoneGeometryUnion([
      { id: "a", sourceId: "s", hazard: "tsunami", geometry: sq(0) },
      { id: "b", sourceId: "s", hazard: "tsunami", outsideHazard: false, geometry: sq(2) },
      { id: "c", sourceId: "s", hazard: "tsunami", outsideHazard: true, geometry: sq(4) },
      { id: "d", sourceId: "s", hazard: "flood", geometry: sq(6) },
    ] as never);
    expect(union?.type).toBe("MultiPolygon");
    expect((union as unknown as { coordinates: unknown[] }).coordinates).toHaveLength(2);
  });
});

describe("destination dialog lifecycle", () => {
  it("disposes an open dialog on screen replacement and preserves the new URL", async () => {
    const { root, app } = await renderAt("#/choose?from=start");
    const previousState = { screen: "chooser" };
    history.replaceState(previousState, "");
    const back = vi.spyOn(history, "back");
    try {
      root.querySelector<HTMLButtonElement>(`[data-choose-id="${custom.id}"]`)!.click();
      expect(root.querySelector("[data-risk-scrim]")).toBeTruthy();
      history.replaceState(history.state, "", "#/more");
      await app.render();
      expect(root.querySelector("[data-risk-scrim]")).toBeNull();
      expect(location.hash).toBe("#/more");
      expect(history.state).toEqual(previousState);
      expect(back).not.toHaveBeenCalled();
      expect(getChosenId()).toBeNull();
      expect(isPassed(custom.id)).toBe(false);
    } finally {
      app.destroy();
    }
  });

  it.each([
    { kind: "risk", scenario: "", collapse: false },
    { kind: "hazard", scenario: "&scenario=go-now", collapse: false },
    { kind: "risk collapsed to hazard", scenario: "", collapse: true },
  ])("disposes the $kind dialog before rerender and on destroy", async ({ scenario, collapse }) => {
    const hash = `#/choose?from=start${scenario}`;
    const { root, app } = await renderAt(hash);
    const scrimSelector = "[data-risk-scrim], [data-hazard-scrim]";
    const previousState = { screen: "chooser" };
    history.replaceState(previousState, "");
    const add = vi.spyOn(EventTarget.prototype, "addEventListener");
    const remove = vi.spyOn(EventTarget.prototype, "removeEventListener");
    const windowAdd = vi.spyOn(window as Window, "addEventListener");
    const windowRemove = vi.spyOn(window as Window, "removeEventListener");
    try {
      for (const action of ["rerender", "destroy"] as const) {
        add.mockClear();
        remove.mockClear();
        windowAdd.mockClear();
        windowRemove.mockClear();
        root.querySelector<HTMLButtonElement>(`[data-choose-id="${hazardCustom.id}"]`)!.click();
        if (collapse) document.dispatchEvent(new Event(ALERT_START_EVENT));
        const scrim = root.querySelector(scrimSelector)!;
        const proceed = scrim.querySelector<HTMLButtonElement>("[data-risk-next], [data-hazard-anyway]")!;
        const tab = () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }));
        expect(tab()).toBe(false);

        const dialogListeners = add.mock.calls.flatMap((args, i) => {
          const target = add.mock.contexts[i];
          const dialogElement = target instanceof Element && target.closest(scrimSelector);
          const documentListener = target === document && ["keydown", ALERT_START_EVENT].includes(args[0]);
          return dialogElement || documentListener ? [{ target, args }] : [];
        });
        expect(dialogListeners.map(({ args }) => args[0])).toEqual(expect.arrayContaining(["keydown", "click"]));
        const popListeners = windowAdd.mock.calls.filter(([event]) => event === "popstate");
        expect(popListeners).toHaveLength(collapse ? 2 : 1);
        const pop = historyPop();
        if (action === "rerender") await app.render();
        else app.destroy();
        expect((await pop).state).toEqual(previousState);
        expect(history.state).toEqual(previousState);
        expect(location.hash).toBe(hash);
        expect(root.querySelector(scrimSelector)).toBeNull();
        for (const { target, args } of dialogListeners) {
          expect(remove.mock.calls.some((removed, i) => remove.mock.contexts[i] === target &&
            removed[0] === args[0] && removed[1] === args[1] && removed[2] === args[2],
          )).toBe(true);
        }
        for (const args of popListeners) expect(windowRemove).toHaveBeenCalledWith(...args);
        expect(tab()).toBe(true);
        proceed.click();
        document.dispatchEvent(new Event(ALERT_START_EVENT));
        expect(getChosenId()).toBeNull();
        expect(isPassed(hazardCustom.id)).toBe(false);
      }
    } finally {
      app.destroy();
    }
  });
});
