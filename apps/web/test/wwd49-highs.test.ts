import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadAlertFixtures } from "../src/adapter/browserPack";
import { createApp, type AppHandle } from "../src/app";
import { aboutBackHref, aboutHref, parseRoute } from "../src/router";
import { AREA_STORAGE_KEY } from "../src/area/areaState";
import { scenarioQuery } from "../src/tabs/shellChrome";
import { navHref } from "../src/ui/html";
import { course, fixtureAdapter, packId } from "./area-test-pack";
import { geoStub } from "./area-geo-stub";

vi.mock("../src/ui/map", () => ({
  mountMap: async () => ({ destroy() {}, setVisibility() {} }),
}));

let root: HTMLElement;
let app: AppHandle | undefined;

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  localStorage.setItem(AREA_STORAGE_KEY, JSON.stringify({
    packId, kind: "town", id: "4165950", name: "Seaside", source: "chosen",
  }));
  root = document.createElement("div");
  document.body.replaceChildren(root);
});

afterEach(() => {
  app?.destroy();
  app = undefined;
  history.replaceState(null, "", "/");
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function open(url: string) {
  history.replaceState(null, "", url);
  app ??= createApp(root, fixtureAdapter(), { desktopMinWidth: 10_000 });
  await app.render();
}

describe("H1 alert scenarios", () => {
  it.each(["/?scenario=go-now#/home", "/#/home?scenario=go-now"])(
    "keeps the unavailable feed state in production at %s", async (url) => {
      vi.stubEnv("MODE", "production");
      vi.stubEnv("VITE_TEST_TOOLS", "0");
      await open(url);
      expect(parseRoute(location.hash, location.search).scenario).toBe("safe");
      expect(root.querySelector("[data-home-status=stale]")).not.toBeNull();
      expect(root.querySelector("[data-warning-kicker], [data-gonow-bar=warning]")).toBeNull();
      expect(root.querySelector("[data-tab=map]")?.getAttribute("href")).toBe("#/map");
    },
  );

  it("honors the page and hash queries with test tools enabled", async () => {
    vi.stubEnv("MODE", "production");
    vi.stubEnv("VITE_TEST_TOOLS", "1");
    for (const url of ["/?scenario=go-now#/home", "/#/home?scenario=go-now"]) {
      await open(url);
      expect(root.querySelector("[data-warning-kicker]")).not.toBeNull();
      expect(root.querySelector("[data-tab=map]")?.getAttribute("href")).toBe("#/map?scenario=go-now");
      expect(root.querySelector("[data-test-banner]")).not.toBeNull();
    }
  });

  it("does not load fixture files in production", async () => {
    vi.stubEnv("MODE", "production");
    vi.stubEnv("VITE_TEST_TOOLS", "0");
    const fetchFixture = vi.fn<typeof fetch>(async () => new Response(""));
    await loadAlertFixtures(fetchFixture);
    expect(fetchFixture).not.toHaveBeenCalled();
  });

  it("returns unavailable alert data even when the production adapter is called with fixture scenarios", async () => {
    vi.stubEnv("MODE", "production");
    vi.stubEnv("VITE_TEST_TOOLS", "0");
    const core = fixtureAdapter();
    for (const scenario of ["go", "go-now", "stay", "flash-flood", "distant"] as const) {
      expect((await core.getDecision(scenario, { practice: true })).level).toBe("no-data");
      const detail = await core.getAlertDetail(scenario);
      expect(detail).toMatchObject({ headingLevel: "no-data", feedStale: true });
      expect(detail.officialAlert).toBeUndefined();
    }
  });

  it("omits scenario parameters from production navigation and About links", () => {
    vi.stubEnv("MODE", "production");
    vi.stubEnv("VITE_TEST_TOOLS", "0");
    expect(scenarioQuery("go-now", true, { from: "nav", scenario: "stay" })).toBe("?practice=1&from=nav");
    expect(navHref("go-now", true)).toBe("#/nav?practice=1");
    expect(aboutHref("nav", { scenario: "go-now", desktop: true })).toBe("#/about?from=nav&desktop=1");
    const about = parseRoute("#/about?from=nav&desktop=1");
    expect(aboutBackHref({ ...about, scenario: "go-now" })).toBe("#/nav?desktop=1");
  });
});

describe("H3 spoken navigation", () => {
  const localVoice = { name: "On-device voice", localService: true };
  const cloudVoice = { name: "Cloud voice", localService: false };

  function mockSpeech(voices = [cloudVoice, localVoice]) {
    class Utterance {
      voice: SpeechSynthesisVoice | null = null;
      constructor(readonly text: string) {}
    }
    const synth = Object.assign(new EventTarget(), {
      getVoices: () => voices,
      speak: vi.fn<(utterance: Utterance) => void>(),
      cancel: vi.fn(),
    });
    vi.stubGlobal("speechSynthesis", synth);
    vi.stubGlobal("SpeechSynthesisUtterance", Utterance);
    return synth;
  }

  function fix(step: number, distance: number) {
    const [lon, lat] = course[0]!;
    root.querySelector(".route-view")!.dispatchEvent(new CustomEvent("evacup:nav-fix", {
      detail: { lon, lat, accuracyM: 5, currentStepIndex: step, distanceToManeuverM: distance, alongRouteDistanceM: 0 },
    }));
  }

  function toggle() {
    return root.querySelector<HTMLButtonElement>("[data-voice-toggle]")!;
  }

  it("speaks each new displayed step with a local voice and cancels when turned off or destroyed", async () => {
    const speech = mockSpeech();
    geoStub("granted", course[0]);
    await open("/#/nav");
    fix(1, 80);
    expect(speech.speak).not.toHaveBeenCalled();

    await open("/#/details");
    toggle().click();
    await open("/#/nav");
    expect(speech.speak).not.toHaveBeenCalled();
    fix(1, 80);
    expect(speech.speak).toHaveBeenCalledTimes(1);
    expect(speech.speak.mock.calls[0]?.[0].text).toBe(root.querySelector("[data-nav-live]")?.textContent);
    expect(speech.speak.mock.calls[0]?.[0].voice).toBe(localVoice);

    fix(1, 70);
    expect(speech.speak).toHaveBeenCalledTimes(1);
    await app?.render();
    fix(1, 60);
    expect(speech.speak).toHaveBeenCalledTimes(1);
    fix(2, 50);
    expect(speech.speak).toHaveBeenCalledTimes(2);
    expect(speech.speak.mock.calls[1]?.[0].text).toBe(root.querySelector("[data-nav-live]")?.textContent);
    expect(speech.speak.mock.calls[1]?.[0].voice).toBe(localVoice);

    await open("/#/details");
    speech.cancel.mockClear();
    toggle().click();
    expect(speech.cancel).toHaveBeenCalled();
    await open("/#/nav");
    fix(3, 50);
    expect(speech.speak).toHaveBeenCalledTimes(2);

    await open("/#/details");
    toggle().click();
    await open("/#/nav");
    fix(3, 50);
    expect(speech.speak).toHaveBeenCalledTimes(3);
    speech.cancel.mockClear();
    app?.destroy();
    app = undefined;
    expect(speech.cancel).toHaveBeenCalled();
  });

  it("speaks on the first watched fix and cancels when Stop directions is confirmed", async () => {
    const speech = mockSpeech();
    const geo = geoStub("granted", course[0]);
    localStorage.setItem("evacup.nav.voice.v1", "1");
    await open("/#/nav");
    expect(speech.speak).not.toHaveBeenCalled();
    geo.stream(course[0]!);
    expect(speech.speak).toHaveBeenCalledTimes(1);
    expect(speech.speak.mock.calls[0]?.[0].text).toBe(root.querySelector("[data-nav-live]")?.textContent);

    await open("/#/details");
    speech.cancel.mockClear();
    root.querySelector<HTMLButtonElement>("[data-stop-open]")!.click();
    root.querySelector<HTMLButtonElement>("[data-stop-confirm]")!.click();
    expect(speech.cancel).toHaveBeenCalledOnce();
    expect(geo.liveWatches()).toBe(0);
    await vi.waitFor(() => expect(root.querySelector('[data-tab="map"][aria-current="page"]')).not.toBeNull());
  });

  it("hides the switch and stays silent with only a cloud voice, even with a stored preference", async () => {
    const speech = mockSpeech([cloudVoice]);
    geoStub("granted", course[0]);
    localStorage.setItem("evacup.nav.voice.v1", "1");
    await open("/#/details");
    expect(root.querySelector<HTMLElement>("[data-voice-row]")?.hidden).toBe(true);
    expect(toggle().hidden).toBe(true);
    toggle().click();
    await open("/#/nav");
    fix(1, 50);
    expect(speech.speak).not.toHaveBeenCalled();
  });

  it("keeps the switch hidden when speech synthesis is unavailable", async () => {
    vi.stubGlobal("speechSynthesis", undefined);
    await open("/#/details");
    expect(root.querySelector<HTMLElement>("[data-voice-row]")?.hidden).toBe(true);
    expect(toggle().hidden).toBe(true);
  });
});
