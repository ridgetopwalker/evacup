import type { LngLat } from "../adapter/types";

// Browser geolocation options, also used for the app's own timer. `timeout` is the longest
// wait for a fix (15 seconds). `maximumAge` is how old a cached position may be and still be
// accepted (5 minutes). Positions stay on the device; nothing here is sent anywhere.
export const LOCATION_OPTIONS = { enableHighAccuracy: true, timeout: 15_000, maximumAge: 300_000 };
// Coarse/network geolocation options used when choosing the user's area so EvacUp
// accepts any location the device can provide — including a rough cell-tower or Wi-Fi
// fix indoors — without waiting for satellite GPS lock.
export const ROUGH_LOCATION_OPTIONS = { enableHighAccuracy: false, timeout: 15_000, maximumAge: 300_000 };

// A bare position in degrees.
export interface DeviceFix {
  lat: number;
  lon: number;
}

// A position with extras: `accuracyM` (metres; 0 when the browser gave no usable number),
// `heading` (degrees, or null when unknown), a millisecond `timestamp`, and where the fix
// came from: the real device, the Practice "demo" location, or the simulated drive ("sim").
export interface LocationFix extends DeviceFix {
  accuracyM: number;
  heading: number | null;
  speed?: number | null;
  timestamp: number;
  source: "device" | "demo" | "sim";
}

// Outcome of asking for a position. "outside" means a fix was obtained but it lies outside
// the area the loaded map covers; the other non-"granted" values are failure or permission states.
export type LocationStatus = "granted" | "denied" | "unavailable" | "timeout" | "prompt" | "unsupported" | "outside";
// "granted" and "outside" carry a fix; every other status carries none.
export type LocationResult =
  | { status: "granted" | "outside"; fix: LocationFix }
  | { status: Exclude<LocationStatus, "granted" | "outside">; fix?: undefined };

// The three browser geolocation methods used. Practice mode swaps in a fake with this shape.
export type GeoProvider = Pick<Geolocation, "getCurrentPosition" | "watchPosition" | "clearWatch">;
type Listener = (result: LocationResult) => void;

// Map a browser geolocation error code to a status: 1 is permission denied, 3 is timeout,
// anything else (including 2, position unavailable) is "unavailable".
const statusFor = (error: Pick<GeolocationPositionError, "code">): "denied" | "timeout" | "unavailable" =>
  error.code === 1 ? "denied" : error.code === 3 ? "timeout" : "unavailable";

/** Convert a fix to [longitude, latitude] (the order the map and routing code use), or undefined when there is no fix. */
export function coordinates(fix: DeviceFix | null | undefined): LngLat | undefined {
  return fix ? [fix.lon, fix.lat] : undefined;
}

