import { haversineDistance } from "@evacup/core";
import type { LngLat } from "../adapter/types";
import { straightLine } from "../tabs/pointsFix";
import { fakePosition } from "./fakeGeolocation";

/** Preset speeds in miles per hour, regardless of the displayed units. */
export const DRIVE_SPEEDS = [15, 30, 55] as const;
export type DriveSpeed = typeof DRIVE_SPEEDS[number];
const MPH_TO_MPS = 0.44704;

/** Injectable clock in milliseconds. Registering a recurring tick returns a cancellation function. */
type Clock = { now(): number; every(tick: () => void, ms: number): () => void };
const clock: Clock = {
  now: () => Date.now(),
  every(tick, ms) {
    const id = setInterval(tick, ms);
    return () => clearInterval(id);
  },
};

/**
 * Feed a test drive from a path of longitude, latitude pairs in degrees.
 * Progress is in metres, and the emitted browser-style speed is in metres per second.
 */
export function createDriveFeeder(
  path: readonly LngLat[],
  emit: (position: GeolocationPosition) => void,
  time: Clock = clock,
) {
  // Store cumulative distance once so ticks can advance a cursor through the path.
  const cumulative = [0];
  for (let i = 1; i < path.length; i += 1) {
    cumulative.push(cumulative[i - 1]! + haversineDistance(path[i - 1]!, path[i]!));
  }
  const total = cumulative.at(-1)!;
  let meters = 0;
  let lastTick = 0;
  let segment = 1;
  let speed: DriveSpeed = 30;
  let status: "running" | "paused" | "stopped" = "stopped";
  let cancel: (() => void) | undefined;

  /** Cancel future ticks while keeping the final progress available to the panel. */
  function stop() {
    cancel?.();
    cancel = undefined;
    status = "stopped";
  }

  /** Interpolate within the current segment and emit a heading in degrees clockwise from north. */
  function emitFix() {
    // The cursor only moves forward, skips passed segments, and stops at the last segment.
    while (segment < path.length - 1 && meters >= cumulative[segment]!) segment += 1;
    const a = path[segment - 1]!;
    const b = path[segment] ?? a;
    const length = (cumulative[segment] ?? 0) - cumulative[segment - 1]!;
    const fraction = length > 0 ? (meters - cumulative[segment - 1]!) / length : 0;
    const point: LngLat = [a[0] + (b[0] - a[0]) * fraction, a[1] + (b[1] - a[1]) * fraction];
    const heading = straightLine({ lon: a[0], lat: a[1] }, b).bearing;
    emit(fakePosition(point, time.now(), heading, meters < total ? speed * MPH_TO_MPS : 0));
  }

  /** Use elapsed clock time so delayed ticks still advance by the appropriate distance. */
  function advanceDistance() {
    const now = time.now();
    meters = Math.min(total, meters + (now - lastTick) * speed * MPH_TO_MPS / 1000);
    lastTick = now;
  }

  /** Set the stopped state before publishing the last fix so the UI sees arrival immediately. */
  function tick() {
    advanceDistance();
    if (meters >= total) stop();
    emitFix();
  }

  /** Restart the clock for a paused drive so time spent paused is excluded. */
  function resume() {
    if (status === "running" || meters >= total) return;
    status = "running";
    lastTick = time.now();
    cancel = time.every(tick, 1000);
  }

  return {
    /** Start a fresh traversal and publish the origin without waiting for the first tick. */
    start() {
      stop();
      segment = 1;
      meters = 0;
      if (path.length < 2 || total <= 0) return;
      resume();
      emitFix();
    },
    /** Suspend ticks while keeping the last published position and segment cursor. */
    pause() {
      if (status !== "running") return;
      cancel?.();
      cancel = undefined;
      status = "paused";
    },
    resume,
    stop,
    status: () => status,
    /** Charge elapsed time at the previous speed before adopting the new preset. */
    setSpeed(next: DriveSpeed) {
      if (status === "running") advanceDistance();
      speed = next;
    },
    /** Return travelled and total metres alongside the preset in miles per hour. */
    progress: () => ({ meters, total, speed }),
    /** End the drawn trace at the interpolated fix, with vertices in longitude, latitude order. */
    driven(position: GeolocationPosition): LngLat[] {
      return [...path.slice(0, segment), [position.coords.longitude, position.coords.latitude]];
    },
  };
}
