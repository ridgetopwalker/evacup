import { createLocationSource, type LocationSource } from "../location/locationSource";
import type { MapHandle } from "../ui/map";
import { navCopy } from "./navCopy";
import { navProgress, type NavProgress } from "./navProgress";
import {
  NAV_FOLLOW_ZOOM,
  NAV_HEADING_UP_PITCH_DEG,
  navCarPadding,
  normalizeBearing,
  resolveNavigationBearing,
} from "./navHeading";

const VOICE_KEY = "evacup.nav.voice.v1";
const SPEECH_START_TIMEOUT_MS = 1000;
const SPEECH_WATCHDOG_MS = 12_000;

type SpokenInstruction = { spoken: string; attempts: number; started: boolean };

// iOS Safari reports a compass heading as `webkitCompassHeading`; other browsers give `alpha`.
type OrientationEvent = DeviceOrientationEvent & { webkitCompassHeading?: number };

// Compass heading in degrees clockwise from north, or null when the event has no usable value.
// `webkitCompassHeading` wins when present; otherwise `alpha` is converted to clockwise.
function compassHeading(event: OrientationEvent): number | null {
  if (typeof event.webkitCompassHeading === "number" && Number.isFinite(event.webkitCompassHeading)) {
    return event.webkitCompassHeading;
  }
  if (typeof event.alpha === "number" && Number.isFinite(event.alpha)) {
    // alpha grows counter-clockwise from north on many devices; MapLibre bearing is clockwise.
    return (360 - event.alpha) % 360;
  }
  return null;
}

/** True when the browser has the device orientation API at all. */
function orientationApi(): boolean {
  return typeof DeviceOrientationEvent !== "undefined";
}

/**
 * Asks for orientation access where the browser requires it (iOS `requestPermission`).
 * Returns false when there is no orientation API at all or the request is refused or
 * throws; returns true when the API exists without a permission step (other browsers).
 */
async function requestOrientationPermission(): Promise<boolean> {
  if (!orientationApi()) return false;
  const DOE = DeviceOrientationEvent as unknown as { requestPermission?: () => Promise<string> };
  if (typeof DOE.requestPermission === "function") {
    try {
      return (await DOE.requestPermission()) === "granted";
    } catch {
      return false;
    }
  }
  return true;
}

/** Speech voices that run on the device itself (not a network voice); empty if speech is unsupported. */
export function localVoices(): SpeechSynthesisVoice[] {
  if (typeof speechSynthesis === "undefined") return [];
  return speechSynthesis.getVoices().filter((voice) => voice.localService === true);
}

