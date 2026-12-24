import { t } from "../i18n/en";
import type { DeviceFix, LocationStatus } from "../location/locationSource";
import { phoneShell, type FrameOpts } from "../screens/shell";
import { fillTemplate } from "../tabs/tabsCopy";
import { esc } from "../ui/html";
import { icon } from "../ui/icons";
import { areaCopy as c } from "./areaCopy";
import { sameArea, type AreaOption, type AreaState } from "./areaState";

export function locateIcon(off = false): string {
  return `<svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="7"/><path d="M12 1v5m0 12v5M1 12h5m12 0h5${off ? "M4 4l16 16" : ""}"/>${off ? "" : '<circle cx="12" cy="12" r="3"/>'}</svg>`;
}

const spinner = '<span class="area-spinner" aria-hidden="true"></span>';
const mapIcon = '<svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2"><path d="m3 5 6-2 6 3 6-2v15l-6 2-6-3-6 2ZM9 3v15M15 6v15"/></svg>';
const searchIcon = '<svg width="21" height="21" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2"><circle cx="10" cy="10" r="6"/><path d="m15 15 6 6"/></svg>';
const lockIcon = '<svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2"><rect x="6" y="10" width="12" height="10" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/></svg>';

function button(action: string, label: string, primary = false, before = "", busy = false): string {
  return `<button type="button" class="area-button${primary ? " area-primary" : ""}" data-area-action="${action}"${busy ? ' disabled aria-busy="true"' : ""}>${before}<span>${esc(label)}</span></button>`;
}

const reasons = {
  denied: [c.C6, c.C7],
  unavailable: [c.C8, c.C9],
  unsupported: [c.C8, c.C9],
  timeout: [c.C10, c.C11],
  outside: [c.C12, c.C13],
} as const;

export function areaPickerScreen(frame: FrameOpts, o: {
  back?: string;
  first: boolean;
  reason?: LocationStatus;
  busy: boolean;
  deletedNotice?: string;
  pendingNotice?: string;
  downloadNotice?: { areaId: string; areaName: string; percent: number };
  errorNotice?: string;
}): string {
  const reason = o.reason && o.reason in reasons ? reasons[o.reason as keyof typeof reasons] : undefined;
  const retry = button("read", o.busy ? c.C5 : o.reason === "outside" ? c.C16 : reason ? c.C15 : c.C3,
    o.reason !== "denied" && o.reason !== "outside", o.busy ? spinner : locateIcon(), o.busy);
  const deletedNoticeHtml = o.deletedNotice
    ? `<div class="area-reason area-deleted-notice" role="status" data-area-deleted-notice>${icon("info")}<div>${esc(o.deletedNotice)}</div></div>`
    : "";
  const pendingNoticeHtml = o.pendingNotice
    ? `<div class="area-reason area-pending-notice" role="status" data-area-pending-notice>${icon("info")}<div>${esc(o.pendingNotice)}</div></div>`
    : "";
  const downloadNoticeHtml = o.downloadNotice
    ? `<div class="area-reason area-download-notice" role="status" data-area-download-progress="${esc(o.downloadNotice.areaId)}">${spinner}<div><strong data-area-download-text>${esc(t("area.downloads.progress", { areaName: o.downloadNotice.areaName, percent: o.downloadNotice.percent }))}</strong><div>Includes map, evacuation zones, and assembly areas for offline use. ${esc(t("area.downloads.keepOpen"))}</div></div></div>`
    : "";
  const errorNoticeHtml = o.errorNotice
    ? `<div class="area-reason area-error-notice" role="alert" data-area-error-notice>${icon("info")}<div>${esc(o.errorNotice)}</div></div>`
    : "";
  return phoneShell({
    frame,
    top: `<header class="area-heading">${o.back ? `<a class="area-back" href="${esc(o.back)}" aria-label="${esc(t("back"))}">${icon("back")}</a>` : ""}<h1>${esc(c.C1)}</h1></header>`,
    body: `<div class="body area-picker">${deletedNoticeHtml}${pendingNoticeHtml}${downloadNoticeHtml}${errorNoticeHtml}<div data-area-picker-suggestion></div>${reason
      ? `<div class="area-reason" role="status">${icon("info")}<div><strong>${esc(reason[0])}</strong><div>${esc(reason[1])}</div></div></div>`
      : o.first ? `<p class="area-intro">${esc(c.C2)}</p>` : ""}<div class="area-actions">${o.reason === "denied" ? button("instructions", c.C14, false, icon("info")) : ""}${retry}</div>${
      o.first && !reason && !o.busy ? `<p class="area-note">${icon("info", 18)}<span>${esc(c.C4)}</span></p>` : ""
    }<div class="area-search">${searchIcon}<input type="text" role="searchbox" data-area-search aria-label="${esc(c.C17)}" placeholder="${esc(c.C17)}" autocomplete="off"><button type="button" data-area-action="clear" aria-label="${esc(c.C25)}" hidden>×</button></div><p class="area-note">${lockIcon}<span>${esc(c.C18)}</span></p><div class="sr-only" role="status" aria-live="polite" data-area-search-status></div><div data-area-results></div><div class="area-manager-entry"><a class="area-button" href="#/areas?from=area" data-areas-link>${esc(t("area.downloads.title"))}</a></div></div>`,
  });
}

