import { afterEach, describe, expect, it, vi } from "vitest";
import { createLocationSource, LOCATION_OPTIONS } from "../src/location/locationSource";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const position = { coords: { latitude: 46.25, longitude: -123.2, accuracy: 5, heading: null }, timestamp: 1 } as GeolocationPosition;

describe("LocationSource", () => {
  it.each(["prompt", "denied"] as const)("never calls geolocation on silent read for %s", async (status) => {
    const geo = { getCurrentPosition: vi.fn(), watchPosition: vi.fn() };
    vi.stubGlobal("navigator", { geolocation: geo, permissions: { query: async () => ({ state: status }) } });
    const source = createLocationSource();
    expect(await source.read("granted-only")).toEqual({ status });
    expect(geo.getCurrentPosition).not.toHaveBeenCalled();
    expect(geo.watchPosition).not.toHaveBeenCalled();
  });

  it("treats missing Permissions API as prompt and distinguishes unsupported GPS", async () => {
    const getCurrentPosition = vi.fn();
    vi.stubGlobal("navigator", { geolocation: { getCurrentPosition } });
    expect(await createLocationSource().read("granted-only")).toEqual({ status: "prompt" });
    expect(getCurrentPosition).not.toHaveBeenCalled();
    vi.stubGlobal("navigator", {});
    expect(await createLocationSource().read("tap")).toEqual({ status: "unsupported" });
  });

  it.each([[1, "denied"], [2, "unavailable"], [3, "timeout"]] as const)("reports browser error %i as %s", async (code, status) => {
    const getCurrentPosition = vi.fn<Geolocation["getCurrentPosition"]>((_ok, error) => error?.({ code } as GeolocationPositionError));
    vi.stubGlobal("navigator", { geolocation: { getCurrentPosition } });
    expect(await createLocationSource().read("tap")).toEqual({ status });
    expect(getCurrentPosition.mock.calls[0]?.[2]).toEqual({
      timeout: 15_000, maximumAge: 300_000, enableHighAccuracy: true,
    });
  });

  it("times out at 15 seconds even if the browser never calls back, and ignores a late fix", async () => {
    vi.useFakeTimers();
    let complete: PositionCallback | undefined;
    vi.stubGlobal("navigator", { geolocation: { getCurrentPosition: (ok: PositionCallback) => { complete = ok; } } });
    const source = createLocationSource();
    const observer = vi.fn();
    source.subscribe(observer);
    const result = source.read("tap");
    await vi.advanceTimersByTimeAsync(14_999);
    expect(observer).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(await result).toEqual({ status: "timeout" });
    complete?.(position);
    expect(observer).toHaveBeenCalledExactlyOnceWith({ status: "timeout" });
  });

  it("accepts a cached device fix up to five minutes old and classifies outside locally", async () => {
    const cached = { ...position, timestamp: Date.now() - 299_000 };
    vi.stubGlobal("navigator", {
      permissions: { query: async () => ({ state: "granted" }) },
      geolocation: { getCurrentPosition: (ok: PositionCallback) => ok(cached) },
    });
    const source = createLocationSource((fix) => fix.lat > 46);
    expect(await source.read("granted-only")).toMatchObject({
      status: "outside", fix: { source: "device", lat: 46.25, lon: -123.2, timestamp: cached.timestamp },
    });
  });

  it("registers a continuous watch only on navigation and clears it on teardown", () => {
    const watchPosition = vi.fn(() => 17);
    const clearWatch = vi.fn();
    vi.stubGlobal("navigator", { geolocation: { watchPosition, clearWatch } });
    const source = createLocationSource();
    const stopPassive = source.subscribe(vi.fn());
    expect(watchPosition).not.toHaveBeenCalled();
    const stop = source.watchNavigation(vi.fn());
    expect(watchPosition).toHaveBeenCalledExactlyOnceWith(expect.any(Function), expect.any(Function), LOCATION_OPTIONS);
    stop();
    expect(clearWatch).toHaveBeenCalledExactlyOnceWith(17);
    stopPassive();
  });
});
