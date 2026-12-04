import { dangerZoneLegendHtml, dangerZoneToggleInner } from "../ui/dangerZoneToggle";
import { t } from "../i18n/en";
import type { AlertDetailView, EvacPoint, MapPackStatus, OfficialAlertText } from "../adapter/types";
import { aboutHref, type CreditFlags } from "../router";
import { formatPtHm } from "../ui/time";
import { esc, safeHref } from "../ui/html";
import { icon } from "../ui/icons";
import { rowHtml } from "../ui/rows";
import { backHeader, phoneShell, type FrameOpts } from "./shell";

function lastHeardHtml(iso: string | undefined): string {
  const text = iso ? `${t("lastHeard")}${formatPtHm(iso)}` : t("lastUpdateUnknown");
  return `<p class="last-heard" data-last-heard>${esc(text)}</p>`;
}

function staleHtml(detail: AlertDetailView): string {
  if (!detail.feedStale) return "";
  return `<div class="stale-feed" role="status" data-stale-feed><p>${esc(t("alertFeedStale"))}</p>${lastHeardHtml(
    detail.lastHeardAt,
  )}<p>${esc(t("followLocalOfficials"))}</p></div>`;
}

/** Official alert text, word for word, with its source and "as of" time. */
function officialAlertHtml(o: OfficialAlertText | undefined): string {
  if (!o) return "";
  const part = (label: string, text: string | undefined) =>
    text === undefined
      ? ""
      : `<p class="official-field-label">${esc(label)}</p><blockquote class="official-text">${esc(text)}</blockquote>`;
  const practice = o.practice ? `<p class="official-practice">${esc(t("practiceAlert"))}</p>` : "";
  return `<section class="official-alert" data-official-alert>${practice}<p class="official-source">${esc(
    o.sourceLabel,
  )}</p><p class="official-asof">${esc(o.asOfText)}</p>${part(t("officialHeadline"), o.headline)}${part(
    t("officialDescription"),
    o.description,
  )}${part(t("officialInstruction"), o.instruction)}</section>`;
}

export function alertDetailScreen(detail: AlertDetailView, frame: FrameOpts, backHref = "#/go-now"): string {
  const officialHref = safeHref(detail.officialUrl);
  const heading = detail.feedStale
    ? esc(t("copyWeDonTHaveEnoughData"))
    : detail.headingLevel === "go-now"
      ? `${t("go")} <span class="now-on-light">${t("nowWord")}</span>${t("goNowToHighGround")}`
      : esc(detail.heading);
  return phoneShell({
    frame,
    top: backHeader(backHref, frame),
    body: `<div class="body"><h1 class="h-status alert-heading">${heading}</h1>${staleHtml(detail)}${officialAlertHtml(
      detail.officialAlert,
    )}<p class="guidance-label" data-guidance-label>${esc(t("evacupGuidance"))}</p><div class="acc-stack">${rowHtml(
      { tone: "why", icon: "info", label: t("why"), paragraphs: detail.why },
    )}${rowHtml({ tone: "source", icon: "info", label: t("sourceAndTime"), paragraphs: detail.sourceParagraphs })}</div><div class="spacer"></div></div>`,
    bottom: officialHref
      ? `<a class="link-out link-out-tall" href="${esc(officialHref)}" target="_blank" rel="noopener noreferrer"><span>${esc(
          detail.officialLabel,
        )}</span>${icon("external")}</a>`
      : "",
  });
}

export function practiceScreen(frame: FrameOpts): string {
  return phoneShell({
    frame,
    top: `<div class="tape" aria-hidden="true"></div>`,
    body: `<div class="body practice-body"><div class="practice-bar" role="status"><strong>${t("practiceBannerStrong")}</strong>${t("practiceBannerRest")}</div><h1 class="h-status page-title">${t("practiceTitle")}</h1><div class="acc-stack">${rowHtml(
      {
        tone: "why",
        icon: "info",
        label: t("otherHazards"),
        paragraphs: [
          t("otherHazardsBody"),
        ],
      },
    )}</div><div class="spacer"></div></div>`,
    bottom: `<a class="btn primary" href="#/go-now?practice=1">${icon("waves")} ${t("startTsunamiPractice")}</a>`,
  });
}