/** Spoken directions for the current trip, shared by the nav and Details screens. */
export function createSpokenDirections() {
  let enabled = false;
  try {
    enabled = localStorage.getItem(VOICE_KEY) === "1";
  } catch {
    // The switch can still be used for the current app session.
  }
  const instructions = new Map<string, SpokenInstruction>();
  let latest: SpokenInstruction | undefined;
  let active: SpeechSynthesisUtterance | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let watchdog: ReturnType<typeof setTimeout> | undefined;

  function clearSpeechTimer() {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  }

  function clearActiveSpeech() {
    active = undefined;
    clearSpeechTimer();
    if (watchdog !== undefined) clearTimeout(watchdog);
    watchdog = undefined;
  }

  function resetSteps() {
    latest = undefined;
    instructions.clear();
  }

  function cancelSpeech() {
    latest = undefined;
    clearActiveSpeech();
    if (typeof speechSynthesis !== "undefined") speechSynthesis.cancel();
  }

  function stop() {
    cancelSpeech();
    resetSteps();
  }

  function availableVoice(): SpeechSynthesisVoice | undefined {
    if (typeof SpeechSynthesisUtterance === "undefined") return;
    const voices = localVoices();
    const pageLang = document.documentElement.lang.toLowerCase();
    const preferred = (matches: (voice: SpeechSynthesisVoice) => boolean) =>
      voices.find((voice) => voice.default && matches(voice)) ?? voices.find(matches);
    const matching = pageLang && preferred(({ lang }) => {
      const voiceLang = lang.toLowerCase();
      return voiceLang === pageLang || voiceLang.startsWith(`${pageLang}-`);
    });
    return matching || preferred(({ lang }) => lang.toLowerCase().startsWith("en")) || voices[0];
  }

  function nextInstruction() {
    if (latest && !latest.started && latest.attempts < 2) return latest;
  }

  function scheduleSpeech() {
    if (active || timer !== undefined || !nextInstruction()) return;
    // Keep only the latest waiting step. A new submission gets its own task, including after cancel().
    timer = setTimeout(() => {
      timer = undefined;
      const instruction = nextInstruction();
      const voice = instruction && availableVoice();
      if (voice) speak(voice, instruction);
    }, 0);
  }

  function speak(voice: SpeechSynthesisVoice, instruction?: SpokenInstruction) {
    const synthesis = speechSynthesis;
    const utterance = new SpeechSynthesisUtterance(instruction?.spoken ?? "");
    utterance.voice = voice;
    utterance.lang = voice.lang;
    if (instruction) instruction.attempts++;
    else utterance.volume = 0;
    active = utterance;

    const finish = (cancel = false) => {
      if (active !== utterance) return;
      clearActiveSpeech();
      if (cancel) synthesis.cancel();
      scheduleSpeech();
    };
    const fail = () => finish(instruction !== undefined && nextInstruction() === instruction);
    utterance.onstart = () => {
      if (active !== utterance) return;
      if (instruction) instruction.started = true;
      clearSpeechTimer();
    };
    utterance.onend = () => {
      if (active !== utterance) return;
      if (instruction) instruction.started = true;
      finish();
    };
    utterance.onerror = fail;
    timer = setTimeout(() => {
      timer = undefined;
      // Give a busy engine time to start. Clear an idle engine's queue before retrying.
      if (!synthesis.speaking && !synthesis.pending) finish(true);
    }, SPEECH_START_TIMEOUT_MS);
    watchdog = setTimeout(() => {
      // Drop the stalled submission and keep the newest waiting step.
      if (latest === instruction) latest = undefined;
      finish(true);
    }, SPEECH_WATCHDOG_MS);

    try {
      synthesis.speak(utterance);
    } catch {
      fail();
    }
  }

  function prime() {
    if (!enabled) return;
    const voice = availableVoice();
    if (!voice) return;
    speechSynthesis.resume();
    if (active) return;
    clearSpeechTimer();
    speak(voice);
  }

  function announce(step: number | "arrived", text: string, spoken: string) {
    if (!enabled || !availableVoice()) return;
    const key = `${step}:${text}`;
    let instruction = instructions.get(key);
    if (!instruction) {
      instruction = { spoken, attempts: 0, started: false };
      instructions.set(key, instruction);
    }
    instruction.spoken = spoken;
    latest = instruction;
    scheduleSpeech();
  }

  function bindToggle(root: HTMLElement): () => void {
    const button = root.querySelector<HTMLButtonElement>("[data-voice-toggle]");
    const row = root.querySelector<HTMLElement>("[data-voice-row]");
    if (!button) return () => undefined;

    const sync = () => {
      const available = Boolean(availableVoice());
      button.hidden = !available;
      if (row) row.hidden = !available;
      if (button.getAttribute("role") === "switch") {
        button.setAttribute("aria-checked", String(enabled));
        button.classList.toggle("off", !enabled);
      } else {
        button.setAttribute("aria-pressed", String(enabled));
      }
    };

    const onClick = () => {
      if (!availableVoice()) return;
      enabled = !enabled;
      try {
        localStorage.setItem(VOICE_KEY, enabled ? "1" : "0");
      } catch {
        // Keep the in-memory preference when storage is blocked.
      }
      if (enabled) prime();
      else cancelSpeech();
      sync();
    };

    const synthesis = typeof speechSynthesis === "undefined" ? undefined : speechSynthesis;
    synthesis?.addEventListener("voiceschanged", sync);
    button.addEventListener("click", onClick);
    sync();
    return () => {
      synthesis?.removeEventListener("voiceschanged", sync);
      button.removeEventListener("click", onClick);
    };
  }

  return { bindToggle, announce, prime, resetSteps, stop };
}

// Payload of the "evacup:nav-fix" event: the fix plus any progress fields. An "outside"
// fix carries only the position and accuracy.
export type NavFixDetail = { lat: number; lon: number; accuracyM: number } & Partial<NavProgress>;

