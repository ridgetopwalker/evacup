/*
 * Copyright 2026 RidgetopWalker LLC
 * Licensed under the Apache License, Version 2.0.
 */
import { describe, expect, it, vi } from "vitest";
import {
  NAV_HEADING_UP_PITCH_DEG,
  bearingBetween,
  navCarPadding,
  resolveNavigationBearing,
  routeSegmentBearing,
} from "../src/nav/navHeading";
import { RerouteController } from "../src/nav/rerouteController";
import { bindLiveNav } from "../src/nav/liveNav";
import type { LocationResult } from "../src/location/locationSource";

describe("navHeading — car-perspective heading-up bearing & viewport padding", () => {
  it("computes cardinal bearings accurately", () => {
    // North
    expect(bearingBetween([-124.05, 46.35], [-124.05, 46.36])!).toBeCloseTo(0, 1);
    // East
    expect(bearingBetween([-124.05, 46.35], [-124.04, 46.35])!).toBeCloseTo(90, 1);
    // South
    expect(bearingBetween([-124.05, 46.36], [-124.05, 46.35])!).toBeCloseTo(180, 1);
    // West
    expect(bearingBetween([-124.04, 46.35], [-124.05, 46.35])!).toBeCloseTo(270, 1);
  });

  it("uses GPS course when moving above speed threshold, else falls back to movement vector then route segment", () => {
    const eastRoute: [number, number][] = [
      [-124.05, 46.35],
      [-124.04, 46.35],
    ];
    // Moving fast with valid GPS heading -> GPS heading wins
    expect(
      resolveNavigationBearing({
        gpsHeading: 135,
        speedMps: 6.0,
        routeGeometry: eastRoute,
      }),
    ).toBeCloseTo(135, 1);

    // Moving slowly (below 1.5 m/s) with GPS heading noise -> falls back to movement vector if >= 4 m
    expect(
      resolveNavigationBearing({
        gpsHeading: 210,
        speedMps: 0.4,
        previousPosition: [-124.05, 46.35],
        currentPosition: [-124.05, 46.3501], // ~11 m north
        routeGeometry: eastRoute,
      }),
    ).toBeCloseTo(0, 1);

    // Stationary on start -> falls back to active route segment bearing (east ~90°)
    expect(
      resolveNavigationBearing({
        gpsHeading: null,
        speedMps: 0,
        currentPosition: [-124.05, 46.35],
        routeGeometry: eastRoute,
      }),
    ).toBeCloseTo(90, 1);
  });

  it("computes route segment bearing nearest the user position", () => {
    const lRoute: [number, number][] = [
      [-124.05, 46.35],
      [-124.05, 46.36], // north (0°)
      [-124.04, 46.36], // east (90°)
    ];
    expect(routeSegmentBearing(lRoute, [-124.05, 46.355])!).toBeCloseTo(0, 1);
    expect(routeSegmentBearing(lRoute, [-124.045, 46.36])!).toBeCloseTo(90, 1);
  });

  it("applies lower-viewport top padding in heading-up mode and zero padding in north-up mode", () => {
    const headingPad = navCarPadding(600, true);
    expect(headingPad.top).toBeGreaterThan(200);
    expect(headingPad.bottom).toBe(0);
    expect(navCarPadding(600, false)).toEqual({ top: 0, bottom: 0, left: 0, right: 0 });
  });
});

describe("RerouteController — cooldown, in-flight deduplication, manual bypass, reset", () => {
  it("prevents concurrent reroutes and enforces 5s cooldown for automatic attempts", () => {
    let now = 10_000;
    const ctrl = new RerouteController({ cooldownMs: 5_000, now: () => now });

    const t1 = ctrl.tryBegin(false);
    expect(t1).not.toBeNull();
    expect(ctrl.getState()).toEqual({ status: "rerouting", inFlight: true });

    // In-flight deduplication
    expect(ctrl.tryBegin(false)).toBeNull();
    expect(ctrl.tryBegin(true)).toBeNull();

    // Finish as failed
    expect(ctrl.finish(t1!, false)).toBe(true);
    expect(ctrl.getState()).toEqual({ status: "failed", inFlight: false });

    // Within cooldown: auto blocked, manual allowed
    now += 2_000;
    expect(ctrl.tryBegin(false)).toBeNull();
    const t2 = ctrl.tryBegin(true);
    expect(t2).not.toBeNull();
    expect(ctrl.finish(t2!, true)).toBe(true);
    expect(ctrl.getState()).toEqual({ status: "idle", inFlight: false });

    // After cooldown: auto allowed again
    now += 5_000;
    const t3 = ctrl.tryBegin(false);
    expect(t3).not.toBeNull();

    // Reset invalidates in-flight token
    ctrl.reset();
    expect(ctrl.finish(t3!, true)).toBe(false);
    expect(ctrl.getState()).toEqual({ status: "idle", inFlight: false });
  });
});

