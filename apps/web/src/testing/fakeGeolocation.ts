import type { LngLat } from "../adapter/types";
import type { GeoProvider } from "../location/locationSource";

/** Isolated Geolocation implementation. It never changes the browser's navigator. */
export function createFakeGeolocation(initial: GeolocationPosition) {
  let fix = initial;
  let nextId = 0;
  const watchers = new Map<number, PositionCallback>();
  const geolocation: GeoProvider = {
    getCurrentPosition(success) { success(fix); },
    watchPosition(success) {
      const id = ++nextId;
      watchers.set(id, success);
      void Promise.resolve().then(() => watchers.get(id)?.(fix));
      return id;
    },
    clearWatch(id) { watchers.delete(id); },
  };
  return {
    geolocation,
    current: () => fix,
    move(position: GeolocationPosition) {
      fix = position;
      for (const success of watchers.values()) success(fix);
    },
  };
}

export function fakePosition(point: LngLat, timestamp: number, heading: number | null = null, speed: number | null = null): GeolocationPosition {
  const values = { longitude: point[0], latitude: point[1], accuracy: 5, heading, speed, altitude: null, altitudeAccuracy: null };
  const coords = { ...values, toJSON: () => values };
  return { coords, timestamp, toJSON: () => ({ coords: values, timestamp }) };
}