// Handle returned by bindLiveNav. `destroy` removes every listener, stops orientation,
// cancels a pending bearing change and releases the screen wake lock.
export interface LiveNavSession {
  destroy: () => void;
  /** Lets the screen sleep again without tearing down the rest of the session. */
  releaseWakeLock: () => void;
  /** Back to north up (bearing 0, pitch 0). Simulate drive Stop uses this. */
  northUp: () => void;
  /** Update the active route polyline after a reroute so stationary bearing uses the new route. */
  setRouteGeometry: (geometry: readonly (readonly [number, number])[]) => void;
  /** Compass mode to carry into the next session when the nav screen re-renders. */
  compassState: () => LiveNavCompassState;
}

/**
 * Snapshot of the compass for carrying across a nav re-render: heading up or north up,
 * the bearing last sent to the map, and whether the map was following the user.
 * app.ts stores it as `navCompass` and passes it back as `LiveNavOptions.restore`.
 */
export interface LiveNavCompassState {
  headingUp: boolean;
  bearing: number;
  follow: boolean;
}

/** Optional extras for bindLiveNav; app.ts passes both. */
export interface LiveNavOptions {
  /** True while Practice supplies the position (demo location or Simulate drive). */
  simulated?: () => boolean;
  /** Compass mode of the previous session on the same trip (re-render). */
  restore?: LiveNavCompassState;
  /** Active route polyline [lon, lat][] for initial forward-facing bearing when stationary. */
  routeGeometry?: readonly (readonly [number, number])[];
}

/** A device orientation reading older than this no longer counts as "firing". */
const ORIENTATION_FRESH_MS = 3000;
/** Reduced motion: at most one bearing change per second (route-view-ui-plan §6). */
const REDUCED_BEARING_MS = 1000;

const reducedMotion = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * Heading-up / follow-me for the route map.
 * Location and orientation stay in the browser. Nothing is sent to a server.
 *
 * Compass: north up by default; a tap turns heading up, where the map turns to the device
 * orientation while it is really firing, else to the course from fixes. While Practice
 * supplies the position (Simulate drive, demo location) only the simulated course is used:
 * no orientation listener and no orientation permission request.
 *
 * Parameters: `root` holds the nav screen (map, compass, Recenter); `handle` drives the map
 * camera; `routeStart` is where Recenter goes before any fix; `locationSource` and
 * `subscribe` supply fixes; `initiallyArrived` stops a repeat
 * "arrived" event when the screen re-renders after arrival; `options` see LiveNavOptions.
 *
 * Follow (map stays centred on the user) starts off. It is turned on only by tapping the
 * compass into heading up, by tapping Recenter, or by a restored heading-up session that
 * was following. Dragging the map more than 12 px turns it off. Fixes never turn it on.
 */
