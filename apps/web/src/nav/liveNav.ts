import type { LngLat, RouteView } from "../adapter/types";
import { createLocationSource, type DeviceFix, type LocationSource } from "../location/locationSource";
import type { MapHandle } from "../ui/map";
import { navCopy } from "./navCopy";
import { navProgress, type NavProgress } from "./navProgress";

const VOICE_KEY = "evacup.nav.voice.v1";
const SPEECH_START_TIMEOUT_MS = 1000;
const SPEECH_WATCHDOG_BASE_MS = 6_000;
const SPEECH_WATCHDOG_MS_PER_CHARACTER = 90;
const SPEECH_WATCHDOG_MIN_MS = 12_000;
const SPEECH_WATCHDOG_MAX_MS = 45_000;
const SPEECH_WATCHDOG_RECHECK_MS = 1_000;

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
    const text = instruction?.spoken ?? "";
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.voice = voice;
    utterance.lang = voice.lang;
    if (instruction) instruction.attempts++;
    else utterance.volume = 0;
    active = utterance;
    let started = false;
    const bound = Math.min(SPEECH_WATCHDOG_MAX_MS, Math.max(SPEECH_WATCHDOG_MIN_MS,
      SPEECH_WATCHDOG_BASE_MS + SPEECH_WATCHDOG_MS_PER_CHARACTER * text.length));

    const finish = (cancel = false) => {
      if (active !== utterance) return;
      clearActiveSpeech();
      if (cancel) synthesis.cancel();
      scheduleSpeech();
    };
    const fail = () => finish(instruction !== undefined && nextInstruction() === instruction);
    const checkWatchdog = () => {
      if (active !== utterance) return;
      if (started && !nextInstruction() && (synthesis.speaking || synthesis.pending)) {
        // A voice can run past the estimate. Keep checking for a missing end event or a waiting step.
        watchdog = setTimeout(checkWatchdog, SPEECH_WATCHDOG_RECHECK_MS);
        return;
      }
      if (latest === instruction) latest = undefined;
      finish(true);
    };
    utterance.onstart = () => {
      if (active !== utterance || started) return;
      started = true;
      if (instruction) instruction.started = true;
      clearSpeechTimer();
      clearTimeout(watchdog);
      watchdog = setTimeout(checkWatchdog, bound);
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
    watchdog = setTimeout(checkWatchdog, SPEECH_WATCHDOG_MIN_MS);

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
  /** Compass mode to carry into the next session when the nav screen re-renders. */
  compassState: () => LiveNavCompassState;
}

/**
 * Snapshot of the compass for carrying across a nav re-render: heading up or north up,
 * the last map bearing, follow state and orientation grant.
 * app.ts stores it as `navCompass` and passes it back as `LiveNavOptions.restore`.
 */
export interface LiveNavCompassState {
  headingUp: boolean;
  bearing: number;
  /** Undefined while waiting for the first eligible fix. */
  follow: boolean | undefined;
  orientationGranted: boolean;
}

export interface LiveNavOptions {
  /** True while Practice supplies the position (demo location or Simulate drive). */
  simulated?: () => boolean;
  /** Whether the fix is inside the area loaded for this trip. */
  inArea?: (fix: DeviceFix) => boolean;
  /** Compass and follow state of the previous session on the same trip (re-render). */
  restore?: LiveNavCompassState;
  /** The active route, including any reroute since the screen was bound. */
  route?: () => Pick<RouteView, "steps" | "nextStep" | "geometry"> | undefined;
}

/** A device orientation reading older than this no longer counts as "firing". */
const ORIENTATION_FRESH_MS = 3000;
/** Reduced motion: at most one bearing change per second (route-view-ui-plan §6). */
const REDUCED_BEARING_MS = 1000;

const reducedMotion = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
const normalizeBearing = (value: number) => ((value % 360) + 360) % 360;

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
 * The first device fix in the loaded area starts follow unless the user has already panned.
 * Simulate drive starts follow in Practice only. Panning over 12 px pauses follow until
 * Recenter or a tap into heading up. Follow is restored on the same trip in either compass mode.
 */
