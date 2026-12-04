import type { LngLat } from "../adapter/types";
import { formatDistance } from "../nav/navProgress";
import type { DistanceUnits } from "../nav/units";

/** A position that stays in memory on this device. It is never stored or sent. */
export interface DeviceFix {
  lat: number;
  lon: number;
}

const DIRECTIONS = ["north", "northeast", "east", "southeast", "south", "southwest", "west", "northwest"] as const;

/**
 * Current position, only when location permission is already granted (no prompt from a list).
 * Resolves to null when there is no permission, no GPS API or no fix in time. Never throws.
 */
export async function readFixIfGranted(timeoutMs = 3000): Promise<DeviceFix | null> {
  try {
    if (typeof navigator === "undefined" || !navigator.geolocation || !navigator.permissions?.query) return null;
    const status = await navigator.permissions.query({ name: "geolocation" as PermissionName });
    if (status.state !== "granted") return null;
    return await new Promise<DeviceFix | null>((resolve) => {
      const timer = setTimeout(() => resolve(null), timeoutMs + 500);
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          clearTimeout(timer);
          resolve({ lat: pos.coords.latitude, lon: pos.coords.longitude });
        },
        () => {
          clearTimeout(timer);
          resolve(null);
        },
        { enableHighAccuracy: false, maximumAge: 60000, timeout: timeoutMs },
      );
    });
  } catch {
    return null;
  }
}

const R = 6371008.8;
const rad = (d: number) => (d * Math.PI) / 180;

/** Straight-line distance in metres and compass bearing in degrees (0 = north). On device. */
export function straightLine(from: DeviceFix, to: LngLat): { meters: number; bearing: number } {
  const [lon2, lat2] = to;
  const dLat = rad(lat2 - from.lat);
  const dLon = rad(lon2 - from.lon);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(from.lat)) * Math.cos(rad(lat2)) * Math.sin(dLon / 2) ** 2;
  const meters = 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
  const y = Math.sin(dLon) * Math.cos(rad(lat2));
  const x = Math.cos(rad(from.lat)) * Math.sin(rad(lat2)) - Math.sin(rad(from.lat)) * Math.cos(rad(lat2)) * Math.cos(dLon);
  const bearing = ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
  return { meters, bearing };
}

export function directionWord(bearing: number): string {
  return DIRECTIONS[Math.round((((bearing % 360) + 360) % 360) / 45) % 8]!;
}

/** "0.4 mi northeast" using the Distance units setting. Empty when there is no fix or no location. */
export function distanceDirectionText(fix: DeviceFix | null, to: LngLat | undefined, units?: DistanceUnits): string {
  if (!fix || !to) return "";
  const { meters, bearing } = straightLine(fix, to);
  const d = formatDistance(Math.max(meters, 1), units);
  return d ? `${d} ${directionWord(bearing)}` : "";
}

/** Nearest first. Points without a location go last, in their original order. */
export function sortNearestFirst<T extends { location?: LngLat }>(points: T[], fix: DeviceFix | null): T[] {
  if (!fix) return points;
  const key = (p: T) => (p.location ? straightLine(fix, p.location).meters : Number.POSITIVE_INFINITY);
  return points
    .map((p, i) => ({ p, i, k: key(p) }))
    .sort((a, b) => (a.k === b.k ? a.i - b.i : a.k - b.k))
    .map((x) => x.p);
}
