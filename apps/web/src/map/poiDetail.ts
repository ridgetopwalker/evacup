import { esc } from "../ui/html";

/**
 * Map POI detail (OpenStreetMap places such as hospitals, fire stations, police, schools).
 * Lawyer conditions (2026-12-04): the detail line below, plus "In the hazard zone" when the
 * point is inside the tsunami hazard area. POIs are never routable and never get a Go button:
 * the card has no link and no action other than closing it.
 */
export const poiCopy = {
  source: "From OpenStreetMap. May be out of date. Not an evacuation site unless marked as an assembly area.",
  hazard: "In the hazard zone",
  close: "Close",
} as const;

// Display names for the OpenStreetMap place kinds the map shows as POIs. A kind that is not
// listed here gets no label on the card.
const KIND_LABEL: Record<string, string> = {
  hospital: "Hospital",
  fire_station: "Fire station",
  police: "Police station",
  school: "School",
};

// Minimal GeoJSON shapes for the zone test: a position is [longitude, latitude], a ring is a
// closed list of positions, and a zone feature may carry `hazard` / `outsideHazard` properties.
type Pos = readonly [number, number];
type Ring = readonly Pos[];
interface Geometry {
  type: string;
  coordinates: unknown;
}
interface ZoneFeature {
  properties?: { hazard?: string; outsideHazard?: boolean } | null;
  geometry: Geometry;
}

// Standard ray casting (even-odd rule): count how many ring edges a ray from the point
// crosses. A point exactly on an edge may come out either way.
function inRing(p: Pos, ring: Ring): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

// Inside the first (outer) ring and not inside any later ring (holes).
function inPolygon(p: Pos, rings: readonly Ring[]): boolean {
  if (!rings.length || !inRing(p, rings[0])) return false;
  for (let i = 1; i < rings.length; i += 1) if (inRing(p, rings[i])) return false;
  return true;
}

/**
 * True when the point is inside a tsunami hazard polygon. DOGAMI "Outside Hazard Area"
 * polygons (outsideHazard) are never hazard. Pure, on-device.
 */
export function poiInHazardZone(point: Pos, zones: { features: readonly ZoneFeature[] } | undefined): boolean {
  for (const f of zones?.features ?? []) {
    const props = f.properties ?? {};
    if (props.outsideHazard === true) continue;
    if (props.hazard && props.hazard !== "tsunami") continue;
    const g = f.geometry;
    if (g.type === "Polygon" && inPolygon(point, g.coordinates as Ring[])) return true;
    if (g.type === "MultiPolygon" && (g.coordinates as Ring[][]).some((poly) => inPolygon(point, poly))) return true;
  }
  return false;
}

/** Display label for a POI kind, or an empty string when the kind is missing or unknown. */
export function poiKindLabel(kind: string | undefined): string {
  return (kind && KIND_LABEL[kind]) || "";
}

// What the card needs: the place name, its OSM kind, and whether it lies in the hazard zone.
export interface PoiInfo {
  name: string;
  kind?: string;
  inHazard: boolean;
}

/** The POI card. Dismiss only: no Go button, no link, no directions. */
export function poiCardHtml(poi: PoiInfo): string {
  const kind = poiKindLabel(poi.kind);
  return `<aside class="poi-card" data-poi-card role="dialog" aria-label="${esc(poi.name)}"><div class="poi-card-head"><div class="poi-card-title"><strong data-poi-name>${esc(
    poi.name,
  )}</strong>${kind ? `<span class="poi-card-kind" data-poi-kind>${esc(kind)}</span>` : ""}</div><button type="button" class="poi-card-x" data-poi-close aria-label="${esc(
    poiCopy.close,
  )}"><svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"/></svg></button></div>${
    poi.inHazard ? `<p class="poi-card-hazard" data-poi-hazard>${esc(poiCopy.hazard)}</p>` : ""
  }<p class="poi-card-source" data-poi-source>${esc(poiCopy.source)}</p></aside>`;
}

/** Show the card inside `host` (replaces any open card). */
export function showPoiCard(host: HTMLElement, poi: PoiInfo): HTMLElement {
  closePoiCard(host);
  host.insertAdjacentHTML("beforeend", poiCardHtml(poi));
  host.dataset.cardOpen = "1";
  const card = host.querySelector<HTMLElement>("[data-poi-card]")!;
  card.querySelector<HTMLElement>("[data-poi-close]")?.addEventListener("click", () => closePoiCard(host));
  return card;
}

/**
 * Remove any POI card from `host`. The host's "card open" flag is reset to "0" only when no
 * map point card is open there, because a point card uses the same flag.
 */
export function closePoiCard(host: ParentNode): void {
  host.querySelectorAll("[data-poi-card]").forEach((el) => el.remove());
  if (host instanceof HTMLElement && !host.querySelector("[data-map-point-card]")) {
    host.dataset.cardOpen = "0";
  }
}
