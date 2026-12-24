import { pointInPolygon, type AreaGeometry } from "@evacup/core";
import { classifyOfficialPoint, zoneFeaturesAsZones } from "../adapter/officialPointHazard";
import type { GeoJsonFeatureCollection, LngLat } from "../adapter/types";

/**
 * Danger-zone check for a spot the user long-pressed (or lined up under the crosshair).
 *
 * Why: a custom evacuation point is only safe to save in one step when it is outside the mapped
 * tsunami hazard. Sean asked that a spot inside the danger zone needs two separate confirmations,
 * so the app must know not only whether the spot is inside, but also which tsunami zones cover it:
 * the local Cascadia zone, the distant (Alaska) zone, or both. The pack marks each zone polygon
 * with "tsunamiSource" ("local" or "distant"), which is what this check reads.
 *
 * Uses the same rules as the map's POI hazard check: only tsunami polygons count, and official
 * "Outside Hazard Area" polygons (outsideHazard: true) are high ground, never hazard.
 */
export interface DangerZoneCheck {
  /** "inside" when any tsunami hazard polygon covers the spot; "unknown" when the pack has no zone data. */
  status: "inside" | "outside" | "unknown";
  local: boolean;
  distant: boolean;
  /** Inside a tsunami polygon that does not say whether it is local or distant. */
  unspecified: boolean;
}

type ZoneFeature = GeoJsonFeatureCollection["features"][number];

function covers(point: LngLat, f: ZoneFeature): boolean {
  const g = f.geometry as { type?: string } | undefined;
  if (!g || (g.type !== "Polygon" && g.type !== "MultiPolygon")) return false;
  try {
    return pointInPolygon([point[0], point[1]], f.geometry as unknown as AreaGeometry);
  } catch {
    return false;
  }
}

export function checkDangerZone(
  point: LngLat,
  zones: { features?: readonly ZoneFeature[] } | undefined,
): DangerZoneCheck {
  const hazard = (zones?.features ?? []).filter((f) => {
    const p = (f.properties ?? {}) as Record<string, unknown>;
    if (p.outsideHazard === true) return false;
    return !p.hazard || p.hazard === "tsunami";
  });
  if (!hazard.length) return { status: "unknown", local: false, distant: false, unspecified: false };
  let local = false;
  let distant = false;
  let unspecified = false;
  for (const f of hazard) {
    if (!covers(point, f)) continue;
    const src = ((f.properties ?? {}) as Record<string, unknown>).tsunamiSource;
    if (src === "local") local = true;
    else if (src === "distant") distant = true;
    else unspecified = true;
  }
  const inside = local || distant || unspecified;
  // Sean (Dec 21, 2026): custom points on the safe-zone border (inside, but within 10 m of safe
  // ground) are allowed, so they are reported as outside and skip the two danger-zone warnings.
  if (inside && classifyOfficialPoint([point[0], point[1]], zoneFeaturesAsZones(hazard)).placement === "border") {
    return { status: "outside", local: false, distant: false, unspecified: false };
  }
  return { status: inside ? "inside" : "outside", local, distant, unspecified };
}

/** Plain-English name of the zone(s) covering a spot, for warnings and badges. */
export function dangerZoneLabel(check: DangerZoneCheck): string {
  if (check.status !== "inside") return "";
  if (check.local && check.distant) return "the local (Cascadia) and distant (Alaska) tsunami hazard zones";
  if (check.local) return "the local (Cascadia) tsunami hazard zone";
  if (check.distant) return "the distant (Alaska) tsunami hazard zone";
  return "a tsunami hazard zone";
}

/** Short badge text for a saved point that is inside a hazard zone. */
export function dangerZoneBadge(check: DangerZoneCheck): string {
  if (check.status !== "inside") return "";
  if (check.local && check.distant) return "Inside local + distant tsunami zones";
  if (check.local) return "Inside local tsunami zone";
  if (check.distant) return "Inside distant tsunami zone";
  return "Inside tsunami hazard zone";
}
