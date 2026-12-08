import { createLocationSource, type LocationSource } from "../location/locationSource";
import type { MapHandle } from "../ui/map";
import { navCopy } from "./navCopy";
import { navProgress, type NavProgress } from "./navProgress";

const VOICE_KEY = "evacup.nav.voice.v1";

type OrientationEvent = DeviceOrientationEvent & { webkitCompassHeading?: number };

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

export function localVoices(): SpeechSynthesisVoice[] {
  if (typeof speechSynthesis === "undefined") return [];
  return speechSynthesis.getVoices().filter((voice) => voice.localService === true);
}

/**
 * Spoken-directions toggle (local voices only). Hides the control and row when no
 * `localService === true` voice exists. Works on both nav and Details. Returns cleanup.
 */
export function bindVoiceToggle(root: HTMLElement): () => void {
  const voiceBtn = root.querySelector<HTMLButtonElement>("[data-voice-toggle]");
  const voiceRow = root.querySelector<HTMLElement>("[data-voice-row]");
  if (!voiceBtn) return () => undefined;

  const isSwitch = () => voiceBtn.getAttribute("role") === "switch";
  const syncState = (on: boolean) => {
    if (isSwitch()) {
      voiceBtn.setAttribute("aria-checked", on ? "true" : "false");
      voiceBtn.classList.toggle("off", !on);
    } else {
      voiceBtn.setAttribute("aria-pressed", on ? "true" : "false");
    }
  };

  const refreshVoice = () => {
    const voices = localVoices();
    if (!voices.length) {
      voiceBtn.hidden = true;
      if (voiceRow) voiceRow.hidden = true;
      return;
    }
    voiceBtn.hidden = false;
    if (voiceRow) voiceRow.hidden = false;
    let on = false;
    try {
      on = localStorage.getItem(VOICE_KEY) === "1";
    } catch {
      on = false;
    }
    syncState(on);
  };

  const onVoice = () => {
    const voices = localVoices();
    if (!voices.length) return;
    let next = true;
    try {
      next = localStorage.getItem(VOICE_KEY) !== "1";
      localStorage.setItem(VOICE_KEY, next ? "1" : "0");
    } catch {
      const curr = isSwitch() ? voiceBtn.getAttribute("aria-checked") === "true" : voiceBtn.getAttribute("aria-pressed") === "true";
      next = !curr;
    }
    syncState(next);
  };

  const cleanups: Array<() => void> = [];
  if (typeof speechSynthesis !== "undefined") {
    speechSynthesis.addEventListener("voiceschanged", refreshVoice);
    cleanups.push(() => speechSynthesis.removeEventListener("voiceschanged", refreshVoice));
  }
  voiceBtn.addEventListener("click", onVoice);
  cleanups.push(() => voiceBtn.removeEventListener("click", onVoice));
  refreshVoice();
  return () => {
    for (const fn of cleanups) fn();
  };
}

export type NavFixDetail = { lat: number; lon: number; accuracyM: number } & Partial<NavProgress>;

export interface LiveNavSession {
  destroy: () => void;
  releaseWakeLock: () => void;
  /** Back to north up (bearing 0, pitch 0). Simulate drive Stop uses this. */
  northUp: () => void;
  /** Compass mode to carry into the next session when the nav screen re-renders. */
  compassState: () => LiveNavCompassState;
}

export interface LiveNavCompassState {
  headingUp: boolean;
  bearing: number;
  follow: boolean;
}

export interface LiveNavOptions {
  /** True while Practice supplies the position (demo location or Simulate drive). */
  simulated?: () => boolean;
  /** Compass mode of the previous session on the same trip (re-render). */
  restore?: LiveNavCompassState;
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
 */
export function bindLiveNav(root: HTMLElement, handle: MapHandle, routeStart?: readonly [number, number], locationSource: LocationSource = createLocationSource(), initiallyArrived = false, subscribe = locationSource.watchNavigation, options: LiveNavOptions = {}): LiveNavSession {
  let headingUp = false;
  let deviceHeading: number | null = null;
  let deviceHeadingAt = 0;
  let gpsCourse: number | null = null;
  let fixSource = locationSource.current()?.fix?.source;
  let listening = false;
  let asking = false;
  /** The bearing last sent to the map. */
  let bearing = 0;
  let bearingAt = Number.NEGATIVE_INFINITY;
  let pendingBearing: ReturnType<typeof setTimeout> | undefined;
  // Do not auto-follow until a live position exists; GO NOW fits the whole route.
  let follow = false;
  let destroyed = false;
  let lastPos: [number, number] | null = null;
  let wake: WakeLockSentinel | null = null;
  let arrivalAnnounced = initiallyArrived;
  const cleanups: Array<() => void> = [];

  const compassBtn = root.querySelector<HTMLButtonElement>("[data-compass-toggle]");
  const prompt = root.querySelector<HTMLElement>("[data-compass-prompt]");
  const recenter = root.querySelector<HTMLButtonElement>("[data-recenter]");
  const needle = compassBtn?.querySelector<SVGElement>("svg") ?? null;

  const simulated = () => Boolean(options.simulated?.()) || fixSource === "sim" || fixSource === "demo";
  const easeDuration = () => (reducedMotion() ? 0 : undefined);

  /** Show the compass only when it can work: orientation, or a course from fixes. */
  const syncCompassVisibility = () => {
    if (!compassBtn) return;
    const geolocation = typeof navigator !== "undefined" && Boolean(navigator.geolocation);
    compassBtn.hidden = !(orientationApi() || geolocation || simulated() || gpsCourse != null);
  };

  const syncCompassButton = () => {
    if (!compassBtn) return;
    const label = headingUp ? navCopy.compassHeading : navCopy.compassNorth;
    compassBtn.setAttribute("aria-pressed", headingUp ? "true" : "false");
    compassBtn.setAttribute("aria-label", label);
    compassBtn.title = label;
    // The needle keeps pointing north while the map turns (no transition, so nothing animates under reduced motion).
    if (needle) needle.style.transform = bearing ? `rotate(${-bearing}deg)` : "";
  };

  const stopOrientation = () => {
    if (listening) window.removeEventListener("deviceorientation", onOrientation);
    listening = false;
    deviceHeading = null;
  };

  /** Device orientation when it is really firing (never for a simulated position), else the course. */
  const targetBearing = (): number | null => {
    if (!simulated() && deviceHeading != null && Date.now() - deviceHeadingAt <= ORIENTATION_FRESH_MS) return deviceHeading;
    return gpsCourse;
  };

  const sendBearing = (next: number) => {
    bearing = next;
    bearingAt = Date.now();
    handle.setBearing?.(next);
  };

  /** `userAction`: a tap (or Stop) applies at once; automatic updates are throttled under reduced motion. */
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
    if (recenter) recenter.hidden = true;
    if (lastPos) handle.easeToCenter?.(lastPos, easeDuration());
  };

