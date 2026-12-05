import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createApp } from "../src/app";
import { createMockAdapter } from "../src/adapter/mockAdapter";
import { createCoreAdapter, zoneGeometryUnion } from "../src/adapter/coreAdapter";
import { memoryPackSource } from "../src/adapter/packSource";
import { memoryStore } from "../src/adapter/storage";
import { MOCK_POINTS } from "../src/adapter/mockData";
import { goNowStartScreen } from "../src/tabs/startScreen";
import { buildAlertState, isOfficialAlert, isTsunamiAlert } from "../src/tabs/alertState";
import { getChosenId, isPassed, markPassed, setChooseDestinationFlag, setChosenId } from "../src/tabs/destination";
import { ALERT_START_EVENT, chooseWithConfirm, confirmPick, pointTagsHtml } from "../src/tabs/destinationUi";
import { pointCardHtml } from "../src/map/pointCard";
import { closePoiCard, showPoiCard } from "../src/map/poiDetail";
import { mapTabScreen } from "../src/tabs/mapTab";
import { pointsScreen } from "../src/screens/other";
import { t } from "../src/i18n/en";
import * as testNotice from "../src/tabs/testNotice";

const here = path.dirname(fileURLToPath(import.meta.url));
const appCss = readFileSync(path.resolve(here, "../src/app.css"), "utf8");
const samplePackDir = path.resolve(here, "../public/packs/seaside-sample");
const alertsDir = path.resolve(here, "../public/packs/alerts");

const tick = () => new Promise((r) => setTimeout(r, 0));
const text = (el: Element | null) => (el?.textContent ?? "").replace(/\s+/g, " ").trim();

const official = MOCK_POINTS.find((p) => p.kind === "official")!;
const custom = MOCK_POINTS.find((p) => p.id === "custom-wahanna")!;
const hazardCustom = MOCK_POINTS.find((p) => p.id === "custom-avenue-u")!;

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
  vi.unstubAllEnvs();
  setChooseDestinationFlag(null);
});

describe("Finding 1: start screen never says 'to high ground' for a custom destination", () => {
  it("custom destination uses 'To {point name}' and 'My point · Not official', with no 'high ground' in CTA or destination block", async () => {
    setChosenId(custom.id);
    const { root, app } = await renderAt("#/start");
    const ctaText = text(root.querySelector("a.start-go"));
    const destText = text(root.querySelector("[data-start-dest]"));
    expect(ctaText).not.toMatch(/high ground/i);
    expect(ctaText).toContain(`To ${custom.name}`);
    expect(destText).not.toMatch(/high ground/i);
    expect(destText).toContain("My point · Not official");
    app.destroy();
  });

  it("official destination (and default nearest) still says 'to high ground' on the start screen", async () => {
    const def = await renderAt("#/start");
    expect(text(def.root.querySelector("a.start-go"))).toContain("to high ground");
    def.app.destroy();
    document.body.innerHTML = "";

    setChosenId(official.id);
    const off = await renderAt("#/start");
    expect(text(off.root.querySelector("a.start-go"))).toContain("to high ground");
    off.app.destroy();
  });
});