describe("bindLiveNav — default heading-up car perspective, north-up toggle, pan pause & re-center", () => {
  function makeDom() {
    const root = document.createElement("div");
    root.innerHTML = `
      <div class="route-view">
        <div data-map style="height:600px"></div>
        <button data-recenter hidden>Re-center</button>
        <button data-compass-toggle><svg></svg><span data-compass-label>Heading up</span></button>
      </div>
    `;
    return root;
  }

  it("defaults to Heading-Up + follow ON with car-perspective pitch and route segment bearing, and toggles cleanly to North-Up", async () => {
    const root = makeDom();
    const setCamera = vi.fn();
    const setPitch = vi.fn();
    const setBearing = vi.fn();
    const setPadding = vi.fn();
    const handle = {
      destroy: vi.fn(),
      setVisibility: vi.fn(),
      setCamera,
      setPitch,
      setBearing,
      setPadding,
      easeToCenter: vi.fn(),
      showPosition: vi.fn(),
    };
    let emit: ((r: LocationResult) => void) | undefined;
    const subscribe = (cb: (r: LocationResult) => void) => {
      emit = cb;
      return () => {};
    };
    const fakeSource = { current: () => undefined } as never;
    const eastRoute: [number, number][] = [
      [-124.05, 46.35],
      [-124.04, 46.35],
    ];

    const session = bindLiveNav(root, handle, eastRoute[0], fakeSource, false, subscribe, {
      simulated: () => true,
      routeGeometry: eastRoute,
    });

    // Starts in Heading-Up with follow ON and route bearing ~90°
    expect(session.compassState().headingUp).toBe(true);
    expect(session.compassState().follow).toBe(true);
    expect(session.compassState().bearing).toBeCloseTo(90, 0);
    expect(setCamera).toHaveBeenCalledWith(
      expect.objectContaining({
        pitch: NAV_HEADING_UP_PITCH_DEG,
      }),
    );

    const compassBtn = root.querySelector<HTMLButtonElement>("[data-compass-toggle]")!;
    const recenterBtn = root.querySelector<HTMLButtonElement>("[data-recenter]")!;
    expect(compassBtn.getAttribute("aria-pressed")).toBe("true");
    expect(recenterBtn.hidden).toBe(true);

    // Toggle to North-Up
    compassBtn.click();
    await Promise.resolve();
    expect(session.compassState().headingUp).toBe(false);
    expect(session.compassState().bearing).toBe(0);
    expect(compassBtn.getAttribute("aria-pressed")).toBe("false");

    // Manual pan pauses auto-follow and reveals Re-center
    const mapEl = root.querySelector<HTMLElement>("[data-map]")!;
    mapEl.dispatchEvent(new Event("evacup:map-user-gesture"));
    expect(session.compassState().follow).toBe(false);
    expect(recenterBtn.hidden).toBe(false);

    // Re-center resumes follow in current orientation (North-Up)
    recenterBtn.click();
    expect(session.compassState().follow).toBe(true);
    expect(session.compassState().headingUp).toBe(false);
    expect(recenterBtn.hidden).toBe(true);

    // Leave navigation resets pitch, bearing, padding
    session.destroy();
    expect(setPitch).toHaveBeenLastCalledWith(0);
    expect(setBearing).toHaveBeenLastCalledWith(0);
    expect(setPadding).toHaveBeenLastCalledWith({ top: 0, bottom: 0, left: 0, right: 0 });
    void emit;
  });
});