export function bindLiveNav(root: HTMLElement, handle: MapHandle, routeStart?: readonly [number, number], locationSource: LocationSource = createLocationSource(), initiallyArrived = false, subscribe = locationSource.watchNavigation, options: LiveNavOptions = {}): LiveNavSession {
  // Navigation mode defaults to Heading-Up (car direction as up) with follow-from-car
  // perspective active. If a re-render within the same trip restores North-Up, honor it.
  let headingUp = options.restore ? options.restore.headingUp : true;
  let follow = options.restore ? options.restore.follow : true;
  let routeGeometry: readonly (readonly [number, number])[] = options.routeGeometry ?? [];
  let deviceHeading: number | null = null;
  let deviceHeadingAt = 0;
  const initialFix = locationSource.current()?.fix;
  let gpsCourse: number | null =
    typeof initialFix?.heading === "number" && Number.isFinite(initialFix.heading) && initialFix.heading >= 0
      ? normalizeBearing(initialFix.heading)
      : null;
  let gpsSpeedMps: number | null =
    typeof initialFix?.speed === "number" && Number.isFinite(initialFix.speed) && initialFix.speed >= 0
      ? initialFix.speed
      : null;
  let fixSource = locationSource.current()?.fix?.source;
  let listening = false;
  let asking = false;
  let bearing = options.restore ? normalizeBearing(options.restore.bearing) : 0;
  let hasRealBearing = Boolean(options.restore);
  let bearingAt = Number.NEGATIVE_INFINITY;
  let pendingBearing: ReturnType<typeof setTimeout> | undefined;
  let destroyed = false;
  let prevRawPos: [number, number] | null = null;
  let lastPos: [number, number] | null = routeStart ? [routeStart[0], routeStart[1]] : null;
  let wake: WakeLockSentinel | null = null;
  let arrivalAnnounced = initiallyArrived;
  const cleanups: Array<() => void> = [];

  const compassBtn = root.querySelector<HTMLButtonElement>("[data-compass-toggle]");
  const prompt = root.querySelector<HTMLElement>("[data-compass-prompt]");
  const recenter = root.querySelector<HTMLButtonElement>("[data-recenter]");
  const mapEl = root.querySelector<HTMLElement>("[data-map]");
  const needle = compassBtn?.querySelector<SVGElement>("svg") ?? null;
  const compassLabelEl = compassBtn?.querySelector<HTMLElement>("[data-compass-label]") ?? null;

  const simulated = () => Boolean(options.simulated?.()) || fixSource === "sim" || fixSource === "demo";
  const easeDuration = () => (reducedMotion() ? 0 : 350);
  const carPitch = () => (reducedMotion() ? 0 : NAV_HEADING_UP_PITCH_DEG);
  const currentPadding = () => navCarPadding(mapEl?.clientHeight || 520, headingUp);

  const syncCompassVisibility = () => {
    if (!compassBtn) return;
    compassBtn.hidden = false;
  };

  const syncCompassButton = () => {
    if (!compassBtn) return;
    const label = headingUp ? navCopy.compassHeading : navCopy.compassNorth;
    compassBtn.setAttribute("aria-pressed", headingUp ? "true" : "false");
    compassBtn.setAttribute("aria-label", label);
    compassBtn.title = label;
    compassBtn.dataset.orientationMode = headingUp ? "heading-up" : "north-up";
    if (compassLabelEl) compassLabelEl.textContent = label;
    if (needle) needle.style.transform = headingUp && bearing ? `rotate(${-bearing}deg)` : "";
  };

  const syncRecenterButton = () => {
    if (recenter) recenter.hidden = follow;
  };

  const stopOrientation = () => {
    if (listening) window.removeEventListener("deviceorientation", onOrientation);
    listening = false;
    deviceHeading = null;
  };

  const targetBearing = (): number | null => {
    const freshDeviceHeading =
      !simulated() && deviceHeading != null && Date.now() - deviceHeadingAt <= ORIENTATION_FRESH_MS
        ? deviceHeading
        : null;
    return resolveNavigationBearing({
      gpsHeading: gpsCourse,
      speedMps: gpsSpeedMps,
      simulated: simulated(),
      deviceHeading: freshDeviceHeading,
      previousPosition: prevRawPos,
      currentPosition: lastPos,
      routeGeometry,
      fallbackBearing: hasRealBearing ? bearing : null,
    });
  };

  const sendBearing = (next: number) => {
    bearing = normalizeBearing(next);
    hasRealBearing = true;
    bearingAt = Date.now();
    handle.setBearing?.(bearing);
  };

  const applyFollowCamera = (center: readonly [number, number], userAction = false) => {
    const padding = currentPadding();
    const pitch = headingUp ? carPitch() : 0;
    const target = headingUp ? targetBearing() : 0;
    let shouldSendBearing = userAction;
    let nextBearing = bearing;
    if (!headingUp) {
      nextBearing = 0;
      shouldSendBearing = userAction || bearing !== 0;
    } else if (target != null) {
      const wait = !userAction && reducedMotion() ? bearingAt + REDUCED_BEARING_MS - Date.now() : 0;
      if (wait > 0) {
        if (pendingBearing !== undefined) clearTimeout(pendingBearing);
        pendingBearing = setTimeout(() => {
          pendingBearing = undefined;
          if (!destroyed) applyBearing();
        }, wait);
      } else if (userAction || target !== bearing) {
        nextBearing = normalizeBearing(target);
        shouldSendBearing = true;
      }
    }
    if (shouldSendBearing) {
      bearing = nextBearing;
      if (target != null) {
        hasRealBearing = true;
        bearingAt = Date.now();
      }
    }
    if (handle.setCamera) {
      handle.setCamera({
        center,
        bearing,
        pitch,
        zoom: headingUp ? NAV_FOLLOW_ZOOM : undefined,
        padding,
        duration: easeDuration(),
      });
    } else {
      if (shouldSendBearing) handle.setBearing?.(bearing);
      if (userAction) {
        handle.setPitch?.(pitch);
        handle.setPadding?.(padding);
      }
      handle.easeToCenter?.(center, easeDuration());
    }
    syncCompassButton();
  };

  const applyBearing = (userAction = false) => {
    if (pendingBearing !== undefined) clearTimeout(pendingBearing);
    pendingBearing = undefined;
    if (!headingUp) {
      bearing = 0;
      bearingAt = Date.now();
      const padding = currentPadding();
      if (handle.setCamera && follow && lastPos) {
        handle.setCamera({ center: lastPos, bearing: 0, pitch: 0, padding, duration: easeDuration() });
      } else {
        handle.setBearing?.(0);
        handle.setPitch?.(0);
        handle.setPadding?.(padding);
        if (follow && lastPos) handle.easeToCenter?.(lastPos, easeDuration());
      }
      syncCompassButton();
      return;
    }
    const target = targetBearing();
    if (target == null) {
      if (userAction) {
        handle.setPitch?.(carPitch());
        handle.setPadding?.(currentPadding());
      }
      syncCompassButton();
      return;
    }
    const wait = !userAction && reducedMotion() ? bearingAt + REDUCED_BEARING_MS - Date.now() : 0;
    if (wait > 0) {
      pendingBearing = setTimeout(() => {
        pendingBearing = undefined;
        if (!destroyed) applyBearing();
      }, wait);
      return;
    }
    if (follow && lastPos && (userAction || target !== bearing)) {
      applyFollowCamera(lastPos, userAction);
      return;
    }
    if (userAction || target !== bearing) sendBearing(target);
    if (userAction) {
      handle.setPitch?.(carPitch());
      handle.setPadding?.(currentPadding());
    }
    syncCompassButton();
  };

  function onOrientation(event: Event) {
    if (simulated()) return;
    const heading = compassHeading(event as OrientationEvent);
    if (heading == null) return;
    deviceHeading = normalizeBearing(heading);
    deviceHeadingAt = Date.now();
    if (headingUp) applyBearing();
  }

  const startFollow = () => {
    follow = true;
    syncRecenterButton();
    const target = lastPos ?? routeStart;
    if (target) applyFollowCamera(target, true);
  };

  const onCompass = async () => {
    if (asking) return;
    if (headingUp) {
      headingUp = false;
      stopOrientation();
      follow = true;
      syncRecenterButton();
      applyBearing(true);
      return;
    }
    if (!simulated() && orientationApi()) {
      asking = true;
      const allowed = await requestOrientationPermission().finally(() => { asking = false; });
      if (destroyed || headingUp) return;
      if (allowed && !simulated()) {
        if (!listening) window.addEventListener("deviceorientation", onOrientation);
        listening = true;
      } else if (!allowed && prompt) {
        prompt.hidden = false;
      }
    }
    headingUp = true;
    startFollow();
  };
  compassBtn?.addEventListener("click", onCompass);
  cleanups.push(() => compassBtn?.removeEventListener("click", onCompass));

  // Apply initial camera mode (default Heading-Up car-perspective) immediately and again once
  // the MapLibre map finishes its load-time fitBounds.
  const applyInitialCamera = () => {
    if (destroyed) return;
    if (headingUp) {
      const initialBearing = targetBearing() ?? bearing;
      bearing = normalizeBearing(initialBearing);
      if (follow && (lastPos ?? routeStart)) {
        applyFollowCamera((lastPos ?? routeStart)!, true);
      } else {
        sendBearing(bearing);
        handle.setPitch?.(carPitch());
        handle.setPadding?.(currentPadding());
      }
    } else {
      handle.setBearing?.(0);
      handle.setPitch?.(0);
      handle.setPadding?.({ top: 0, bottom: 0, left: 0, right: 0 });
      if (follow && (lastPos ?? routeStart)) {
        handle.easeToCenter?.((lastPos ?? routeStart)!, 0);
      }
    }
    syncCompassButton();
    syncRecenterButton();
  };
  applyInitialCamera();
  const offReady = handle.onReady?.(() => applyInitialCamera());
  if (offReady) cleanups.push(offReady);
  syncCompassVisibility();
  syncCompassButton();
  syncRecenterButton();

  const northUp = () => {
    headingUp = false;
    stopOrientation();
    applyBearing(true);
  };

  // Dragging or panning the map pauses auto-follow cleanly and reveals Re-center.
  let panStart: { x: number; y: number } | null = null;
  const pauseFollow = () => {
    if (!follow) return;
    follow = false;
    syncRecenterButton();
  };
  const onPanDown = (e: PointerEvent) => {
    panStart = { x: e.clientX, y: e.clientY };
  };
  const onPanMove = (e: PointerEvent) => {
    if (!panStart) return;
    if (Math.hypot(e.clientX - panStart.x, e.clientY - panStart.y) > 12) {
      pauseFollow();
    }
  };
  const onPanUp = () => {
    panStart = null;
  };
  mapEl?.addEventListener("pointerdown", onPanDown);
  mapEl?.addEventListener("pointermove", onPanMove);
  mapEl?.addEventListener("pointerup", onPanUp);
  mapEl?.addEventListener("evacup:map-user-gesture", pauseFollow);
  cleanups.push(() => {
    mapEl?.removeEventListener("pointerdown", onPanDown);
    mapEl?.removeEventListener("pointermove", onPanMove);
    mapEl?.removeEventListener("pointerup", onPanUp);
    mapEl?.removeEventListener("evacup:map-user-gesture", pauseFollow);
  });

  const onRecenter = () => {
    startFollow();
  };
  recenter?.addEventListener("click", onRecenter);
  cleanups.push(() => recenter?.removeEventListener("click", onRecenter));

  cleanups.push(subscribe(({ fix, status }) => {
    if (destroyed || !fix) return;
    fixSource = fix.source;
    if (simulated() && listening) stopOrientation();
    if (typeof fix.heading === "number" && Number.isFinite(fix.heading) && fix.heading >= 0) {
      gpsCourse = normalizeBearing(fix.heading);
    } else {
      gpsCourse = null;
    }
    if (typeof fix.speed === "number" && Number.isFinite(fix.speed) && fix.speed >= 0) {
      gpsSpeedMps = fix.speed;
    }
    const raw: [number, number] = [fix.lon, fix.lat];
    const view = root.querySelector(".route-view, [data-nav-route]");
    const detail = { lat: fix.lat, lon: fix.lon, accuracyM: fix.accuracyM };
    if (status === "outside") {
      view?.dispatchEvent(new CustomEvent<NavFixDetail>("evacup:nav-fix", { detail }));
      return;
    }
    const progress = navProgress.getProgress({
      steps: [], routeGeometry: [], position: raw, accuracyM: fix.accuracyM,
    });
    const nextPos: [number, number] = progress.snappedPosition
      ? [progress.snappedPosition[0], progress.snappedPosition[1]]
      : raw;
    handle.showPosition?.(nextPos);
    lastPos = nextPos;
    if (follow) {
      applyFollowCamera(nextPos, false);
    } else if (headingUp) {
      applyBearing(false);
    }
    prevRawPos = raw;
    view?.dispatchEvent(new CustomEvent<NavFixDetail>("evacup:nav-fix", { detail: { ...detail, ...progress } }));
    if (progress.arrived && !arrivalAnnounced) {
      arrivalAnnounced = true;
      view?.dispatchEvent(new Event("evacup:arrived"));
    }
    if (!progress.arrived) arrivalAnnounced = false;
    if (progress.offRoute && !progress.arrived) view?.dispatchEvent(new CustomEvent("evacup:reroute", { detail }));
  }));

  if (typeof navigator !== "undefined" && navigator.wakeLock?.request) {
    void navigator.wakeLock
      .request("screen")
      .then((lock) => {
        if (destroyed) {
          void lock.release().catch(() => undefined);
          return;
        }
        wake = lock;
      })
      .catch(() => undefined);
  }

  const releaseWakeLock = () => {
    void wake?.release().catch(() => undefined);
    wake = null;
  };

  return {
    releaseWakeLock,
    northUp,
    setRouteGeometry: (geometry) => {
      routeGeometry = geometry;
      if (headingUp && follow && lastPos) applyFollowCamera(lastPos, false);
    },
    compassState: () => ({ headingUp, bearing, follow }),
    destroy: () => {
      destroyed = true;
      for (const fn of cleanups) fn();
      stopOrientation();
      if (pendingBearing !== undefined) clearTimeout(pendingBearing);
      pendingBearing = undefined;
      // Leave navigation cleanly: reset pitch, bearing, and viewport padding.
      handle.setPitch?.(0);
      handle.setBearing?.(0);
      handle.setPadding?.({ top: 0, bottom: 0, left: 0, right: 0 });
      void wake?.release().catch(() => undefined);
    },
  };
}
