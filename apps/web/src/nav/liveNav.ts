import type { MapHandle } from "../ui/map";
import { navProgress } from "./navProgress";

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

export interface LiveNavSession {
  destroy: () => void;
  releaseWakeLock: () => void;
}

/**
 * Heading-up / follow-me for the route map.
 * Location and orientation stay in the browser. Nothing is sent to a server.
 */
export function bindLiveNav(root: HTMLElement, handle: MapHandle, routeStart?: readonly [number, number]): LiveNavSession {
  let headingUp = false;
  let deviceHeading: number | null = null;
  let gpsCourse: number | null = null;
  // Do not auto-follow until a live position exists; GO NOW fits the whole route.
  let follow = false;
  let destroyed = false;
  let lastPos: [number, number] | null = null;
  let wake: WakeLockSentinel | null = null;
  let geoId: number | null = null;
  const cleanups: Array<() => void> = [];

  const compassBtn = root.querySelector<HTMLButtonElement>("[data-compass-toggle]");
  const prompt = root.querySelector<HTMLElement>("[data-compass-prompt]");
  const recenter = root.querySelector<HTMLButtonElement>("[data-recenter]");

  if (compassBtn && typeof DeviceOrientationEvent === "undefined") compassBtn.hidden = true;
  if (recenter) recenter.hidden = true;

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

  if (typeof navigator !== "undefined" && navigator.geolocation?.watchPosition) {
    geoId = navigator.geolocation.watchPosition(
      (pos) => {
        if (destroyed) return;
        if (typeof pos.coords.heading === "number" && Number.isFinite(pos.coords.heading)) {
          gpsCourse = pos.coords.heading;
          if (headingUp && deviceHeading == null) applyBearing();
        }
        const raw: [number, number] = [pos.coords.longitude, pos.coords.latitude];
        const progress = navProgress.getProgress({
          steps: [],
          routeGeometry: [],
          position: raw,
          accuracyM: pos.coords.accuracy,
        });
        lastPos = progress.snappedPosition ? [progress.snappedPosition[0], progress.snappedPosition[1]] : raw;
        if (follow) handle.easeToCenter?.(lastPos);
        const view = root.querySelector(".route-view");
        // Start-card 50 m auto-close (tabs layout). Coordinates stay in the browser.
        view?.dispatchEvent(
          new CustomEvent("evacup:nav-fix", {
            detail: { lat: raw[1], lon: raw[0], accuracyM: Number.isFinite(pos.coords.accuracy) ? pos.coords.accuracy : 0 },
          }),
        );
        if (progress.arrived) view?.dispatchEvent(new Event("evacup:arrived"));
        if (progress.offRoute) {
          view?.dispatchEvent(
            new CustomEvent("evacup:reroute", {
              detail: {
                lat: pos.coords.latitude,
                lon: pos.coords.longitude,
                accuracyM: Number.isFinite(pos.coords.accuracy) ? pos.coords.accuracy : 0,
              },
            }),
          );
        }
      },
      () => undefined,
      { enableHighAccuracy: true, maximumAge: 2000 },
    );
  }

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
      if (geoId != null && typeof navigator !== "undefined") navigator.geolocation.clearWatch(geoId);
      void wake?.release().catch(() => undefined);
    },
  };
}
