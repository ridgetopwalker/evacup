import { t } from "../i18n/en";
import type { DecisionRow, RowTone } from "../adapter/types";
import { ROW_TONES } from "../adapter/types";
import { esc, safeHref } from "./html";
import { icon } from "./icons";

/** Type guard: true when `value` is one of the known row colour tones (ROW_TONES). */
export function isRowTone(value: string): value is RowTone {
  return (ROW_TONES as readonly string[]).includes(value);
}

/** The expandable body of an accordion row: optional paragraphs, then an optional checklist. */
function panel(row: DecisionRow): string {
  const ps = (row.paragraphs ?? []).map((p) => `<p>${esc(p)}</p>`).join("");
  const list = row.checklist?.length
    ? `<ul class="checklist${ps ? "" : " checklist-flush"}">${row.checklist
        .map((c) => `<li><span class="check"></span>${esc(c.label)}</li>`)
        .join("")}</ul>`
    : "";
  return `<div class="acc-panel">${ps}${list}</div>`;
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

/** A stack of rows, in order, inside the accordion container. */
export function rowsHtml(rows: DecisionRow[]): string {
  return `<div class="acc-stack">${rows.map(rowHtml).join("")}</div>`;
}

/** The bar shown at the top of practice screens, saying that it is not a real emergency. */
export const PRACTICE_BANNER = `<div class="practice-bar" role="status"><strong>${t("practiceBannerStrong")}</strong>${t("practiceBannerRest")}</div>`;