const normalize = (value: string) => value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

function highlight(value: string, query: string): string {
  if (!query) return esc(value);
  const parts = Array.from(value);
  const index = normalize(value).indexOf(query);
  if (index < 0) return esc(value);
  let offset = 0;
  return parts.map((part) => {
    const start = offset;
    offset += normalize(part).length;
    return start < index + query.length && offset > index ? `<mark>${esc(part)}</mark>` : esc(part);
  }).join("").replaceAll("</mark><mark>", "");
}

export function areaResults(state: AreaState, value: string) {
  const query = normalize(value.trim());
  const results = state.options.map((option, index) => ({ option, index })).filter(({ option }) =>
    normalize(option.display + " " + (option.detail ?? "")).includes(query));
  if (!results.length) {
    const title = fillTemplate(c.C23, { query: value.trim() });
    return { announcement: `${title}. ${c.C24}`, html: `<div class="area-empty"><strong>${esc(title)}</strong><p>${esc(c.C24)}</p>${button("clear", c.C25)}</div>` };
  }
  const title = query ? fillTemplate(c.C20.split(" / ")[results.length === 1 ? 0 : 1]!, { n: String(results.length) }) : c.C19;
  const html = `<p class="area-list-title">${esc(title)}</p>${results.map(({ option, index }) => {
    const current = sameArea(option, state.selected());
    const detail = option.kind === "county" ? c.C22 : option.detail;
    return `<button type="button" class="area-option${current ? " area-current" : ""}" data-area-pick="${index}">${mapIcon}<span class="area-option-name">${highlight(option.display, query)}${detail ? `<small>${highlight(detail, query)}</small>` : ""}${current ? `<small class="area-current-tag">${esc(c.C21)}</small>` : ""}</span>${icon("chevron")}</button>`;
  }).join("")}`;
  return { announcement: title, html };
}

export function closeLocationInstructions(sheet: HTMLDialogElement): void {
  if (typeof sheet.close === "function") sheet.close();
  else sheet.dispatchEvent(new Event("close"));
}

export function showLocationInstructions(host: HTMLElement, opener = host.querySelector<HTMLElement>('[data-area-action="instructions"]')): void {
  if (host.querySelector("[data-area-instructions]")) return;
  host.insertAdjacentHTML("beforeend", `<dialog class="area-sheet" data-area-instructions aria-labelledby="location-instructions-title"><h2 id="location-instructions-title" tabindex="-1" autofocus>${esc(c.C26)}</h2><ul>${[c.C27, c.C28, c.C29].map((line) => `<li>${esc(line)}</li>`).join("")}</ul><p>${esc(c.C30)}</p><div class="area-actions">${button("read", c.C15, true, locateIcon())}${button("close-instructions", c.C31)}</div></dialog>`);
  const sheet = host.querySelector<HTMLDialogElement>("[data-area-instructions]")!;
  sheet.addEventListener("close", () => { sheet.remove(); opener?.focus(); }, { once: true });
  if (typeof sheet.showModal === "function") sheet.showModal();
  else {
    sheet.setAttribute("open", "");
    sheet.addEventListener("keydown", (event) => {
      if (event.key === "Escape") closeLocationInstructions(sheet);
    });
  }
  sheet.querySelector("h2")?.focus({ preventScroll: true });
  sheet.scrollTop = 0;
}

