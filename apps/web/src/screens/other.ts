import { dangerZoneReasonText } from "../map/customPointFlow";
import { tabsCopy } from "../tabs/tabsCopy";
import { t } from "../i18n/en";
import type { AlertDetailView, EvacPoint, MapPackStatus, OfficialAlertText } from "../adapter/types";
import { aboutHref, type CreditFlags } from "../router";
import { formatPtHm } from "../ui/time";
import { esc, safeHref } from "../ui/html";
import { icon } from "../ui/icons";
import { rowHtml } from "../ui/rows";
import { scenarioQuery } from "../tabs/shellChrome";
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

export function practiceScreen(frame: FrameOpts, tools?: string, startHref = "#/go-now?practice=1"): string {
  const start = `<a class="btn primary" href="${esc(startHref)}">${icon("waves")} ${t("startTsunamiPractice")}</a>`;
  return phoneShell({
    frame,
    top: `<div class="tape" aria-hidden="true"></div>`,
    body: `<div class="body practice-body"><div class="practice-bar" role="status"><strong>${t("practiceBannerStrong")}</strong>${t("practiceBannerRest")}</div><h1 class="h-status page-title">${t("practiceTitle")}</h1>${tools ? start + `<div data-practice-tools>${tools}</div>` : ""}<div class="acc-stack">${rowHtml(
      {
        tone: "why",
        icon: "info",
        label: t("otherHazards"),
        paragraphs: [
          t("otherHazardsBody"),
        ],
      },
    )}</div><div class="spacer"></div></div>`,
    bottom: tools ? undefined : start,
  });
}

/** A Points row (spec v3 section 7): a link to the full-screen Map focused on the point. */
function pointRowHtml(p: EvacPoint, distanceText: string, flags: CreditFlags | undefined): string {
  const tone = p.inZone ? "zone" : "points";
  const href = `#/map${scenarioQuery(flags?.scenario ?? "safe", !!flags?.practice, { focus: p.id, from: "points" })}`;
  const bubble = `<div class="icon-bubble">${icon(p.inZone ? "warning" : "pin")}</div>`;
  const lines = [
    p.detail ? `<span class="row-sub point-row-detail">${esc(p.detail)}</span>` : "",
    p.kind === "custom" && !p.location ? `<span class="row-sub">${esc(t("pointNoLocation"))}</span>` : "",
    // Custom points say so in the list, and a custom point saved inside a tsunami hazard zone
    // (after the two confirmations) carries a visible warning badge.
    p.kind === "custom" ? `<span class="row-sub point-row-custom" data-point-row-custom>${esc(tabsCopy.tagCustom)}</span>` : "",
    p.kind === "custom" && p.inZone === true
      ? `<span class="row-sub point-row-danger" data-point-row-danger>⚠ Inside a tsunami hazard zone</span>`
      : "",
    // Sean (Dec 21, 2026): show the reason the user gave for saving this custom point in the danger zone.
    p.kind === "custom" && dangerZoneReasonText(p.dangerZoneReason)
      ? `<span class="row-sub point-row-reason" data-point-row-reason>${esc(dangerZoneReasonText(p.dangerZoneReason))}</span>`
      : "",
    distanceText ? `<span class="row-sub point-row-distance" data-point-row-distance>${esc(distanceText)}</span>` : "",
  ].join("");
  const row = `<a class="row-link point-row acc-${tone}" data-point-row="${esc(p.id)}" href="${esc(href)}">${bubble}<span class="label"><span class="point-row-name">${esc(
    p.name,
  )}</span>${lines}</span>${icon("chevron")}</a>`;
  if (p.kind !== "custom") return row;
  // Sean (Dec 21, 2026): a saved custom point gets a small Edit button (rename or remove) under its row.
  // The button sits outside the row link, so tapping Edit never opens the Map.
  return `<div class="point-row-group" data-point-group="${esc(p.id)}">${row}<div class="cp-edit-row"><button type="button" class="cp-edit-btn" data-point-edit="${esc(
    p.id,
  )}" aria-label="Edit ${esc(p.name)}">Edit</button></div></div>`;
}

export interface PointsScreenOpts {
  tab?: boolean;
  /** Distance and direction per point id ("0.4 mi northeast"); present only with a location fix. */
  distances?: Record<string, string>;
}

export function pointsScreen(points: EvacPoint[], frame: FrameOpts, flags?: CreditFlags, opts: PointsScreenOpts = {}): string {
  const rows = points.map((p) => pointRowHtml(p, opts.distances?.[p.id] ?? "", flags)).join("");
  return phoneShell({
    frame,
    top: opts.tab ? "" : backHeader("#/home", frame),
    body: `<div class="body"><h1 class="h-status page-title-tight">${t("pointsTitle")}</h1><div class="acc-stack" data-points-list>${rows}</div><form class="add-point" id="add-point-form" hidden><label for="add-point-name">${t("nameThisPoint")}</label><input id="add-point-name" name="name" maxlength="80" autocomplete="off" required /><div class="add-point-actions"><button class="btn primary" type="submit">${t("saveOnDevice")}</button><button class="btn ghost" type="button" data-cancel-add>${t("cancel")}</button></div><p class="fineprint">${t("pointsFineprint")}</p></form><div class="spacer"></div></div>`,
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
