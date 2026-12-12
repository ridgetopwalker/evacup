import type { LngLat } from "../adapter/types";
import type { GeoProvider } from "../location/locationSource";

/** Isolated Geolocation implementation. It never changes the browser's navigator. */
export function createFakeGeolocation(initial: GeolocationPosition) {
  let fix = initial;
  let nextId = 0;
  const watchers = new Map<number, PositionCallback>();
  const geolocation: GeoProvider = {
    getCurrentPosition(success) { success(fix); },
    /** Register the watcher before scheduling its initial delivery in a microtask. */
    watchPosition(success) {
      const id = ++nextId;
      watchers.set(id, success);
      // Allow an immediate clearWatch to cancel delivery of the first fix.
      void Promise.resolve().then(() => watchers.get(id)?.(fix));
      return id;
    },
    clearWatch(id) { watchers.delete(id); },
  };
  return {
    geolocation,
    current: () => fix,
    /** Replace the in-memory fix for future reads and notify the current watchers locally. */
    move(position: GeolocationPosition) {
      fix = position;
      for (const success of watchers.values()) success(fix);
    },
  };
}

/**
 * Build a synthetic browser fix with accuracy in metres.
 * @param point Longitude, latitude in degrees.
 * @param timestamp Milliseconds since the Unix epoch.
 * @param heading Degrees clockwise from north, or null when unavailable.
 * @param speed Metres per second, or null when unavailable.
 */
export function fakePosition(point: LngLat, timestamp: number, heading: number | null = null, speed: number | null = null): GeolocationPosition {
  const values = { longitude: point[0], latitude: point[1], accuracy: 5, heading, speed, altitude: null, altitudeAccuracy: null };
  const coords = { ...values, toJSON: () => values };
  return { coords, timestamp, toJSON: () => ({ coords: values, timestamp }) };
}
