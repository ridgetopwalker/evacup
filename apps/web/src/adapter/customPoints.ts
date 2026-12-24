import type { EvacPoint } from "./types";

/**
 * Validates and parses user-saved custom evacuation points from local browser
 * storage. Malformed entries are ignored rather than throwing.
 */
export function parseCustomPoints(raw: unknown): EvacPoint[] {
  if (!Array.isArray(raw)) return [];
  const out: EvacPoint[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const p = item as Record<string, unknown>;
    if (typeof p.id !== "string" || typeof p.name !== "string") continue;
    if (p.kind !== "official" && p.kind !== "custom") continue;
    if ((p.inZone !== undefined && typeof p.inZone !== "boolean") || typeof p.detail !== "string") continue;
    const point: EvacPoint = {
      id: p.id,
      name: p.name,
      kind: p.kind,
      ...(typeof p.inZone === "boolean" ? { inZone: p.inZone } : {}),
      detail: p.detail,
    };
    const loc = p.location;
    if (Array.isArray(loc) && loc.length === 2 && loc.every((n) => typeof n === "number" && Number.isFinite(n))) {
      point.location = [loc[0] as number, loc[1] as number];
    }
    // Keep the reason chosen on the second danger-zone warning; unknown values are ignored.
    if (p.dangerZoneReason === "evacuation-structure" || p.dangerZoneReason === "evacuation-berms" || p.dangerZoneReason === "map-incorrect") {
      point.dangerZoneReason = p.dangerZoneReason;
    }
    out.push(point);
  }
  return out;
}