export function bindLiveNav(root: HTMLElement, handle: MapHandle, routeStart?: readonly [number, number], locationSource: LocationSource = createLocationSource(), initiallyArrived = false, subscribe = locationSource.watchNavigation, options: LiveNavOptions = {}): LiveNavSession {
  // Compass state. `headingUp` is the mode (false = north up). `deviceHeading` is the last
  // orientation reading and `deviceHeadingAt` when it came; `gpsCourse` is the last course
  // from a fix. `fixSource` is the source of the latest fix ("sim"/"demo" mean Practice).
  // `listening` tracks the orientation listener; `asking` blocks taps while a permission
  // request is open.
  let headingUp = false;
  let deviceHeading: number | null = null;
  let deviceHeadingAt = 0;
  let gpsCourse: number | null = null;
  const initial = locationSource.current();
  let fixSource = initial?.fix?.source;
  let listening = false;
  let asking = false;
  let orientationGranted = options.restore?.orientationGranted ?? false;
  /** The bearing last sent to the map. */
  let bearing = 0;
  let bearingAt = Number.NEGATIVE_INFINITY;
  /** Timer for a bearing change held back by the reduced-motion limit. */
  let pendingBearing: ReturnType<typeof setTimeout> | undefined;
  // Undefined keeps the whole-route view until the first eligible fix. A pan records false.
  let follow = options.restore?.follow;
  let destroyed = false;
  let lastPos: LngLat | null = null;
  let arrivalAnnounced = initiallyArrived;
  const cleanups: Array<() => void> = [];

  const compassBtn = root.querySelector<HTMLButtonElement>("[data-compass-toggle]");
  const prompt = root.querySelector<HTMLElement>("[data-compass-prompt]");
  const recenter = root.querySelector<HTMLButtonElement>("[data-recenter]");
  const needle = compassBtn?.querySelector<SVGElement>("svg") ?? null;

  // Practice position: the app says so, or the latest fix came from Simulate drive or demo.
  const practiceActive = () => Boolean(options.simulated?.());
  const simulated = () => practiceActive() || fixSource === "sim" || fixSource === "demo";
  const canCenterOnFix = () => fixSource === "device" || practiceActive();
  const inArea = (fix: DeviceFix, status: "granted" | "outside") => options.inArea?.(fix) ?? (status === "granted");
  const easeDuration = () => (reducedMotion() ? 0 : undefined);

  // Keep the compass available in heading up so the user can always switch back.
  const syncCompassVisibility = () => {
    if (compassBtn) compassBtn.hidden = !(headingUp || orientationApi() || simulated() || gpsCourse != null);
  };

  // Mirrors the mode on the button: aria-pressed, label and tooltip, and the needle angle.
  const syncCompassButton = () => {
    if (!compassBtn) return;
    const label = headingUp ? navCopy.compassHeading : navCopy.compassNorth;
    compassBtn.setAttribute("aria-pressed", headingUp ? "true" : "false");
    compassBtn.setAttribute("aria-label", label);
    compassBtn.title = label;
    // The needle keeps pointing north while the map turns (no transition, so nothing animates under reduced motion).
    if (needle) needle.style.transform = bearing ? `rotate(${-bearing}deg)` : "";
  };

  // Removes the orientation listener (if added) and forgets the last device heading.
  const stopOrientation = () => {
    if (listening) window.removeEventListener("deviceorientation", onOrientation);
    listening = false;
    deviceHeading = null;
  };
  const startOrientation = () => {
    window.addEventListener("deviceorientation", onOrientation);
    listening = true;
  };

  /** Device orientation when it is really firing (never for a simulated position), else the course. */
  const targetBearing = (): number | null => {
    if (!simulated() && deviceHeading != null && Date.now() - deviceHeadingAt <= ORIENTATION_FRESH_MS) return deviceHeading;
    return gpsCourse;
  };

  // Turns the map and records the bearing and time (the reduced-motion limit uses the time).
  const sendBearing = (next: number) => {
    bearing = next;
    bearingAt = Date.now();
    handle.setBearing?.(next);
  };

  /**
   * Brings the map camera in line with the compass mode. North up: bearing 0, pitch 0.
   * Heading up: turn to targetBearing(); a user action also sets the 30 degree tilt
   * (0 under reduced motion). Automatic updates under reduced motion wait until a second
   * has passed since the last bearing change, scheduling one catch-up call; an unchanged
   * bearing from an automatic update is not re-sent. `userAction`: a tap (or Stop) applies at once.
   */
  const applyBearing = (userAction = false) => {
    if (pendingBearing !== undefined) clearTimeout(pendingBearing);
    pendingBearing = undefined;
    if (!headingUp) {
      sendBearing(0);
      handle.setPitch?.(0);
      syncCompassButton();
      return;
    }
    const target = targetBearing();
    // No course yet (first fix, stopped, paused): keep the last bearing, never spin back to 0.
    if (target == null) {
      if (userAction) handle.setPitch?.(reducedMotion() ? 0 : 30);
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
    if (userAction || target !== bearing) sendBearing(target);
    if (userAction) handle.setPitch?.(reducedMotion() ? 0 : 30);
    syncCompassButton();
  };

  // Device orientation listener: stores the heading and turns the map in heading up.
  // Ignored while Practice supplies the position.
  function onOrientation(event: Event) {
    if (simulated()) return;
    const heading = compassHeading(event as OrientationEvent);
    if (heading == null) return;
    deviceHeading = normalizeBearing(heading);
    deviceHeadingAt = Date.now();
    if (headingUp) applyBearing();
  }

  const syncRecenter = () => {
    if (recenter) recenter.hidden = follow !== false;
  };
  const setFollow = (value: boolean) => {
    follow = value;
    syncRecenter();
  };
  const centerOnFollowTarget = () => {
    const target = (canCenterOnFix() ? lastPos : null) ?? routeStart;
    if (target) handle.easeToCenter?.(target, easeDuration());
  };
  // Recenter and a tap into heading up share the same camera target.
  const startFollow = () => {
    setFollow(true);
    centerOnFollowTarget();
  };

  // Back to north up and flat, and stop orientation. Follow is left as it is.
  const northUp = () => {
    headingUp = false;
    stopOrientation();
    if (prompt) prompt.hidden = true;
    applyBearing(true);
    syncCompassVisibility();
  };

  // A tap into heading up requests orientation outside Practice. A refusal shows the prompt
  // and leaves heading up using the course from fixes. A tap back to north up hides the prompt.
  const onCompass = async () => {
    if (asking || destroyed) return;
    if (headingUp) {
      northUp();
      return;
    }
    // Ask for orientation only from this tap, only when it would be used (never in Practice).
    if (!simulated() && orientationApi()) {
      asking = true;
      const allowed = await requestOrientationPermission().finally(() => { asking = false; });
      if (destroyed) return;
      orientationGranted = allowed;
      const practicePosition = simulated();
      if (prompt) prompt.hidden = allowed || practicePosition;
      if (allowed && !practicePosition) startOrientation();
    }
    headingUp = true;
    startFollow();
    applyBearing(true);
  };
  compassBtn?.addEventListener("click", onCompass);
  cleanups.push(() => compassBtn?.removeEventListener("click", onCompass));

  // A re-render restores follow in either mode and keeps the last heading-up bearing.
  // Reattach orientation only after a prior grant, and only outside Practice.
  if (options.restore?.headingUp) {
    headingUp = true;
    bearing = normalizeBearing(options.restore.bearing);
    if (orientationGranted && !simulated() && orientationApi()) startOrientation();
    sendBearing(bearing);
    handle.setPitch?.(reducedMotion() ? 0 : 30);
  }
  if (initial?.fix && canCenterOnFix()) {
    const { lon, lat, heading } = initial.fix;
    if (heading != null && Number.isFinite(heading)) gpsCourse = normalizeBearing(heading);
    if (initial.status === "granted" && inArea(initial.fix, initial.status)) {
      if (follow === undefined && fixSource === "sim") setFollow(true);
      lastPos = [lon, lat];
    }
  }
  syncCompassVisibility();
  syncCompassButton();
  syncRecenter();
  // The new map fits the route on load. Reapply any bearing or center set before then.
  const offReady = handle.onReady?.(() => {
    if (destroyed) return;
    if (headingUp) {
      sendBearing(bearing);
      handle.setPitch?.(reducedMotion() ? 0 : 30);
    }
    if (follow && lastPos && canCenterOnFix()) handle.easeToCenter?.(lastPos, easeDuration());
  });
  if (offReady) cleanups.push(offReady);

  // Dragging the map more than 12 px stops follow and shows the Recenter button.
  const mapEl = root.querySelector<HTMLElement>("[data-map]");
  let panStart: { x: number; y: number; pointerId: number } | null = null;
  const onPanDown = (e: PointerEvent) => {
    if (e.isPrimary) panStart = { x: e.clientX, y: e.clientY, pointerId: e.pointerId };
  };
  const onPanMove = (e: PointerEvent) => {
    if (!panStart || e.pointerId !== panStart.pointerId) return;
    if (Math.hypot(e.clientX - panStart.x, e.clientY - panStart.y) > 12) setFollow(false);
  };
  const onPanEnd = (e: PointerEvent) => {
    if (panStart?.pointerId === e.pointerId) panStart = null;
  };
  mapEl?.addEventListener("pointerdown", onPanDown);
  mapEl?.addEventListener("pointermove", onPanMove);
  mapEl?.addEventListener("lostpointercapture", onPanEnd);
  window.addEventListener("pointerup", onPanEnd, true);
  window.addEventListener("pointercancel", onPanEnd, true);
  cleanups.push(() => {
    mapEl?.removeEventListener("pointerdown", onPanDown);
    mapEl?.removeEventListener("pointermove", onPanMove);
    mapEl?.removeEventListener("lostpointercapture", onPanEnd);
    window.removeEventListener("pointerup", onPanEnd, true);
    window.removeEventListener("pointercancel", onPanEnd, true);
  });

  recenter?.addEventListener("click", startFollow);
  cleanups.push(() => recenter?.removeEventListener("click", startFollow));

  // Handle device fixes and Practice fixes from an active override. Remember the course
  // for heading up, then report to the screen with DOM events: "evacup:nav-fix" (position and
  // progress), "evacup:arrived" (once per arrival) and "evacup:reroute" (off route and not
  // arrived). An "outside" fix (outside the loaded map's area) is reported as a plain fix
  // only, with no progress, arrival or reroute. Follow eases to the snapped position when
  // available, or to the raw fix for Simulate drive and unsnapped positions.
  cleanups.push(subscribe(({ fix, status }) => {
    if (destroyed || !fix) return;
    if (fixSource !== fix.source) {
      lastPos = null;
      gpsCourse = null;
    }
    fixSource = fix.source;
    if (simulated()) {
      if (listening) stopOrientation();
      if (prompt) prompt.hidden = true;
    }
    if (!canCenterOnFix()) return;
    if (typeof fix.heading === "number" && Number.isFinite(fix.heading)) {
      gpsCourse = normalizeBearing(fix.heading);
      if (headingUp) applyBearing();
    }
    syncCompassVisibility();
    const raw: LngLat = [fix.lon, fix.lat];
    const view = root.querySelector(".route-view, [data-nav-route]");
    const detail = { lat: fix.lat, lon: fix.lon, accuracyM: fix.accuracyM };
    if (!inArea(fix, status)) {
      view?.dispatchEvent(new CustomEvent<NavFixDetail>("evacup:nav-fix", { detail }));
      return;
    }
    const route = options.route?.();
    const steps = route?.steps?.length ? route.steps : route ? [route.nextStep] : [];
    const progress = navProgress.getProgress({ steps, routeGeometry: route?.geometry ?? [], position: raw, accuracyM: fix.accuracyM });
    lastPos = fixSource === "sim" ? raw : progress.snappedPosition ?? raw;
    if (follow === undefined && (!simulated() || fixSource === "sim")) setFollow(true);
    if (follow) handle.easeToCenter?.(lastPos, easeDuration());
    view?.dispatchEvent(new CustomEvent<NavFixDetail>("evacup:nav-fix", { detail: { ...detail, ...progress } }));
    if (progress.arrived && !arrivalAnnounced) {
      arrivalAnnounced = true;
      view?.dispatchEvent(new Event("evacup:arrived"));
    }
    if (!progress.arrived) arrivalAnnounced = false;
    if (progress.offRoute && !progress.arrived) view?.dispatchEvent(new CustomEvent("evacup:reroute", { detail }));
  }));

  // The browser may drop the screen lock in the background. Ask again on return while
  // navigation owns the lock. Requests are best effort, including late grants after release.
  const wakeLock = typeof navigator === "undefined" ? undefined : navigator.wakeLock;
  let keepAwake = true;
  let wake: WakeLockSentinel | undefined;
  let askingForWakeLock = false;
  let retryWakeLock = false;
  const requestWakeLock = async () => {
    if (!wakeLock?.request || !keepAwake || document.visibilityState !== "visible" || (wake && !wake.released)) return;
    if (askingForWakeLock) {
      retryWakeLock = true;
      return;
    }
    askingForWakeLock = true;
    try {
      const lock = await wakeLock.request("screen");
      if (keepAwake) wake = lock;
      else await lock.release();
    } catch {
      // A refusal does not interrupt navigation.
    } finally {
      askingForWakeLock = false;
      if (retryWakeLock) {
        retryWakeLock = false;
        void requestWakeLock();
      }
    }
  };
  const onVisibilityChange = () => { void requestWakeLock(); };
  if (wakeLock?.request) {
    document.addEventListener("visibilitychange", onVisibilityChange);
    void requestWakeLock();
  }

  const releaseWakeLock = () => {
    keepAwake = false;
    document.removeEventListener("visibilitychange", onVisibilityChange);
    if (wake && !wake.released) void wake.release().catch(() => undefined);
    wake = undefined;
  };

  return {
    releaseWakeLock,
    northUp,
    compassState: () => ({ headingUp, bearing, follow, orientationGranted }),
    destroy: () => {
      destroyed = true;
      for (const fn of cleanups) fn();
      stopOrientation();
      if (prompt) prompt.hidden = true;
      if (pendingBearing !== undefined) clearTimeout(pendingBearing);
      pendingBearing = undefined;
      releaseWakeLock();
    },
  };
}
