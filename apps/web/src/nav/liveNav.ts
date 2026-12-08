import { createLocationSource, type LocationSource } from "../location/locationSource";
import type { MapHandle } from "../ui/map";
import { navProgress, type NavProgress } from "./navProgress";

const VOICE_KEY = "evacup.nav.voice.v1";

// iOS Safari reports a compass heading as `webkitCompassHeading`; other browsers give `alpha`.
type OrientationEvent = DeviceOrientationEvent & { webkitCompassHeading?: number };

// Compass heading in degrees clockwise from north, or null when the event has no usable value.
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

// iOS requires an explicit permission request for motion and orientation; other browsers
// have no such API and are treated as allowed. A rejected request counts as not allowed.
async function requestOrientationPermission(): Promise<boolean> {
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

// Payload of the "evacup:nav-fix" event: the fix plus any progress fields. An "outside"
// fix carries only the position and accuracy.
export type NavFixDetail = { lat: number; lon: number; accuracyM: number } & Partial<NavProgress>;

// Handle returned by bindLiveNav. `releaseWakeLock` lets the screen sleep again without
// tearing down the rest of the session.
export interface LiveNavSession {
  destroy: () => void;
  releaseWakeLock: () => void;
}

/**
 * Heading-up / follow-me for the route map.
 * Location and orientation stay in the browser. Nothing is sent to a server.
 */
export function bindLiveNav(root: HTMLElement, handle: MapHandle, routeStart?: readonly [number, number], locationSource: LocationSource = createLocationSource(), initiallyArrived = false, subscribe = locationSource.watchNavigation): LiveNavSession {
  // Session state. `headingUp` is compass mode (map rotates with the phone), `follow` keeps
  // the map centred on the user, `lastPos` is the last (snapped) position, and
  // `arrivalAnnounced` makes sure "arrived" fires once per arrival.
  let headingUp = false;
  let deviceHeading: number | null = null;
  let gpsCourse: number | null = null;
  // Auto-follow starts off, and live position updates never turn it on. It is set only when
  // the user taps Recenter, which is shown after a pan of more than 12 px. GO NOW fits the whole route.
  let follow = false;
  let destroyed = false;
  let lastPos: [number, number] | null = null;
  let wake: WakeLockSentinel | null = null;
  let arrivalAnnounced = initiallyArrived;
  const cleanups: Array<() => void> = [];

  const compassBtn = root.querySelector<HTMLButtonElement>("[data-compass-toggle]");
  const prompt = root.querySelector<HTMLElement>("[data-compass-prompt]");
  const recenter = root.querySelector<HTMLButtonElement>("[data-recenter]");

  if (compassBtn && typeof DeviceOrientationEvent === "undefined") compassBtn.hidden = true;
  if (recenter) recenter.hidden = true;

  // Apply compass mode to the map. Off: north up and flat. On: rotate to the device heading
  // (or the GPS course if there is no compass reading) and tilt 30 degrees, unless the
  // user prefers reduced motion.
  const applyBearing = () => {
    if (!headingUp) {
      handle.setBearing?.(0);
      handle.setPitch?.(0);
      compassBtn?.setAttribute("aria-pressed", "false");
      return;
    }
    const bearing = deviceHeading ?? gpsCourse ?? 0;
    handle.setBearing?.(bearing);
    const reduced = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
    handle.setPitch?.(reduced ? 0 : 30);
    compassBtn?.setAttribute("aria-pressed", "true");
  };

  const onOrientation = (event: Event) => {
    const heading = compassHeading(event as OrientationEvent);
    if (heading == null) return;
    deviceHeading = heading;
    if (headingUp) applyBearing();
  };

  // Toggle compass mode. Turning it on first asks for orientation permission; if that is
  // refused the prompt text is shown and the map stays north up.
  const onCompass = async () => {
    if (!headingUp) {
      const allowed = await requestOrientationPermission();
      if (destroyed) return;
      if (!allowed) {
        if (prompt) prompt.hidden = false;
        headingUp = false;
        applyBearing();
        return;
      }
      headingUp = true;
      window.addEventListener("deviceorientation", onOrientation);
    } else {
      headingUp = false;
      window.removeEventListener("deviceorientation", onOrientation);
    }
    applyBearing();
  };
  compassBtn?.addEventListener("click", onCompass);
  cleanups.push(() => compassBtn?.removeEventListener("click", onCompass));

  const mapEl = root.querySelector<HTMLElement>("[data-map]");
  // Dragging the map more than 12 px stops auto-follow and shows the Recenter button.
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
    if (target) handle.easeToCenter?.(target);
  };
  recenter?.addEventListener("click", onRecenter);
  cleanups.push(() => recenter?.removeEventListener("click", onRecenter));

  // Handle every position update. It remembers the GPS course, then reports to the screen with
  // DOM events: "evacup:nav-fix" (position and progress), "evacup:arrived" (once per arrival)
  // and "evacup:reroute" (off route and not arrived). An "outside" fix (outside the loaded
  // map's area) is reported as a plain fix only, with no progress, arrival or reroute.
  cleanups.push(subscribe(({ fix, status }) => {
    if (destroyed || !fix) return;
    if (typeof fix.heading === "number" && Number.isFinite(fix.heading)) {
      gpsCourse = fix.heading;
      if (headingUp && deviceHeading == null) applyBearing();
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
    if (follow) handle.easeToCenter?.(lastPos);
    view?.dispatchEvent(new CustomEvent<NavFixDetail>("evacup:nav-fix", { detail: { ...detail, ...progress } }));
    if (progress.arrived && !arrivalAnnounced) {
      arrivalAnnounced = true;
      view?.dispatchEvent(new Event("evacup:arrived"));
    }
    if (!progress.arrived) arrivalAnnounced = false;
    if (progress.offRoute && !progress.arrived) view?.dispatchEvent(new CustomEvent("evacup:reroute", { detail }));
  }));

  // Ask the browser to keep the screen on while navigating. This is best effort: a refusal
  // is ignored, and a lock granted after the session was destroyed is released at once.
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
    destroy: () => {
      destroyed = true;
      for (const fn of cleanups) fn();
      window.removeEventListener("deviceorientation", onOrientation);
      void wake?.release().catch(() => undefined);
    },
  };
}
