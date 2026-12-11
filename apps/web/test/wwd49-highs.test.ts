import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadAlertFixtures } from "../src/adapter/browserPack";
import { createApp, type AppHandle } from "../src/app";
import { aboutBackHref, aboutHref, parseRoute } from "../src/router";
import { AREA_STORAGE_KEY } from "../src/area/areaState";
import { scenarioQuery } from "../src/tabs/shellChrome";
import { navHref } from "../src/ui/html";
import { createSpokenDirections } from "../src/nav/liveNav";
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
  vi.useRealTimers();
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

  function mockSpeech(voices = [cloudVoice, localVoice], outcomes: ("drop" | "error" | "delay-start")[] = []) {
    class Utterance {
      voice: SpeechSynthesisVoice | null = null;
      onstart: (() => void) | null = null;
      onend: (() => void) | null = null;
      onerror: (() => void) | null = null;
      constructor(readonly text: string) {}
    }
    const queue: Utterance[] = [];
    const spoken: Utterance[] = [];
    let playing: Utterance | undefined;
    let canceledThisTurn = false;

    function start() {
      if (playing) return;
      playing = queue.shift();
      if (!playing) return;
      spoken.push(playing);
      playing.onstart?.();
    }

    const synth = Object.assign(new EventTarget(), {
      getVoices: () => voices,
      speak: vi.fn((utterance: Utterance) => {
        if (canceledThisTurn) return;
        const outcome = outcomes.shift();
        if (outcome === "drop") return;
        if (outcome === "error") {
          utterance.onerror?.();
          return;
        }
        queue.push(utterance);
        if (outcome !== "delay-start") start();
      }),
      cancel: vi.fn(() => {
        canceledThisTurn = true;
        queueMicrotask(() => { canceledThisTurn = false; });
        const interrupted = playing;
        playing = undefined;
        queue.length = 0;
        interrupted?.onerror?.();
      }),
      spoken,
      start,
      finish(event: "onend" | "onerror" = "onend") {
        const finished = playing;
        playing = undefined;
        finished?.[event]?.();
        start();
      },
    });
    Object.defineProperties(synth, {
      speaking: { get: () => Boolean(playing) },
      pending: { get: () => queue.length > 0 },
    });
    vi.stubGlobal("speechSynthesis", synth);
    vi.stubGlobal("SpeechSynthesisUtterance", Utterance);
    return synth;
  }

  function enableVoice() {
    localStorage.setItem("evacup.nav.voice.v1", "1");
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
    await vi.waitFor(() => expect(speech.spoken).toHaveLength(1));
    expect(speech.speak.mock.calls[0]?.[0].text).toBe(root.querySelector("[data-nav-live]")?.textContent);
    expect(speech.speak.mock.calls[0]?.[0].voice).toBe(localVoice);

    fix(1, 70);
    expect(speech.speak).toHaveBeenCalledTimes(1);
    await app?.render();
    fix(1, 60);
    expect(speech.speak).toHaveBeenCalledTimes(1);
    speech.finish();
    fix(2, 50);
    await vi.waitFor(() => expect(speech.spoken).toHaveLength(2));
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
    await vi.waitFor(() => expect(speech.spoken).toHaveLength(3));
    speech.cancel.mockClear();
    app?.destroy();
    app = undefined;
    expect(speech.cancel).toHaveBeenCalled();
  });

  it("speaks on the first watched fix and cancels when Stop directions is confirmed", async () => {
    const speech = mockSpeech();
    const geo = geoStub("granted", course[0]);
    enableVoice();
    await open("/#/nav");
    expect(speech.speak).not.toHaveBeenCalled();
    geo.stream(course[0]!);
    await vi.waitFor(() => expect(speech.spoken).toHaveLength(1));
    expect(speech.speak.mock.calls[0]?.[0].text).toBe(root.querySelector("[data-nav-live]")?.textContent);

    await open("/#/details");
    speech.cancel.mockClear();
    root.querySelector<HTMLButtonElement>("[data-stop-open]")!.click();
    root.querySelector<HTMLButtonElement>("[data-stop-confirm]")!.click();
    expect(speech.cancel).toHaveBeenCalledOnce();
    expect(geo.liveWatches()).toBe(0);
    await vi.waitFor(() => expect(root.querySelector('[data-tab="map"][aria-current="page"]')).not.toBeNull());
  });

  it("starts each successive step once with the Chromium cancel behavior", async () => {
    vi.useFakeTimers();
    const speech = mockSpeech();
    enableVoice();
    const directions = createSpokenDirections();
    const steps = ["First", "Second", "Third", "Fourth"];

    for (const [index, instruction] of steps.entries()) {
      directions.announce(index + 1, instruction, instruction);
      await vi.advanceTimersByTimeAsync(1);
      directions.announce(index + 1, instruction, instruction);
      speech.finish(index === 0 ? "onerror" : "onend");
      await vi.advanceTimersByTimeAsync(1);
    }

    directions.announce(1, steps[0]!, steps[0]!);
    await vi.advanceTimersByTimeAsync(1);
    expect(speech.spoken.map(({ text }) => text)).toEqual(steps);
    expect(speech.speak).toHaveBeenCalledTimes(4);
    expect(speech.cancel).not.toHaveBeenCalled();
    expect(speech.spoken.every(({ voice }) => voice === localVoice)).toBe(true);
  });

  it("keeps only the latest waiting step and never retries one that started", async () => {
    vi.useFakeTimers();
    const speech = mockSpeech();
    enableVoice();
    const directions = createSpokenDirections();
    directions.announce(1, "First", "First");
    await vi.advanceTimersByTimeAsync(1);

    directions.announce(2, "Second", "Second");
    await vi.advanceTimersByTimeAsync(1);
    directions.announce(3, "Third", "Third");
    expect(speech.speak).toHaveBeenCalledOnce();
    speech.finish("onerror");
    await vi.advanceTimersByTimeAsync(1);
    speech.finish();
    expect(speech.spoken.map(({ text }) => text)).toEqual(["First", "Third"]);
    expect(speech.cancel).not.toHaveBeenCalled();
  });

  it.each(["drop", "error"] as const)("retries once after %s and then advances to the next step", async (failure) => {
    vi.useFakeTimers();
    const speech = mockSpeech(undefined, [failure, failure, failure]);
    enableVoice();
    const directions = createSpokenDirections();

    directions.announce(1, "First", "First");
    await vi.advanceTimersByTimeAsync(5_000);
    directions.announce(1, "First", "First again");
    await vi.advanceTimersByTimeAsync(5_000);
    expect(speech.speak).toHaveBeenCalledTimes(2);
    expect(speech.spoken).toHaveLength(0);

    directions.announce(2, "Second", "Second");
    await vi.advanceTimersByTimeAsync(5_000);
    expect(speech.speak.mock.calls.map(([utterance]) => utterance.text)).toEqual(["First", "First", "Second", "Second"]);
    expect(speech.spoken.map(({ text }) => text)).toEqual(["Second"]);
    speech.finish();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("lets an utterance still held by the browser start without submitting a duplicate", async () => {
    vi.useFakeTimers();
    const speech = mockSpeech(undefined, ["delay-start"]);
    enableVoice();
    const directions = createSpokenDirections();
    directions.announce(1, "First", "First");
    await vi.advanceTimersByTimeAsync(5_000);
    expect(speech.spoken).toHaveLength(0);
    expect(speech.speak).toHaveBeenCalledOnce();

    directions.announce(2, "Second", "Second");
    expect(speech.speak).toHaveBeenCalledOnce();
    speech.start();
    speech.finish();
    await vi.advanceTimersByTimeAsync(1);
    expect(speech.spoken.map(({ text }) => text)).toEqual(["First", "Second"]);
  });

  it.each(["toggle off", "stop directions", "destroy"])("clears pending speech and retry work on %s", async (action) => {
    const speech = mockSpeech(undefined, ["drop"]);
    geoStub("granted", course[0]);
    enableVoice();
    await open("/#/nav");
    vi.useFakeTimers();
    const timerCount = vi.getTimerCount();
    fix(1, 80);
    await vi.advanceTimersByTimeAsync(1);
    expect(speech.speak).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBeGreaterThan(timerCount);
    const [dropped] = speech.speak.mock.calls[0]!;

    if (action === "destroy") {
      app?.destroy();
      app = undefined;
    } else {
      await open("/#/details");
      if (action === "toggle off") toggle().click();
      else {
        root.querySelector<HTMLButtonElement>("[data-stop-open]")!.click();
        dropped.onerror?.();
        root.querySelector<HTMLButtonElement>("[data-stop-confirm]")!.click();
      }
    }
    expect(speech.cancel).toHaveBeenCalledOnce();

    dropped.onerror?.();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(speech.speak).toHaveBeenCalledOnce();
    expect(speech.spoken).toHaveLength(0);
  });

  it("hides the switch and stays silent with only a cloud voice, even with a stored preference", async () => {
    const speech = mockSpeech([cloudVoice]);
    geoStub("granted", course[0]);
    enableVoice();
    await open("/#/details");
    expect(root.querySelector<HTMLElement>("[data-voice-row]")?.hidden).toBe(true);
    expect(toggle().hidden).toBe(true);
    toggle().click();
    await open("/#/nav");
    vi.useFakeTimers();
    fix(1, 50);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(speech.speak).not.toHaveBeenCalled();
  });

  it("keeps the switch hidden when speech synthesis is unavailable", async () => {
    vi.stubGlobal("speechSynthesis", undefined);
    await open("/#/details");
    expect(root.querySelector<HTMLElement>("[data-voice-row]")?.hidden).toBe(true);
    expect(toggle().hidden).toBe(true);
  });
});
