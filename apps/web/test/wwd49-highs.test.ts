import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadAlertFixtures } from "../src/adapter/browserPack";
import { getLastWalkRoute } from "../src/adapter/coreAdapter";
import { createApp, type AppHandle } from "../src/app";
import { aboutBackHref, aboutHref, parseRoute } from "../src/router";
import { AREA_STORAGE_KEY } from "../src/area/areaState";
import { scenarioQuery } from "../src/tabs/shellChrome";
import { navHref } from "../src/ui/html";
import { createSpokenDirections } from "../src/nav/liveNav";
import { setPendingChange } from "../src/tabs/destination";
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

async function open(url: string, core?: ReturnType<typeof fixtureAdapter>) {
  history.replaceState(null, "", url);
  app ??= createApp(root, core ?? fixtureAdapter(), { desktopMinWidth: 10_000 });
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
  const localVoice = { name: "On-device voice", lang: "en-US", default: false, localService: true };
  const cloudVoice = { name: "Cloud voice", lang: "en-US", default: true, localService: false };
  type SpeechOutcome = "drop" | "error" | "stuck-pending" | "late-idle";

  function mockSpeech(voices = [cloudVoice, localVoice], outcomes: SpeechOutcome[] = []) {
    class Utterance {
      voice: SpeechSynthesisVoice | null = null;
      lang = "";
      volume = 1;
      onstart: (() => void) | null = null;
      onend: (() => void) | null = null;
      onerror: (() => void) | null = null;
      constructor(readonly text: string) {}
    }
    const queue: { utterance: Utterance; outcome?: SpeechOutcome }[] = [];
    const spoken: Utterance[] = [];
    let playing: Utterance | undefined;
    let canceledThisTurn = false;

    function start() {
      if (playing) return;
      playing = queue.shift()?.utterance;
      if (!playing) return;
      spoken.push(playing);
      playing.onstart?.();
    }

    const events = new EventTarget();
    const synth = {
      addEventListener: events.addEventListener.bind(events),
      removeEventListener: events.removeEventListener.bind(events),
      get speaking() { return Boolean(playing); },
      get pending() { return queue.some(({ outcome }) => outcome !== "late-idle"); },
      getVoices: () => voices,
      resume: vi.fn(),
      speak: vi.fn((utterance: Utterance) => {
        if (canceledThisTurn) return;
        if (!utterance.text.trim() && utterance.volume === 0) {
          queueMicrotask(() => utterance.onend?.());
          return;
        }
        const outcome = outcomes.shift();
        if (outcome === "drop") return;
        if (outcome === "error") {
          queueMicrotask(() => utterance.onerror?.());
          return;
        }
        queue.push({ utterance, outcome });
        if (!outcome) queueMicrotask(start);
      }),
      cancel: vi.fn(() => {
        canceledThisTurn = true;
        queueMicrotask(() => { canceledThisTurn = false; });
        const interrupted = playing;
        playing = undefined;
        queue.length = 0;
        queueMicrotask(() => interrupted?.onerror?.());
      }),
      spoken,
      finish(event: "onend" | "onerror" | null = "onend") {
        const finished = playing;
        playing = undefined;
        queueMicrotask(() => {
          if (event) finished?.[event]?.();
          start();
        });
      },
    };
    vi.stubGlobal("speechSynthesis", synth);
    vi.stubGlobal("SpeechSynthesisUtterance", Utterance);
    return synth;
  }

  function enableVoice() {
    localStorage.setItem("evacup.nav.voice.v1", "1");
  }

  function fix(step: number, distance: number, event = "evacup:nav-fix") {
    const [lon, lat] = course[0]!;
    root.querySelector(".route-view")!.dispatchEvent(new CustomEvent(event, {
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
    expect(speech.spoken).toHaveLength(0);
    fix(1, 80);
    await vi.waitFor(() => expect(speech.spoken).toHaveLength(1));
    expect(speech.spoken[0]?.text).toBe(root.querySelector("[data-nav-live]")?.textContent);
    expect(speech.spoken[0]?.voice).toBe(localVoice);

    fix(1, 70);
    expect(speech.speak).toHaveBeenCalledTimes(2);
    await app?.render();
    fix(1, 60);
    expect(speech.speak).toHaveBeenCalledTimes(2);
    speech.finish();
    fix(2, 50);
    await vi.waitFor(() => expect(speech.spoken).toHaveLength(2));
    expect(speech.spoken[1]?.text).toBe(root.querySelector("[data-nav-live]")?.textContent);
    expect(speech.spoken[1]?.voice).toBe(localVoice);

    await open("/#/details");
    speech.cancel.mockClear();
    toggle().click();
    expect(speech.cancel).toHaveBeenCalled();
    await open("/#/nav");
    fix(3, 50);
    expect(speech.speak).toHaveBeenCalledTimes(3);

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

  it("primes silently inside the toggle-on click and leaves the first step unspoken", async () => {
    const speech = mockSpeech();
    geoStub("granted", course[0]);
    await open("/#/details");
    expect(speech.speak).not.toHaveBeenCalled();
    toggle().click();
    expect(speech.speak).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      text: "", volume: 0, voice: localVoice, lang: localVoice.lang,
    }));

    await open("/#/nav");
    fix(1, 80);
    await vi.waitFor(() => expect(speech.spoken.map(({ text }) => text)).toEqual([
      root.querySelector("[data-nav-live]")?.textContent,
    ]));
  });

  it.each(["enabled", "disabled", "cloud only", "no API", "no utterance constructor"] as const)(
    "primes inside the Start-directions click only with enabled local speech (%s)", async (mode) => {
      const speech = mockSpeech(mode === "cloud only" ? [cloudVoice] : undefined);
      if (mode !== "disabled") enableVoice();
      if (mode === "no API") vi.stubGlobal("speechSynthesis", undefined);
      if (mode === "no utterance constructor") vi.stubGlobal("SpeechSynthesisUtterance", undefined);
      geoStub("granted", course[0]);
      await open("/#/start");
      expect(speech.speak).not.toHaveBeenCalled();
      const button = root.querySelector<HTMLElement>(".start-go[data-start-nav]")!;
      button.addEventListener("click", (event) => event.preventDefault());
      button.click();
      if (mode === "enabled") {
        expect(speech.speak).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
          text: "", volume: 0, voice: localVoice, lang: localVoice.lang,
        }));
      } else {
        expect(speech.resume).not.toHaveBeenCalled();
        expect(speech.speak).not.toHaveBeenCalled();
      }
      expect(speech.spoken).toHaveLength(0);
    },
  );

  const italian = { ...localVoice, name: "Italian", lang: "it-IT" };
  const french = { ...localVoice, name: "French", lang: "fr-CA" };
  const frenchCloud = { ...french, default: true, localService: false };
  const defaultEnglish = { ...localVoice, name: "Default English", lang: "en-GB", default: true };
  it.each([
    { lang: "fr", voices: [defaultEnglish, frenchCloud, french], expected: french },
    { lang: "fr-CA", voices: [defaultEnglish, french], expected: french },
    { lang: "de", voices: [italian, localVoice, defaultEnglish], expected: defaultEnglish },
    { lang: "en", voices: [localVoice, defaultEnglish], expected: defaultEnglish },
    { lang: "de", voices: [italian, localVoice, cloudVoice], expected: localVoice },
    { lang: "de", voices: [cloudVoice, italian, french], expected: italian },
  ])("chooses $expected.name for page language $lang and sets utterance.lang", async ({ lang, voices, expected }) => {
    vi.useFakeTimers();
    const previousLang = document.documentElement.lang;
    document.documentElement.lang = lang;
    try {
      const speech = mockSpeech(voices);
      enableVoice();
      const directions = createSpokenDirections();
      directions.announce(1, "First", "First");
      await vi.advanceTimersByTimeAsync(1);
      expect(speech.spoken).toEqual([expect.objectContaining({ voice: expected, lang: expected.lang })]);
    } finally {
      document.documentElement.lang = previousLang;
    }
  });

  it("starts each successive step once without canceling between steps", async () => {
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
    expect(speech.cancel).toHaveBeenCalled();
    expect(speech.cancel.mock.invocationCallOrder[0]!).toBeLessThan(speech.speak.mock.invocationCallOrder[1]!);

    directions.announce(2, "Second", "Second");
    await vi.advanceTimersByTimeAsync(5_000);
    expect(speech.speak.mock.calls.map(([utterance]) => utterance.text)).toEqual(["First", "First", "Second", "Second"]);
    expect(speech.spoken.map(({ text }) => text)).toEqual(["Second"]);
    speech.finish();
    await Promise.resolve();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("cancels a slow utterance that reports idle before submitting its retry on a later task", async () => {
    vi.useFakeTimers();
    const speech = mockSpeech(undefined, ["late-idle"]);
    enableVoice();
    const directions = createSpokenDirections();
    directions.announce(1, "First", "First");
    await vi.advanceTimersByTimeAsync(0);
    expect(speech.speak).toHaveBeenCalledOnce();
    expect(speech.pending).toBe(false);

    await vi.advanceTimersByTimeAsync(1_000);
    expect(speech.cancel).toHaveBeenCalledOnce();
    expect(speech.speak).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    speech.finish();
    await Promise.resolve();
    expect(speech.speak).toHaveBeenCalledTimes(2);
    expect(speech.spoken.map(({ text }) => text)).toEqual(["First"]);
  });

  it.each(["pending before start", "speaking after start"] as const)(
    "recovers the newest step after the watchdog with speech stuck %s", async (state) => {
      vi.useFakeTimers();
      const pendingBeforeStart = state === "pending before start";
      const speech = mockSpeech(undefined, pendingBeforeStart ? ["stuck-pending"] : []);
      enableVoice();
      const directions = createSpokenDirections();
      directions.announce(1, "First", "First");
      await vi.advanceTimersByTimeAsync(0);
      expect(speech.pending).toBe(pendingBeforeStart);
      expect(speech.speaking).toBe(!pendingBeforeStart);
      const [stuck] = speech.speak.mock.calls[0]!;

      directions.announce(2, "Second", "Second");
      directions.announce(3, "Third", "Third");
      await vi.advanceTimersByTimeAsync(11_999);
      expect(speech.cancel).not.toHaveBeenCalled();
      expect(speech.speak).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(1);
      expect(speech.cancel).toHaveBeenCalledOnce();
      expect(speech.speak).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(1);
      if (!pendingBeforeStart) queueMicrotask(() => stuck.onend?.());
      directions.announce(4, "Fourth", "Fourth");
      await vi.advanceTimersByTimeAsync(1);
      expect(speech.speak.mock.calls.map(([utterance]) => utterance.text)).toEqual(["First", "Third"]);

      speech.finish();
      await vi.advanceTimersByTimeAsync(1);
      speech.finish();
      await Promise.resolve();
      directions.announce(3, "Third", "Third again");
      directions.announce(4, "Fourth", "Fourth again");
      if (!pendingBeforeStart) directions.announce(1, "First", "First again");
      await vi.advanceTimersByTimeAsync(12_001);
      expect(speech.spoken.map(({ text }) => text)).toEqual(
        pendingBeforeStart ? ["Third", "Fourth"] : ["First", "Third", "Fourth"],
      );
      expect(speech.cancel).toHaveBeenCalledOnce();
    },
  );

  it("H3-CUTOFF: lets a long started arrival finish after 12 seconds with a newer step waiting", async () => {
    vi.useFakeTimers();
    const speech = mockSpeech();
    enableVoice();
    const directions = createSpokenDirections();
    const arrival = `Arrived at ${"A".repeat(80)}. Follow official instructions. This place is in the hazard zone.`;
    directions.announce("arrived", arrival, arrival);
    await vi.advanceTimersByTimeAsync(0);
    directions.announce(2, "Next", "Next");

    await vi.advanceTimersByTimeAsync(16_000);
    expect(speech.cancel).not.toHaveBeenCalled();
    expect(speech.spoken.map(({ text }) => text)).toEqual([arrival]);
    speech.finish();
    await vi.advanceTimersByTimeAsync(1);
    expect(speech.spoken.map(({ text }) => text)).toEqual([arrival, "Next"]);
    expect(speech.cancel).not.toHaveBeenCalled();
    directions.stop();
  });

  it("H3-CUTOFF: recovers a long utterance with no events at its length-based bound", async () => {
    vi.useFakeTimers();
    const speech = mockSpeech(undefined, ["stuck-pending"]);
    enableVoice();
    const directions = createSpokenDirections();
    const stalled = "A".repeat(200);
    directions.announce(1, "First", stalled);
    await vi.advanceTimersByTimeAsync(0);
    directions.announce(2, "Second", "Second");
    directions.announce(3, "Third", "Third");

    await vi.advanceTimersByTimeAsync(23_999);
    expect(speech.pending).toBe(true);
    expect(speech.cancel).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(speech.cancel).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    expect(speech.spoken.map(({ text }) => text)).toEqual(["Third"]);
    directions.stop();
  });

  it.each(["newer step", "engine idle"] as const)(
    "H3-CUTOFF: keeps overdue speech until %s", async (recovery) => {
      vi.useFakeTimers();
      const speech = mockSpeech();
      enableVoice();
      const directions = createSpokenDirections();
      directions.announce(1, "First", "First");
      await vi.advanceTimersByTimeAsync(12_000);
      expect(speech.speaking).toBe(true);
      expect(speech.cancel).not.toHaveBeenCalled();

      if (recovery === "engine idle") speech.finish(null);
      else directions.announce(2, "Second", "Second");
      await vi.advanceTimersByTimeAsync(1_001);
      expect(speech.cancel).toHaveBeenCalledOnce();
      expect(speech.spoken.map(({ text }) => text)).toEqual(recovery === "engine idle" ? ["First"] : ["First", "Second"]);
      directions.stop();
    },
  );

  it.each(["toggle off", "stop directions"] as const)("cancels on %s with no tracked speech", async (action) => {
    const speech = mockSpeech();
    geoStub("granted", course[0]);
    enableVoice();
    await open("/#/nav");
    await open("/#/details");
    expect(speech.speak).not.toHaveBeenCalled();
    speech.cancel.mockClear();
    if (action === "toggle off") {
      toggle().click();
    } else {
      root.querySelector<HTMLButtonElement>("[data-stop-open]")!.click();
      root.querySelector<HTMLButtonElement>("[data-stop-confirm]")!.click();
    }
    expect(speech.cancel).toHaveBeenCalledOnce();
    expect(speech.speak).not.toHaveBeenCalled();
    if (action === "stop directions") {
      await vi.waitFor(() => expect(root.querySelector('[data-tab="map"][aria-current="page"]')).not.toBeNull());
    }
  });

  it("speaks a matching step again after a successful reroute without interrupting speech", async () => {
    const speech = mockSpeech();
    geoStub("granted", course[0]);
    enableVoice();
    await open("/#/nav");
    await vi.waitFor(() => expect(root.querySelector(".route-view")).not.toBeNull());
    speech.cancel.mockClear();
    fix(1, 80);
    await vi.waitFor(() => expect(speech.spoken).toHaveLength(1));
    const first = speech.spoken[0]?.text;
    const originalRoute = getLastWalkRoute();
    fix(1, 80, "evacup:reroute");
    expect(getLastWalkRoute()).not.toBe(originalRoute);
    expect(root.querySelector("[data-nav-live]")?.textContent).toBe(first);
    expect(speech.cancel).not.toHaveBeenCalled();
    expect(speech.speak).toHaveBeenCalledOnce();
    speech.finish();
    await vi.waitFor(() => expect(speech.spoken.map(({ text }) => text)).toEqual([first, first]));
    expect(speech.cancel).not.toHaveBeenCalled();
  });

  it("speaks a matching step again after changing destination without interrupting speech", async () => {
    const speech = mockSpeech();
    const geo = geoStub("granted", course[0]);
    const core = fixtureAdapter();
    const destination = await core.addCustomPoint({ name: "Alternate destination", location: course[4]! });
    enableVoice();
    await open("/#/nav", core);
    speech.cancel.mockClear();
    geo.stream(course[0]!);
    await vi.waitFor(() => expect(speech.spoken).toHaveLength(1));
    const first = speech.spoken[0]?.text;
    setPendingChange(destination.id);
    await app?.render();
    await vi.waitFor(() => expect(root.querySelector("[data-finding]")).toBeNull());
    expect(getLastWalkRoute()?.targetSafePointId).toBe(destination.id);
    expect(root.querySelector("[data-nav-live]")?.textContent).toBe(first);
    expect(speech.cancel).not.toHaveBeenCalled();
    expect(speech.speak).toHaveBeenCalledOnce();
    speech.finish();
    await vi.waitFor(() => expect(speech.spoken.map(({ text }) => text)).toEqual([first, first]));
    expect(speech.cancel).not.toHaveBeenCalled();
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
      speech.cancel.mockClear();
      app?.destroy();
      app = undefined;
    } else {
      await open("/#/details");
      if (action === "stop directions") {
        root.querySelector<HTMLButtonElement>("[data-stop-open]")!.click();
        queueMicrotask(() => dropped.onerror?.());
        await Promise.resolve();
      }
      speech.cancel.mockClear();
      const button = action === "toggle off" ? toggle() : root.querySelector<HTMLButtonElement>("[data-stop-confirm]")!;
      button.click();
    }
    expect(speech.cancel).toHaveBeenCalledOnce();

    queueMicrotask(() => dropped.onerror?.());
    await vi.advanceTimersByTimeAsync(12_001);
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
