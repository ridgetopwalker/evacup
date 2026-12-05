import type { LngLat } from "../adapter/types";

export const LOCATION_OPTIONS = { enableHighAccuracy: true, timeout: 15_000, maximumAge: 300_000 };

export interface DeviceFix {
  lat: number;
  lon: number;
}

export interface LocationFix extends DeviceFix {
  accuracyM: number;
  heading: number | null;
  timestamp: number;
  source: "device" | "demo" | "sim";
}

export type LocationStatus = "granted" | "denied" | "unavailable" | "timeout" | "prompt" | "unsupported" | "outside";
export type LocationResult =
  | { status: "granted" | "outside"; fix: LocationFix }
  | { status: Exclude<LocationStatus, "granted" | "outside">; fix?: undefined };

export type GeoProvider = Pick<Geolocation, "getCurrentPosition" | "watchPosition" | "clearWatch">;
type Listener = (result: LocationResult) => void;

const statusFor = (error: Pick<GeolocationPositionError, "code">): "denied" | "timeout" | "unavailable" =>
  error.code === 1 ? "denied" : error.code === 3 ? "timeout" : "unavailable";

export function coordinates(fix: DeviceFix | null | undefined): LngLat | undefined {
  return fix ? [fix.lon, fix.lat] : undefined;
}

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

  async function permission(): Promise<"granted" | "prompt" | "denied" | "unsupported"> {
    if (!geo()?.getCurrentPosition) return "unsupported";
    try {
      return (await navigator.permissions?.query({ name: "geolocation" }))?.state ?? "prompt";
    } catch {
      return "prompt";
    }
  }

  function interpret(position: GeolocationPosition, source: LocationFix["source"]): LocationResult {
    const { latitude, longitude, accuracy, heading } = position.coords;
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude) ||
      Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return { status: "unavailable" };
    const fix = { lat: latitude, lon: longitude, accuracyM: Number.isFinite(accuracy) ? accuracy : 0,
      heading, timestamp: position.timestamp, source };
    return { status: isOutside(fix) ? "outside" : "granted", fix };
  }

  async function read(request: "tap" | "granted-only", onRequest?: () => void): Promise<LocationResult> {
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
    const result = await readPosition(provider, source);
    if (start !== revision) return latest ?? { status: "prompt" };
    if (source === "device") deviceFix = result.fix;
    return publish(result);
  }

  function readPosition(provider: GeoProvider, source: LocationFix["source"]): Promise<LocationResult> {
    return new Promise((resolve) => {
      let done = false;
      const finish = (result: LocationResult) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve(result);
      };
      const timer = setTimeout(() => finish({ status: "timeout" }), LOCATION_OPTIONS.timeout);
      try {
        provider.getCurrentPosition(
          (position) => finish(interpret(position, source)),
          (error) => finish({ status: statusFor(error) }),
          LOCATION_OPTIONS,
        );
      } catch {
        finish({ status: "unavailable" });
      }
    });
  }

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

  let watchRevision = 0;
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

  function subscribe(listener: Listener) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  }

  function startNavigationWatch(allowPrompt = true) {
    watcherCount += 1;
    if (watcherCount === 1) syncWatch(allowPrompt);
    return () => {
      watcherCount -= 1;
      if (!watcherCount) syncWatch();
    };
  }

  return {
    permission,
    read,
    pointLocation,
    current: () => latest,
    subscribe,
    startNavigationWatch,
    watchNavigation(listener: Listener, allowPrompt = true) {
      const unsubscribe = subscribe(listener);
      const stop = startNavigationWatch(allowPrompt);
      return () => {
        unsubscribe();
        stop();
      };
    },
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
