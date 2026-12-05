import { vi } from "vitest";
import type { LngLat } from "../src/adapter/types";
import { fakePosition } from "../src/testing/fakeGeolocation";

export type Status = "granted" | "denied" | "prompt";

export function geoStub(permissionState: Status | "missing" | "unsupported", automatic?: LngLat) {
  let time = 0;
  let request: { ok: PositionCallback; error?: PositionErrorCallback | null } | undefined;
  let nextWatch: LngLat | undefined;
  const watchers = new Map<number, PositionCallback>();
  let nextWatchId = 0;
  const fix = (point: LngLat) => fakePosition(point, Date.now() + ++time);
  const read = vi.fn<Geolocation["getCurrentPosition"]>((ok, error) => {
    if (automatic) ok(fix(automatic));
    else request = { ok, error };
  });
  const watch = vi.fn<Geolocation["watchPosition"]>((ok) => {
    const id = ++nextWatchId;
    watchers.set(id, ok);
    if (nextWatch) {
      const target = nextWatch;
      nextWatch = undefined;
      void Promise.resolve().then(() => watchers.get(id)?.(fix(target)));
    }
    return id;
  });
  const clearWatch = vi.fn((id: number) => { watchers.delete(id); });
  const geolocation = { getCurrentPosition: read, watchPosition: watch, clearWatch };
  const permissions = { query: async () => ({ state: permissionState }) as PermissionStatus };
  vi.stubGlobal("navigator", new Proxy(navigator, {
    get(target, key) {
      if (key === "geolocation") return permissionState === "unsupported" ? undefined : geolocation;
      if (key === "permissions") return permissionState === "missing" ? undefined : permissions;
      return Reflect.get(target, key, target);
    },
  }));
  return {
    read, watch, clearWatch, liveWatches: () => watchers.size,
    permission: (value: Status) => { permissionState = value; },
    setAutomatic: (point: LngLat | undefined) => { automatic = point; },
    answer(point: LngLat) {
      if (!request) throw new Error("No pending location request");
      request.ok(fix(point));
      request = undefined;
    },
    fail(code: number) {
      if (!request) throw new Error("No pending location request");
      request.error?.({ code } as GeolocationPositionError);
      request = undefined;
    },
    stream(point: LngLat) { for (const watcher of watchers.values()) watcher(fix(point)); },
    answerOnWatch(point: LngLat) { nextWatch = point; },
  };
}
