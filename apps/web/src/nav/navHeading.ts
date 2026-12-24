/*
 * Copyright 2026 RidgetopWalker LLC
 * Licensed under the Apache License, Version 2.0.
 */

/**
 * Heading-up car-perspective camera math for evacuation navigation.
 *
 * Navigation mode defaults to heading-up (car direction pointing up) with a tilted
 * follow-from-car camera and lower-viewport offset so the driver sees the road ahead.
 * When stationary or starting out (before GPS course is reliable), bearing falls back
 * to the recent movement vector and then to the active route segment bearing so the
 * map still faces forward up the road.
 */

export const NAV_HEADING_UP_PITCH_DEG = 50;
export const NAV_FOLLOW_ZOOM = 16.5;
export const NAV_MIN_GPS_SPEED_MPS = 1.5;
export const NAV_MIN_MOVEMENT_M = 4.0;

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;
const EARTH_RADIUS_M = 6_371_008.8;

export interface CameraPadding {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

export interface BearingResolutionInput {
  /** GPS course/heading in degrees clockwise from north (0..360), if reported. */
  gpsHeading?: number | null;
  /** Speed in metres per second, if reported. */
  speedMps?: number | null;
  /** True when Practice / Simulate drive is supplying synthetic fixes. */
  simulated?: boolean;
  /** Fresh compass/device orientation heading, when available and not simulated. */
  deviceHeading?: number | null;
  /** Previous position [lon, lat] used to compute a movement vector when GPS course is absent. */
  previousPosition?: readonly [number, number] | null;
  /** Current position [lon, lat]. */
  currentPosition?: readonly [number, number] | null;
  /** Active route polyline coordinates [lon, lat][], used as forward-facing fallback when stationary. */
  routeGeometry?: readonly (readonly [number, number])[];
  /** Previously applied bearing to hold steady when stopped (never snap back to 0° north). */
  fallbackBearing?: number | null;
}

/** Normalize any finite angle in degrees into [0, 360). */
export function normalizeBearing(value: number): number {
  return ((value % 360) + 360) % 360;
}

/** Great-circle distance in metres between two [lon, lat] points. */
export function distanceMeters(a: readonly [number, number], b: readonly [number, number]): number {
  const lat1 = a[1] * DEG_TO_RAD;
  const lat2 = b[1] * DEG_TO_RAD;
  const dLat = (b[1] - a[1]) * DEG_TO_RAD;
  const dLon = (b[0] - a[0]) * DEG_TO_RAD;
  const sLat = Math.sin(dLat / 2);
  const sLon = Math.sin(dLon / 2);
  const h = sLat * sLat + Math.cos(lat1) * Math.cos(lat2) * sLon * sLon;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Initial forward bearing in degrees [0, 360) from [lon, lat] `a` toward `b`, or null if identical. */
export function bearingBetween(a: readonly [number, number], b: readonly [number, number]): number | null {
  if (a[0] === b[0] && a[1] === b[1]) return null;
  const lat1 = a[1] * DEG_TO_RAD;
  const lat2 = b[1] * DEG_TO_RAD;
  const dLon = (b[0] - a[0]) * DEG_TO_RAD;
  const y = Math.sin(dLon) * Math.cos(lat2);
  const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon);
  if (x === 0 && y === 0) return null;
  return normalizeBearing(Math.atan2(y, x) * RAD_TO_DEG);
}

/**
 * Forward bearing of the active route segment nearest to `position` (or the first non-zero
 * segment when no position is available yet). Used so heading-up navigation immediately
 * looks forward down the road even before the user starts moving.
 */
export function routeSegmentBearing(
  geometry: readonly (readonly [number, number])[] | undefined,
  position?: readonly [number, number] | null,
): number | null {
  if (!geometry || geometry.length < 2) return null;
  if (!position) {
    for (let i = 0; i < geometry.length - 1; i++) {
      const b = bearingBetween(geometry[i], geometry[i + 1]);
      if (b !== null) return b;
    }
    return null;
  }
  let bestIdx = 0;
  let bestDistSq = Number.POSITIVE_INFINITY;
  const cosLat = Math.cos(position[1] * DEG_TO_RAD);
  for (let i = 0; i < geometry.length - 1; i++) {
    const a = geometry[i];
    const b = geometry[i + 1];
    const dx = (b[0] - a[0]) * cosLat;
    const dy = b[1] - a[1];
    const lenSq = dx * dx + dy * dy;
    if (lenSq <= 0) continue;
    const px = (position[0] - a[0]) * cosLat;
    const py = position[1] - a[1];
    const t = Math.max(0, Math.min(1, (px * dx + py * dy) / lenSq));
    const cx = px - t * dx;
    const cy = py - t * dy;
    const dSq = cx * cx + cy * cy;
    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      bestIdx = i;
    }
  }
  return bearingBetween(geometry[bestIdx], geometry[bestIdx + 1]);
}

/**
 * Resolves the navigation camera bearing in heading-up mode:
 * 1. Valid GPS course when moving above NAV_MIN_GPS_SPEED_MPS (or in Practice simulation).
 * 2. Movement vector between recent fixes when displacement >= NAV_MIN_MOVEMENT_M.
 * 3. Fresh device compass heading when available (outside simulation).
 * 4. Active route segment bearing so the camera faces forward up the road when stationary/starting.
 * 5. Last known bearing so stopping never snaps the camera back to north.
 */
export function resolveNavigationBearing(input: BearingResolutionInput): number | null {
  const validGpsHeading =
    typeof input.gpsHeading === "number" && Number.isFinite(input.gpsHeading) && input.gpsHeading >= 0;
  const hasSpeed = typeof input.speedMps === "number" && Number.isFinite(input.speedMps) && input.speedMps >= 0;
  const movingFastEnough = hasSpeed ? input.speedMps! >= NAV_MIN_GPS_SPEED_MPS : Boolean(input.simulated);

  if (validGpsHeading && movingFastEnough) {
    return normalizeBearing(input.gpsHeading!);
  }

  if (!input.simulated && typeof input.deviceHeading === "number" && Number.isFinite(input.deviceHeading)) {
    return normalizeBearing(input.deviceHeading);
  }

  if (input.previousPosition && input.currentPosition) {
    const movedM = distanceMeters(input.previousPosition, input.currentPosition);
    if (movedM >= NAV_MIN_MOVEMENT_M) {
      const vecBearing = bearingBetween(input.previousPosition, input.currentPosition);
      if (vecBearing !== null) return vecBearing;
    }
  }

  if (validGpsHeading && !hasSpeed) {
    return normalizeBearing(input.gpsHeading!);
  }

  const segBearing = routeSegmentBearing(input.routeGeometry, input.currentPosition);
  if (segBearing !== null) return segBearing;

  if (typeof input.fallbackBearing === "number" && Number.isFinite(input.fallbackBearing)) {
    return normalizeBearing(input.fallbackBearing);
  }
  return null;
}

/**
 * Viewport padding for follow-from-car perspective.
 * In heading-up mode, top padding pushes the camera focal point into the lower ~29%
 * of the map container so the user sees the road ahead. In north-up mode, padding is 0.
 */
export function navCarPadding(containerHeightPx: number, headingUp: boolean): CameraPadding {
  if (!headingUp || !Number.isFinite(containerHeightPx) || containerHeightPx <= 0) {
    return { top: 0, bottom: 0, left: 0, right: 0 };
  }
  return {
    top: Math.round(containerHeightPx * 0.42),
    bottom: 0,
    left: 0,
    right: 0,
  };
}