function pointMapHtml(p: EvacPoint): string {
  if (!p.location) {
    return `<p class="fineprint">${esc(t("pointNoLocation"))}</p>`;
  }
  const [lng, lat] = p.location;
  return `<div class="zone-toggle-host"><div class="point-mini-map" data-point-map data-lng="${esc(String(lng))}" data-lat="${esc(String(lat))}" role="img" aria-label="${esc(p.name)}"></div><button type="button" class="danger-zone-toggle compact" data-danger-zone-toggle aria-pressed="false" aria-label="${esc(t("showDangerZone"))}" title="${esc(t("showDangerZone"))}">${dangerZoneToggleInner(false)}</button>${dangerZoneLegendHtml(true)}</div><p class="point-map-credit">© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">${esc(t("pointMapCredit").replace(/^©\s*/, ""))}</a></p>`;
}

function pointRowHtml(p: EvacPoint): string {
  const tone = p.inZone ? "zone" : "points";
  const bubble = `<div class="icon-bubble">${icon(p.inZone ? "warning" : "pin")}</div>`;
  return `<div class="acc acc-${tone}"><button class="acc-row" type="button" aria-expanded="false">${bubble}<span class="label">${esc(p.name)}</span>${icon(
    "chevron",
  )}</button><div class="acc-panel"><p>${esc(p.detail)}</p>${pointMapHtml(p)}</div></div>`;
}

export function pointsScreen(points: EvacPoint[], frame: FrameOpts, _flags?: CreditFlags, opts: { tab?: boolean } = {}): string {
  const rows = points.map(pointRowHtml).join("");
  return phoneShell({
    frame,
    top: opts.tab ? "" : backHeader("#/home", frame),
    body: `<div class="body"><h1 class="h-status page-title-tight">${t("pointsTitle")}</h1><div class="acc-stack">${rows}</div><form class="add-point" id="add-point-form" hidden><label for="add-point-name">${t("nameThisPoint")}</label><input id="add-point-name" name="name" maxlength="80" autocomplete="off" required /><div class="add-point-actions"><button class="btn primary" type="submit">${t("saveOnDevice")}</button><button class="btn ghost" type="button" data-cancel-add>${t("cancel")}</button></div><p class="fineprint">${t("pointsFineprint")}</p></form><div class="spacer"></div></div>`,
    bottom: `<button class="btn primary" type="button" data-add-point>${icon("plus")} ${t("addPoint")}</button>`,
  });
}

export function mapsScreen(pack: MapPackStatus, frame: FrameOpts, flags?: CreditFlags, backHref = "#/home"): string {
  const on = pack.autoDownloadOnAlert;
  return phoneShell({
    frame,
    top: backHeader(backHref, frame),
    body: `<div class="body"><h1 class="h-status page-title-tight">${t("offlineMaps")}</h1><div class="acc-stack"><div class="acc acc-settings"><div class="acc-header"><button class="acc-row" type="button" aria-expanded="false"><span class="label label-flex">${t("autoDownload")}</span>${icon(
      "chevron",
    )}</button><button class="toggle${on ? "" : " off"}" type="button" role="switch" aria-checked="${on}" aria-label="${t("autoDownloadState")}, ${
      on ? t("on") : t("off")
    }" data-toggle-autodownload></button></div><div class="acc-panel acc-panel-indent">${t("autoDownloadPanel")}</div></div>${rowHtml(
      {
        tone: "maps",
        icon: "download",
        label: t("downloadMapsForMyArea"),
        sublabel: pack.mapsSaved ? `${t("mapsSavedOffline")} · ${pack.sizeLabel}` : undefined,
        action: "download-maps",
      },
    )}${rowHtml({ tone: "source", icon: "info", label: t("aboutTitle"), href: aboutHref("maps", flags) })}</div><div class="spacer"></div></div>`,
  });
}

export { esc };
