import { esc } from "../ui/html";
import { icon } from "../ui/icons";
import { t } from "../i18n/en";
import { officialPointLinesFor } from "../adapter/pointSourceLines";
import type { EvacPoint } from "../adapter/types";
import { tier2PointPresentation } from "../area/areaRegistry";
import { poiCopy } from "./poiDetail";
import { tabsCopy } from "../tabs/tabsCopy";

/** Removes every occurrence of `fragment` so a line shown in its own card row is not repeated in the detail. */
function stripAll(text: string, fragment: string | undefined): string {
  return fragment ? text.split(fragment).join("") : text;
}

/**
 * Compact point card over the full-screen Map with a close button. Go appears when
 * `opts.canGo` is enabled and the point has a location. The distance row needs nonempty `distanceText`.
 *
 * Official point source/agency lines are keyed strictly by point source ID via
 * core's POINT_SOURCE_PROFILES (never by state, never falling back to DOGAMI).
 * Tier-2 points keep their distinct marker variant and approximate-location notice;
 * the pack's free-text point attribution is never shown as a source line.
 */
export function pointCardHtml(p: EvacPoint, distanceText: string, opts: { canGo?: boolean; warning?: boolean } = {}): string {
  const x = `<svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"/></svg>`;
  // An assembly area is a designated gathering place. The distinct marker helps identify
  // approximate locations, including points located from published local maps (docs/REGIONS.md).
  const tier2 = p.kind === "official"
    ? tier2PointPresentation({ tier: p.tier, kind: p.pointKind ?? "assembly-area", attribution: p.attribution })
    : undefined;
  // One code path for source / approximate-location / agency lines: the adapter row
  // carries them (officialPointLinesFor); rows built without them are resolved the same way.
  const resolved = p.kind === "official"
    ? (p.sourceLine || p.approximateLine || p.agencyLine
        ? { sourceLine: p.sourceLine, approximateLine: p.approximateLine, agencyLine: p.agencyLine }
        : officialPointLinesFor(
            { id: p.id, sourceId: p.sourceId, tier: p.tier, kind: p.pointKind },
            { id: p.sourceId, disclaimerSet: p.sourceDisclaimerSet, zoneSemantics: p.sourceZoneSemantics },
          ))
    : undefined;
  const source = resolved?.sourceLine ?? "";
  const approx = resolved?.approximateLine ?? "";
  const agency = resolved?.agencyLine ?? "";
  // Keep attribution and approximation copy in dedicated rows even when the incoming detail includes them.
  let detailText = p.detail;
  detailText = stripAll(detailText, approx);
  detailText = stripAll(detailText, source);
  detailText = stripAll(detailText, agency);
  detailText = detailText.replace(/\s{2,}/g, " ").trim();
  const locationNote = p.kind === "custom" && !p.location ? t("pointNoLocation") : "";
  // Add sentence breaks between accessible label fragments for a pause when read aloud.
  const ariaParts = [p.name, detailText, approx, locationNote, source, agency].map((s) => s.trim()).filter(Boolean);
  const ariaLabel = ariaParts.map((s, i) => (i < ariaParts.length - 1 && !/[.!?]$/.test(s) ? `${s}.` : s)).join(" ");
  return `<aside class="poi-card map-point-card" data-map-point-card data-point-id="${esc(p.id)}"${
    tier2?.distinctMarker ? ` data-point-tier="${esc(tier2.markerVariant)}"` : ""
  } data-warning="${opts.warning ? "1" : "0"}" role="dialog" aria-label="${esc(
    ariaLabel,
  )}"><div class="poi-card-head"><div class="poi-card-title"><strong class="point-card-name" data-point-name tabindex="-1">${esc(
    p.name,
  )}</strong></div><button type="button" class="poi-card-x" data-point-card-close aria-label="${esc(poiCopy.close)}">${x}</button></div>${
    detailText ? `<p class="point-card-detail" data-point-detail>${esc(detailText)}</p>` : ""
  }${
    approx ? `<p class="point-card-detail" data-point-approx>${esc(approx)}</p>` : ""
  }${
    locationNote ? `<p class="point-card-detail">${esc(locationNote)}</p>` : ""
  }${
    distanceText
      ? `<p class="point-card-distance" data-point-distance>${esc(distanceText)} · ${esc(tabsCopy.straightLine)}</p>`
      : ""
  }${
    p.inZone === true ? `<p class="poi-card-hazard point-card-hazard" data-point-hazard>${icon("warning", 18)}<span>${esc(poiCopy.hazard)}</span></p>` : ""
  }${
    source ? `<p class="poi-card-source point-card-source" data-point-source>${esc(source)}</p>` : ""
  }${
    agency ? `<p class="poi-card-source point-card-source" data-point-agency>${esc(agency)}</p>` : ""
  }${
    p.kind === "custom" ? `<p class="point-card-custom" data-tag-custom>${esc(tabsCopy.tagCustom)}</p>` : ""
  }${
    opts.canGo && p.location
      ? `<button type="button" class="point-go" data-point-go data-point-go-id="${esc(p.id)}">${icon("up-arrow", 22)}<span>${esc(tabsCopy.goHere)}</span></button>`
      : ""
  }</aside>`;
}