// `isOutside` decides whether a fix counts as "outside" the covered area.
//
// State kept inside the closure:
// - `override`: a fake provider (Practice demo location or simulated drive) that replaces the real one.
// - `latest`: the most recent result published to subscribers.
// - `deviceFix`: the last fix from the real device (never from an override); used to answer
//   a point's own location without asking the browser again.
// - `watcherCount`: how many navigation watchers want live updates; the browser watch runs
//   while it is above zero.
// - `revision`: bumped when the override changes, so a read that started earlier can tell
//   it is out of date and drop its result.
/** The browser and Practice feeds share credentials-free, in-memory position handling. */
export function createLocationSource(isOutside: (fix: LocationFix) => boolean = () => false) {
  let override: { geo: GeoProvider; source: "demo" | "sim" } | undefined;
  let latest: LocationResult | undefined;
  let deviceFix: LocationFix | undefined;
  const listeners = new Set<Listener>();
  let watcherCount = 0;
  let stopWatch: (() => void) | undefined;
  let revision = 0;
  const geo = () => typeof navigator === "undefined" ? undefined : navigator.geolocation;
  const publish = (result: LocationResult) => {
    latest = result;
    for (const listener of listeners) listener(result);
    return result;
  };

  // Current geolocation permission. Asking never shows a prompt. Browsers without the
  // Permissions API (or any error) report "prompt".
  async function permission(): Promise<"granted" | "prompt" | "denied" | "unsupported"> {
    if (!geo()?.getCurrentPosition) return "unsupported";
    try {
      return (await navigator.permissions?.query({ name: "geolocation" }))?.state ?? "prompt";
    } catch {
      return "prompt";
    }
  }

  // Turn a browser position into a result. Non-finite or out-of-range coordinates give
  // "unavailable". Otherwise it is "outside" or "granted", depending on `isOutside`.
  function interpret(position: GeolocationPosition, source: LocationFix["source"]): LocationResult {
    const { latitude, longitude, accuracy, heading, speed } = position.coords;
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude) ||
      Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return { status: "unavailable" };
    const fix: LocationFix = { lat: latitude, lon: longitude, accuracyM: Number.isFinite(accuracy) ? accuracy : 0,
      heading, speed: typeof speed === "number" && Number.isFinite(speed) ? speed : null,
      timestamp: position.timestamp, source };
    return { status: isOutside(fix) ? "outside" : "granted", fix };
  }

  // One-off read. "tap" is the user asking and may show the browser prompt. "granted-only"
  // asks only when permission is already granted, and otherwise returns the permission
  // state without prompting. If the override changed while waiting (revision check), the
  // stale answer is dropped and the latest known result is returned instead.
  async function read(
    request: "tap" | "granted-only",
    onRequest?: () => void,
    opts?: { rough?: boolean },
  ): Promise<LocationResult> {
    const start = revision;
    if (!override && request === "granted-only") {
      const status = await permission();
      if (start !== revision) return latest ?? { status: "prompt" };
      if (status !== "granted") {
        if (status === "denied") {
          deviceFix = undefined;
          if (latest?.fix) latest = undefined;
        }
        return { status };
      }
    }
    const provider = override?.geo ?? geo();
    if (!provider?.getCurrentPosition) return { status: "unsupported" };
    const source = override?.source ?? "device";
    onRequest?.();
    const options = opts?.rough ? ROUGH_LOCATION_OPTIONS : LOCATION_OPTIONS;
    const result = await readPosition(provider, source, options);
    if (start !== revision) return latest ?? { status: "prompt" };
    if (source === "device") deviceFix = result.fix;
    return publish(result);
  }

  // One position request that always settles: it resolves with the position, an error status,
  // or "timeout" from the app's own timer, whichever happens first.
  function readPosition(
    provider: GeoProvider,
    source: LocationFix["source"],
    options: PositionOptions = LOCATION_OPTIONS,
  ): Promise<LocationResult> {
    return new Promise((resolve) => {
      let done = false;
      const finish = (result: LocationResult) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve(result);
      };
      const timer = setTimeout(() => finish({ status: "timeout" }), options.timeout ?? LOCATION_OPTIONS.timeout);
      try {
        provider.getCurrentPosition(
          (position) => finish(interpret(position, source)),
          (error) => finish({ status: statusFor(error) }),
          options,
        );
      } catch {
        finish({ status: "unavailable" });
      }
    });
  }

  // Location used to stamp a saved point. It only uses an existing permission grant (it never
  // prompts) and reuses a real-device fix up to `maximumAge` old. With no recent real fix, it
  // returns nothing while a demo or simulated override is active, so a fake location is not
  // saved with a point; otherwise it reads the device once.
  /** A point's own location can only come from the browser with an existing grant. */
  async function pointLocation(): Promise<LngLat | undefined> {
    if (await permission() !== "granted") return undefined;
    if (deviceFix && Date.now() - deviceFix.timestamp <= LOCATION_OPTIONS.maximumAge) return coordinates(deviceFix);
    if (override) return undefined;
    const provider = geo();
    if (!provider) return undefined;
    const { fix } = await readPosition(provider, "device");
    return coordinates(fix);
  }

  // Navigation watching. `watchRevision` lets a delayed permission check notice that the
  // watch was restarted or stopped meanwhile.
  let watchRevision = 0;
  // Restart or stop the browser watch to match the current need. With `allowPrompt` false and
  // no override, the watch starts only if permission is already granted.
  function syncWatch(allowPrompt = true) {
    const changing = ++watchRevision;
    stopWatch?.();
    stopWatch = undefined;
    if (!watcherCount) return;
    if (override || allowPrompt) startWatch();
    else void permission().then((status) => {
      if (changing === watchRevision && status === "granted") startWatch();
    });
  }

  // Start the provider's watch. Each update becomes a published result; a watch error clears
  // the stored device fix and publishes the failure status.
  function startWatch() {
    const provider = override?.geo ?? geo();
    const source = override?.source ?? "device";
    if (!provider?.watchPosition) return;
    let active = true;
    try {
      const id = provider.watchPosition(
        (position) => {
          if (!active) return;
          const result = interpret(position, source);
          if (source === "device") deviceFix = result.fix;
          publish(result);
        },
        (error) => {
          if (!active) return;
          if (source === "device") deviceFix = undefined;
          publish({ status: statusFor(error) });
        },
        LOCATION_OPTIONS,
      );
      stopWatch = () => {
        active = false;
        provider.clearWatch?.(id);
      };
    } catch {
      publish({ status: "unavailable" });
    }
  }

  // Listen for every published result. Returns the function that removes the listener.
  function subscribe(listener: Listener) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  }

  // Count one more navigation watcher (the first one starts the watch). Returns the
  // function that releases it; the last release stops the watch.
  function startNavigationWatch(allowPrompt = true) {
    watcherCount += 1;
    if (watcherCount === 1) syncWatch(allowPrompt);
    return () => {
      watcherCount -= 1;
      if (!watcherCount) syncWatch();
    };
  }

  // Public API of the location source.
  return {
    permission,
    read,
    pointLocation,
    current: () => latest,
    subscribe,
    startNavigationWatch,
    // Subscribe and start watching in one call; the returned function undoes both.
    watchNavigation(listener: Listener, allowPrompt = true) {
      const unsubscribe = subscribe(listener);
      const stop = startNavigationWatch(allowPrompt);
      return () => {
        unsubscribe();
        stop();
      };
    },
    // Swap in (or remove) a fake provider. This forgets the latest result, invalidates reads
    // already in flight, and restarts the watch without prompting.
    setOverride(provider?: { geo: GeoProvider; source: "demo" | "sim" }) {
      if (provider?.geo === override?.geo && provider?.source === override?.source) return;
      override = provider;
      latest = undefined;
      revision += 1;
      syncWatch(false);
    },
    /** A Practice fix enters by the same conversion and subscriber dispatch as a browser fix. */
    acceptOverrideFix(position: GeolocationPosition) {
      if (override && watcherCount === 0) publish(interpret(position, override.source));
    },
  };
}

export type LocationSource = ReturnType<typeof createLocationSource>;
