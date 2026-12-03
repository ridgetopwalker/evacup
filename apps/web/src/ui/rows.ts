import type { DecisionRow } from "../adapter/types";
import { esc } from "./html";
import { icon } from "./icons";

function panel(row: DecisionRow): string {
  const ps = (row.paragraphs ?? []).map((p) => `<p>${esc(p)}</p>`).join("");
  const list = row.checklist?.length
    ? `<ul class="checklist"${ps ? "" : ' style="margin-top:0"'}>${row.checklist
        .map((c) => `<li><span class="check"></span>${esc(c.label)}</li>`)
        .join("")}</ul>`
    : "";
  return `<div class="acc-panel">${ps}${list}</div>`;
}

/** A 128px color-coded row: accordion (button) or link row. Collapsed by default. */
export function rowHtml(row: DecisionRow): string {
  const label = `<span class="label">${esc(row.label)}${
    row.sublabel ? `<span class="row-sub">${esc(row.sublabel)}</span>` : ""
  }</span>`;
  const bubble = `<div class="icon-bubble">${icon(row.icon)}</div>`;
  if (row.href) {
    return `<a class="row-link acc-${row.tone}" href="${esc(row.href)}">${bubble}${label}${icon("chevron")}</a>`;
  }
  return `<div class="acc acc-${row.tone}"><button class="acc-row" type="button" aria-expanded="false">${bubble}${label}${icon(
    "chevron",
  )}</button>${panel(row)}</div>`;
}

export function rowsHtml(rows: DecisionRow[]): string {
  return `<div class="acc-stack">${rows.map(rowHtml).join("")}</div>`;
}

export const PRACTICE_BANNER = `<div class="practice-bar" role="status"><strong>PRACTICE</strong> · This is not a real emergency</div>`;