  const onCompass = async () => {
    if (asking) return;
    if (headingUp) {
      headingUp = false;
      stopOrientation();
      applyBearing(true);
      return;
    }
    // Ask for orientation only from this tap, only when it would be used (never in Practice).
    if (!simulated() && orientationApi()) {
      asking = true;
      const allowed = await requestOrientationPermission().finally(() => { asking = false; });
      if (destroyed || headingUp) return;
      if (allowed && !simulated()) {
        if (!listening) window.addEventListener("deviceorientation", onOrientation);
        listening = true;
      } else if (!allowed && prompt) {
        // Without orientation, heading up still works from the course of the fixes.
        prompt.hidden = false;
      }
    }
    headingUp = true;
    startFollow();
    applyBearing(true);
  };
  compassBtn?.addEventListener("click", onCompass);
  cleanups.push(() => compassBtn?.removeEventListener("click", onCompass));

  // Same trip, new screen render: keep heading up and the last bearing (no spin back to 0).
  // Orientation was allowed by the earlier tap; adding the listener again never prompts.
  if (options.restore?.headingUp) {
    headingUp = true;
    follow = options.restore.follow;
    bearing = normalizeBearing(options.restore.bearing);
    if (!simulated() && orientationApi()) {
      window.addEventListener("deviceorientation", onOrientation);
      listening = true;
    }
    const restoreCamera = () => {
      if (destroyed || !headingUp) return;
      sendBearing(bearing);
      handle.setPitch?.(reducedMotion() ? 0 : 30);
    };
    restoreCamera();
    // The new map fits the route on load (bearing 0): turn it again once it is ready.
    const offReady = handle.onReady?.(() => restoreCamera());
    if (offReady) cleanups.push(offReady);
  }
  syncCompassVisibility();
  syncCompassButton();

  const northUp = () => {
    headingUp = false;
    stopOrientation();
    applyBearing(true);
  };

  const mapEl = root.querySelector<HTMLElement>("[data-map]");
  let panStart: { x: number; y: number } | null = null;
  const onPanDown = (e: PointerEvent) => {
    panStart = { x: e.clientX, y: e.clientY };
  };
  const onPanMove = (e: PointerEvent) => {
    if (!panStart) return;
    if (Math.hypot(e.clientX - panStart.x, e.clientY - panStart.y) > 12) {
      follow = false;
      if (recenter) recenter.hidden = false;
    }
  };
  const onPanUp = () => {
    panStart = null;
  };
  mapEl?.addEventListener("pointerdown", onPanDown);
  mapEl?.addEventListener("pointermove", onPanMove);
  mapEl?.addEventListener("pointerup", onPanUp);
  cleanups.push(() => {
    mapEl?.removeEventListener("pointerdown", onPanDown);
    mapEl?.removeEventListener("pointermove", onPanMove);
    mapEl?.removeEventListener("pointerup", onPanUp);
  });

  const onRecenter = () => {
    follow = true;
    if (recenter) recenter.hidden = true;
    const target = lastPos ?? routeStart;
    // Recenter restores follow and keeps the current compass mode.
    if (target) handle.easeToCenter?.(target, easeDuration());
  };
  recenter?.addEventListener("click", onRecenter);
  cleanups.push(() => recenter?.removeEventListener("click", onRecenter));

  cleanups.push(subscribe(({ fix, status }) => {
    if (destroyed || !fix) return;
    fixSource = fix.source;
    // A simulated position never listens to the real device orientation.
    if (simulated() && listening) stopOrientation();
    if (typeof fix.heading === "number" && Number.isFinite(fix.heading)) {
      const hadCourse = gpsCourse != null;
      gpsCourse = normalizeBearing(fix.heading);
      if (!hadCourse) syncCompassVisibility();
      if (headingUp) applyBearing();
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
    lastPos = progress.snappedPosition ? [progress.snappedPosition[0], progress.snappedPosition[1]] : raw;
    if (follow) handle.easeToCenter?.(lastPos, easeDuration());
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

  cleanups.push(bindVoiceToggle(root));

  const releaseWakeLock = () => {
    void wake?.release().catch(() => undefined);
    wake = null;
  };

  return {
    releaseWakeLock,
    northUp,
    compassState: () => ({ headingUp, bearing, follow }),
    destroy: () => {
      destroyed = true;
      for (const fn of cleanups) fn();
      stopOrientation();
      if (pendingBearing !== undefined) clearTimeout(pendingBearing);
      pendingBearing = undefined;
      void wake?.release().catch(() => undefined);
    },
  };
}