describe("Finding 3: Advisory/Watch start screen follows Lawyer 3:17 ruling verbatim", () => {
  it("renders only eventName kicker, issuer headline <h1>, and 'Follow official instructions.' with no Strong earthquake or GO NOW headline", () => {
    const html = goNowStartScreen(
      { frame: false, mockPill: false },
      {
        alert: {
          kind: "advisory",
          fresh: true,
          alertId: "stay:1",
          eventName: "Tsunami Advisory",
          issuerLine: "NTWC · As of 12:18 PM PT",
          official: {
            sourceLabel: "NTWC:",
            asOfText: "As of 12:18 PM PT",
            practice: false,
            event: "Tsunami Advisory",
            headline: "Tsunami Advisory issued for Oregon coast",
          },
          tsunami: true,
        },
        scenario: "stay",
        practice: false,
        backHref: "#/home?scenario=stay",
      },
    );
    const el = document.createElement("div");
    el.innerHTML = html;
    expect(text(el.querySelector("[data-start-kicker]"))).toBe("Tsunami Advisory");
    expect(text(el.querySelector("h1"))).toBe("Tsunami Advisory issued for Oregon coast");
    expect(text(el.querySelector("[data-start-shaking]"))).toBe("Follow official instructions.");
    expect(el.textContent).not.toContain("Strong earthquake?");
    expect(el.querySelector(".start-headline")).toBeNull();
    expect(el.querySelector("[data-start-status]")).toBeNull();
    expect(el.querySelector(".start-rows")).toBeNull();
  });

  it("falls back to issuerLine when official.headline is absent, and forces test-build banner on", async () => {
    vi.stubEnv("VITE_ALLOW_HIDE_TEST_NOTICE", "1");
    localStorage.setItem(testNotice.TEST_NOTICE_PREF_KEY, "0");
    const { root, app } = await renderAt("#/start?scenario=stay");
    expect(root.querySelector("[data-test-banner]")).toBeTruthy();
    expect(root.querySelector(".start-title")).toBeNull();
    expect(root.querySelector(".start-headline")).toBeNull();
    expect(text(root.querySelector("[data-start-shaking]"))).toBe("Follow official instructions.");
    expect(text(root.querySelector("h1")).length).toBeGreaterThan(0);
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
    flood.app.destroy();
    document.body.innerHTML = "";

    const adv = await renderAt("#/choose?from=start&scenario=stay");
    adv.root.querySelector<HTMLElement>(`[data-choose-id="${hazardCustom.id}"]`)!.click();
    expect(adv.root.querySelector("[data-risk-scrim]")).toBeNull();
    expect(adv.root.querySelector("[data-hazard-scrim]")).toBeTruthy();
    adv.app.destroy();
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
    const listeners = new Set<EventListener>();
    let voices: Array<{ localService: boolean; name: string }> = [{ localService: false, name: "Cloud Voice" }];
    Object.defineProperty(globalThis, "speechSynthesis", {
      configurable: true,
      value: {
        getVoices: () => voices,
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

      voices = [{ localService: true, name: "Local Voice" }];
      const withLocal = await renderAt("#/details");
      const row = withLocal.root.querySelector<HTMLElement>("[data-voice-row]")!;
      const toggle = withLocal.root.querySelector<HTMLButtonElement>("[data-voice-toggle]")!;
      expect(row.hidden).toBe(false);
      expect(toggle.hidden).toBe(false);
      expect(toggle.getAttribute("aria-checked")).toBe("false");
      toggle.click();
      expect(localStorage.getItem("evacup.nav.voice.v1")).toBe("1");
      expect(toggle.getAttribute("aria-checked")).toBe("true");
      expect(toggle.classList.contains("off")).toBe(false);
      toggle.click();
      expect(localStorage.getItem("evacup.nav.voice.v1")).toBe("0");
      expect(toggle.getAttribute("aria-checked")).toBe("false");
      expect(toggle.classList.contains("off")).toBe(true);
      withLocal.app.destroy();
      expect(listeners.size).toBe(0);
    } finally {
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

describe("Finding 12: DOGAMI source line appears exactly once on official point cards", () => {
  it("official card renders the DOGAMI line once in .point-card-source and includes it once in aria-label", async () => {
    const core = makeSampleCoreAdapter();
    const pts = await core.listPoints();
    const off = pts.find((p) => p.kind === "official")!;
    const source = t("dogamiSourceLine");
    expect(off.detail).not.toContain(source);
    const el = document.createElement("div");
    el.innerHTML = pointCardHtml(off, "0.2 mi east", { canGo: true });
    const card = el.querySelector<HTMLElement>("[data-map-point-card]")!;
    const renderedCount = (card.textContent ?? "").split(source).length - 1;
    expect(renderedCount).toBe(1);
    expect(text(card.querySelector(".point-card-source"))).toBe(source);
    const aria = card.getAttribute("aria-label") ?? "";
    expect(aria.split(source).length - 1).toBe(1);
  });

  it("non-synthetic official points show the DOGAMI line in Points rows, once on the map card (visible + aria-label), and never on custom points", async () => {
    const files: Record<string, Uint8Array> = {};
    for (const name of ["manifest.json", "zones.json", "safe-points.json", "graph.json"]) {
      files[name] = new Uint8Array(readFileSync(path.join(samplePackDir, name)));
    }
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

    // Official point detail and Points list row contain the DOGAMI line.
    expect(off.detail).toContain(source);
    const pointsHost = document.createElement("div");
    pointsHost.innerHTML = pointsScreen(pts, { frame: false, mockPill: false });
    const offRow = pointsHost.querySelector<HTMLElement>(`[data-point-row="${off.id}"]`)!;
    expect(text(offRow)).toContain(source);

    // Official map point card shows the DOGAMI line once in visible text and once in aria-label.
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

  it("(c): confirming a risk or alert dialog cleans up its dummy history entry and onAlert collapse pushes only once", () => {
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
    root.querySelector<HTMLButtonElement>("[data-hazard-anyway]")!.click();
    expect(committed).toBe(1);
    expect((history.state as { evacupHazardConfirm?: boolean; evacupRiskCheck?: boolean } | null)?.evacupHazardConfirm).toBeUndefined();
    expect((history.state as { evacupHazardConfirm?: boolean; evacupRiskCheck?: boolean } | null)?.evacupRiskCheck).toBeUndefined();
    expect(backSpy).toHaveBeenCalledTimes(1);

    // Direct chooseWithConfirm also replaces dummy state and pops on confirm.
    pushSpy.mockClear();
    backSpy.mockClear();
    chooseWithConfirm(root, hazardCustom, true, () => committed++);
    expect(pushSpy).toHaveBeenCalledTimes(1);
    root.querySelector<HTMLButtonElement>("[data-hazard-anyway]")!.click();
    expect(committed).toBe(2);
    expect((history.state as { evacupHazardConfirm?: boolean } | null)?.evacupHazardConfirm).toBeUndefined();
    expect(backSpy).toHaveBeenCalledTimes(1);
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
