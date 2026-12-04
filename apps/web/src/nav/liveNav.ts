import type { MapHandle } from "../ui/map";
import { navCopy } from "./navCopy";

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

export interface LiveNavSession {
  destroy: () => void;
}

/**
 * Heading-up / follow-me for the route map.
 * Location and orientation stay in the browser. Nothing is sent to a server.
 */
export function bindLiveNav(root: HTMLElement, handle: MapHandle, routeStart?: readonly [number, number]): LiveNavSession {
  let headingUp = false;
  let deviceHeading: number | null = null;
  let gpsCourse: number | null = null;
  let follow = true;
  let wake: WakeLockSentinel | null = null;
  let geoId: number | null = null;
  const cleanups: Array<() => void> = [];

  const compassBtn = root.querySelector<HTMLButtonElement>("[data-compass-toggle]");
  const prompt = root.querySelector<HTMLElement>("[data-compass-prompt]");
  const recenter = root.querySelector<HTMLButtonElement>("[data-recenter]");
  const voiceBtn = root.querySelector<HTMLButtonElement>("[data-voice-toggle]");

  const applyBearing = () => {
    if (!headingUp) {
      handle.setBearing?.(0);
      handle.setPitch?.(0);
      if (compassBtn) {
        compassBtn.textContent = navCopy.compassHeading;
        compassBtn.setAttribute("aria-pressed", "false");
      }
      return;
    }
    const bearing = deviceHeading ?? gpsCourse ?? 0;
    handle.setBearing?.(bearing);
    handle.setPitch?.(30);
    if (compassBtn) {
      compassBtn.textContent = navCopy.compassNorth;
      compassBtn.setAttribute("aria-pressed", "true");
    }
  };

  const onOrientation = (event: Event) => {
    const heading = compassHeading(event as OrientationEvent);
    if (heading == null) return;
    deviceHeading = heading;
    if (headingUp) applyBearing();
  };

  const onCompass = async () => {
    if (!headingUp) {
      if (prompt) prompt.hidden = false;
      const allowed = await requestOrientationPermission();
      if (prompt) prompt.hidden = true;
      if (!allowed) {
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

  const onRecenter = () => {
    follow = true;
    if (routeStart) handle.easeToCenter?.(routeStart);
  };
  recenter?.addEventListener("click", onRecenter);
  cleanups.push(() => recenter?.removeEventListener("click", onRecenter));

  if (typeof navigator !== "undefined" && "geolocation" in navigator) {
    geoId = navigator.geolocation.watchPosition(
      (pos) => {
        if (typeof pos.coords.heading === "number" && Number.isFinite(pos.coords.heading)) {
          gpsCourse = pos.coords.heading;
          if (headingUp && deviceHeading == null) applyBearing();
        }
        if (follow) handle.easeToCenter?.([pos.coords.longitude, pos.coords.latitude]);
      },
      () => undefined,
      { enableHighAccuracy: true, maximumAge: 2000 },
    );
  }

  if (typeof navigator !== "undefined" && "wakeLock" in navigator) {
    void navigator.wakeLock
      .request("screen")
      .then((lock) => {
        wake = lock;
      })
      .catch(() => undefined);
  }

  const refreshVoice = () => {
    const voices = localVoices();
    if (!voiceBtn) return;
    if (!voices.length) {
      voiceBtn.hidden = true;
      return;
    }
    voiceBtn.hidden = false;
    const on = localStorage.getItem(VOICE_KEY) === "1";
    voiceBtn.setAttribute("aria-pressed", on ? "true" : "false");
  };
  if (typeof speechSynthesis !== "undefined") {
    speechSynthesis.addEventListener("voiceschanged", refreshVoice);
    cleanups.push(() => speechSynthesis.removeEventListener("voiceschanged", refreshVoice));
  }
  const onVoice = () => {
    const voices = localVoices();
    if (!voices.length) return;
    const next = localStorage.getItem(VOICE_KEY) !== "1";
    localStorage.setItem(VOICE_KEY, next ? "1" : "0");
    voiceBtn?.setAttribute("aria-pressed", next ? "true" : "false");
  };
  voiceBtn?.addEventListener("click", onVoice);
  cleanups.push(() => voiceBtn?.removeEventListener("click", onVoice));
  refreshVoice();

  return {
    destroy: () => {
      for (const fn of cleanups) fn();
      window.removeEventListener("deviceorientation", onOrientation);
      if (geoId != null && typeof navigator !== "undefined") navigator.geolocation.clearWatch(geoId);
      void wake?.release().catch(() => undefined);
    },
  };
}