interface ChromeArea {
  area: AreaOption;
  setup: AreaState;
  busy: boolean;
  demo: boolean;
  located: DeviceFix | undefined;
  official: boolean;
  zone?: string;
}

function source(o: ChromeArea): string {
  return o.demo ? c.C36 : o.setup.selected()?.source === "detected" ? c.C34 : c.C35;
}

function actions(o: ChromeArea): string {
  if (o.busy) return `<div class="area-actions area-home-links">${button("open", c.C33)}</div>`;
  if (o.demo) return "";
  const manual = source(o) === c.C35;
  return `<div class="area-actions area-home-actions${manual ? "" : " area-home-links"}">${manual ? button("read", c.C3, false, locateIcon()) : ""}${button("open", c.C39)}</div>`;
}

const withState = (template: string, state: string) => state ? template : template.replaceAll(", {State}", "");

export function navAreaSuggestion(o: ChromeArea, destination?: string): string {
  const next = o.setup.suggestion();
  if (!next || !destination) return "";
  const values = { New: next.name, State: next.state ?? o.area.state ?? "", point: destination };
  return fillTemplate(withState(c.C46, values.State), values) + (o.official ? ` ${t("followOfficials")}` : "");
}

export function areaSuggestionHtml(o: ChromeArea, surface: "home" | "map"): string {
  const next = o.setup.suggestion();
  if (!next) return "";
  const { area: old } = o;
  const values = { New: next.name, Old: old.name, State: next.state ?? old.state ?? "" };
  const title = fillTemplate(withState(c.C42, values.State), values);
  const oldValues = { ...values, State: old.state ?? "" };
  const oldArea = withState(c.C43, oldValues.State);
  const body = surface === "home"
    ? fillTemplate(oldArea, oldValues)
    : (o.official ? fillTemplate(c.alertSuggestion, values) + " " : "")
      + fillTemplate(oldArea.split(". ")[0]! + ".", oldValues);
  return `<section class="area-suggestion${surface === "map" ? " area-map-toast" : ""}"><div data-area-suggestion-copy><strong>${esc(title)}${surface === "map" ? "." : ""}</strong> <p>${esc(body)}</p></div><div class="area-actions">${button("switch", fillTemplate(c.C44, values), true)}${button("keep", fillTemplate(c.C45, values))}</div></section>`;
}

export function homeAreaHtml(o: ChromeArea, mapHref: string, warning = false): string {
  const suggestion = areaSuggestionHtml(o, "home");
  if (warning) {
    return `${suggestion}<p class="area-warning-source">${esc(o.demo ? c.C36 : source(o) === c.C34 ? c.C37 : c.C38)}</p>${actions(o)}`;
  }
  if (o.busy) return `<div class="area-home-row area-manual" aria-disabled="true" aria-busy="true">${spinner}<span>${esc(c.C5)}<small>${esc(c.C32)}</small></span></div>${actions(o)}`;
  const manual = source(o) === c.C35;
  const zone = !manual && o.zone ? `${o.zone} · ` : "";
  return `${suggestion}<a class="area-home-row${manual ? " area-manual" : ""}" href="${esc(mapHref)}">${mapIcon}<span>${esc(o.area.display)}<small>${esc(zone + source(o))}</small></span>${icon("chevron")}</a>${actions(o)}`;
}

export function mapAreaHtml(o: ChromeArea): string {
  return `<button type="button" class="area-chip" data-area-action="open" aria-label="${esc(o.busy ? c.C33 : fillTemplate(c.C40, { Area: o.area.display, source: source(o) }))}">${o.busy
    ? `${spinner}<span>${esc(c.C5)}</span>`
    : `<span>${esc(o.area.display)}<small>${esc(source(o))}</small></span><span aria-hidden="true">▾</span>`}</button>${areaSuggestionHtml(o, "map")}`;
}

export function mapLocateHtml(o: Pick<ChromeArea, "busy" | "located">): string {
  if (o.busy) return "";
  return `<button type="button" class="mapbtn area-locate" data-area-action="locate" aria-label="${esc(o.located ? c.C41 : c.C3)}">${locateIcon(!o.located)}</button>`;
}
