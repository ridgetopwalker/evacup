import { vi } from "vitest";
import type { LngLat } from "../src/adapter/types";
import { fakePosition } from "../src/testing/fakeGeolocation";

export type Status = "granted" | "denied" | "prompt";

export function geoStub(permissionState: Status, automatic?: LngLat) {
  let time = 0;
  let request: { ok: PositionCallback; error?: PositionErrorCallback | null } | undefined;
  let nextWatch: LngLat | undefined;
  let watcher: PositionCallback | undefined;
  const fix = (point: LngLat) => fakePosition(point, ++time);
  const read = vi.fn<Geolocation["getCurrentPosition"]>((ok, error) => {
    if (automatic) ok(fix(automatic));
    else request = { ok, error };
  });
  const watch = vi.fn<Geolocation["watchPosition"]>((ok) => {
    watcher = ok;
    if (nextWatch) {
      const target = nextWatch;
      nextWatch = undefined;
      void Promise.resolve().then(() => ok(fix(target)));
    }
    return 1;
  });
  const geolocation = { getCurrentPosition: read, watchPosition: watch, clearWatch() {} };
  const permissions = { query: async () => ({ state: permissionState }) as PermissionStatus };
  vi.stubGlobal("navigator", new Proxy(navigator, {
    get(target, key) {
      if (key === "geolocation") return geolocation;
      if (key === "permissions") return permissions;
      return Reflect.get(target, key, target);
    },
  }));
  return {
    read, watch,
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
    stream(point: LngLat) { watcher?.(fix(point)); },
    answerOnWatch(point: LngLat) { nextWatch = point; },
  };
}
