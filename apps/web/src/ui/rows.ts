import { dangerZoneLegendHtml, dangerZoneToggleInner } from "./dangerZoneToggle";
import { t } from "../i18n/en";
import type { DecisionRow, RowTone } from "../adapter/types";
import { ROW_TONES } from "../adapter/types";
import { esc, safeHref } from "./html";
import { icon } from "./icons";

export function isRowTone(value: string): value is RowTone {
  return (ROW_TONES as readonly string[]).includes(value);
}

function panel(row: DecisionRow): string {
  const ps = (row.paragraphs ?? []).map((p) => `<p>${esc(p)}</p>`).join("");
  const list = row.checklist?.length
    ? `<ul class="checklist${ps ? "" : " checklist-flush"}">${row.checklist
        .map((c) => `<li><span class="check"></span>${esc(c.label)}</li>`)
        .join("")}</ul>`
    : "";
  return `<div class="acc-panel">${ps}${list}${areaMapHtml(row)}</div>`;
}

function areaMapHtml(row: DecisionRow): string {
  if (row.areaMap === "nudge") {
    return `<div class="area-map-nudge" data-area-nudge><p>${esc(t("areaMapNeedsDownload"))}</p><button class="btn primary" type="button" data-download-maps>${esc(
      t("downloadMapsForMyArea"),
    )}</button></div>`;
  }
  if (row.areaMap === "map") {
    return `<div class="zone-toggle-host"><div class="area-mini-map" data-area-map role="img" aria-label="${esc(row.label)}"></div><button type="button" class="danger-zone-toggle compact" data-danger-zone-toggle aria-pressed="false" aria-label="${esc(t("showDangerZone"))}" title="${esc(t("showDangerZone"))}">${dangerZoneToggleInner(false)}</button>${dangerZoneLegendHtml(true)}</div><p class="point-map-credit">© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">${esc(t("pointMapCredit").replace(/^©\s*/, ""))}</a></p><p class="fineprint">${esc(
      t("primaryEvacPointsNote"),
    )}</p>`;
  }
  return "";
}

/** A 128px color-coded row: accordion (button) or link row. Collapsed by default. */
export function rowHtml(row: DecisionRow): string {
  const tone = isRowTone(row.tone) ? row.tone : "why";
  const label = `<span class="label">${esc(row.label)}${
    row.sublabel ? `<span class="row-sub">${esc(row.sublabel)}</span>` : ""
  }</span>`;
  const bubble = `<div class="icon-bubble">${icon(row.icon)}</div>`;
  if (row.action === "download-maps") {
    return `<button class="row-link acc-${tone}" type="button" data-download-maps>${bubble}${label}${icon("chevron")}</button>`;
  }
  const href = safeHref(row.href);
  if (href) {
    return `<a class="row-link acc-${tone}" href="${esc(href)}">${bubble}${label}${icon("chevron")}</a>`;
  }
  return `<div class="acc acc-${tone}"><button class="acc-row" type="button" aria-expanded="false">${bubble}${label}${icon(
    "chevron",
  )}</button>${panel(row)}</div>`;
}

export function rowsHtml(rows: DecisionRow[]): string {
  return `<div class="acc-stack">${rows.map(rowHtml).join("")}</div>`;
}

export const PRACTICE_BANNER = `<div class="practice-bar" role="status"><strong>${t("practiceBannerStrong")}</strong>${t("practiceBannerRest")}</div>`;
