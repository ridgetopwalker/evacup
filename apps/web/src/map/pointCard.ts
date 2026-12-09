import { esc } from "../ui/html";
import { icon } from "../ui/icons";
import { t } from "../i18n/en";
import type { EvacPoint } from "../adapter/types";
import { tier2PointPresentation } from "../area/areaRegistry";
import { poiCopy } from "./poiDetail";
import { tabsCopy } from "../tabs/tabsCopy";

/**
 * Compact point card over the full-screen Map (spec v3 section 6). Only a close button:
 * no directions button, no Go. `distanceText` is "0.4 mi northeast" and is shown only with a fix.
 */
export function pointCardHtml(p: EvacPoint, distanceText: string, opts: { canGo?: boolean; warning?: boolean } = {}): string {
  const x = `<svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"/></svg>`;
  const tier2 = p.kind === "official"
    ? tier2PointPresentation({ tier: p.tier, kind: p.pointKind ?? "assembly-area", attribution: p.attribution })
    : undefined;
  const source = p.kind === "official"
    ? (tier2?.distinctMarker ? (tier2.attribution ?? "") : (p.attribution ?? t("dogamiSourceLine")))
    : "";
  const approxLine = tier2?.distinctMarker ? (tier2.approximateLocationLine ?? "") : "";
  const detailText = source ? p.detail.split(source).join("").replace(/\s{2,}/g, " ").trim() : p.detail;
  const locationNote = p.kind === "custom" && !p.location ? t("pointNoLocation") : "";
  const ariaParts = [p.name, detailText, approxLine, locationNote, source].map((s) => s.trim()).filter(Boolean);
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
    approxLine ? `<p class="point-card-detail" data-point-approx>${esc(approxLine)}</p>` : ""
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
    p.kind === "custom" ? `<p class="point-card-custom" data-tag-custom>${esc(tabsCopy.tagCustom)}</p>` : ""
  }${
    opts.canGo && p.location
      ? `<button type="button" class="point-go" data-point-go data-point-go-id="${esc(p.id)}">${icon("up-arrow", 22)}<span>${esc(tabsCopy.goHere)}</span></button>`
      : ""
  }</aside>`;
}
