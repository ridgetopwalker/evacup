import { t } from "../i18n/en";
import type { DecisionView } from "../adapter/types";
import { formatLocalTime } from "../ui/time";
import { esc, escBr, navHref } from "../ui/html";
import { icon } from "../ui/icons";
import { PRACTICE_BANNER, rowsHtml } from "../ui/rows";
import { brandHeader, phoneShell, type FrameOpts } from "./shell";

// The up-arrow icon used on the GO buttons.
const UP = (size: number) => icon("up-arrow", size);

/** EvacUp's own stay/go advice is labeled so it is not read as an official NWS/NTWC statement. */
function guidanceLabel(): string {
  return `<p class="guidance-label" data-guidance-label>${esc(t("evacupGuidance"))}</p>`;
}

// The Yes / No question card about flash-flood risk (`floodAsk`), with a dismiss link.
// Returns an empty string when the view has no question.
function floodAskHtml(d: DecisionView): string {
  if (!d.floodAsk) return "";
  return `<div class="flood-ask" data-flood-ask><p class="flood-ask-q">${esc(
    d.floodAsk.question,
  )}</p><div class="flood-ask-actions"><a class="btn primary flood-ask-btn" href="${esc(
    d.floodAsk.yesHref,
  )}">${esc(t("yes"))}</a><a class="btn ghost flood-ask-btn" href="${esc(d.floodAsk.noHref)}">${esc(
    t("no"),
  )}</a></div><a class="flood-ask-dismiss" href="${esc(d.floodAsk.dismissHref)}">${esc(t("floodAskDismiss"))}</a></div>`;
}

// The expected tsunami arrival window line; empty when the view has none.
function arrivalWindowHtml(d: DecisionView): string {
  if (!d.arrivalWindowText) return "";
  return `<p class="arrival-window" data-arrival-window>${esc(d.arrivalWindowText)}</p>`;
}

// Builds the screen for a decision view. A flash-flood view has its own layout. All other
// views are chosen by `d.level`: Home (no alert), GO, GO NOW, STAY, and no-data. Text
// from the view is escaped with `esc`, or `escBr` where line breaks are kept. Every view
// except Home labels the evacuation guidance as EvacUp's own, not an official statement.
/** Home (safe), GO, GO NOW, STAY, no-data, flash-flood and distant-tsunami screens. */
export function decisionScreen(d: DecisionView, frame: FrameOpts): string {
  const practice = d.practice ? PRACTICE_BANNER : "";
  if (d.hazard === "flood") {
    const goNow = d.level === "go-now";
    return phoneShell({
      frame,
      tone: goNow ? "alert" : undefined,
      lightChrome: goNow,
      top: brandHeader(frame, goNow ? { light: true, pillText: t("mockupExample") } : undefined),
      body: `<div class="body">${practice}<div class="kicker${goNow ? "" : " kicker-advisory"}">${esc(
        d.kicker,
      )}</div><h1 class="h-decision${goNow ? "" : " h-decision-flood"}">${
        goNow ? `${t("go")} <span class="now">${t("nowWord")}</span>` : esc(d.headline)
      }</h1>${
        d.subline ? `<p class="lede${goNow ? " go-now-lede" : " flood-lede"}">${esc(d.subline)}</p>` : ""
      }${floodAskHtml(d)}${guidanceLabel()}${rowsHtml(d.rows)}<div class="spacer"></div></div>`,
      bottom: goNow
        ? `<a class="btn go" href="${navHref("go-now", d.practice)}"><span class="go-main">${UP(
            32,
          )} ${t("go")} <span class="now-on-light">${t("nowWord")}</span></span><span class="sub">${t("floodGoNowSub")}</span></a>`
        : `<a class="btn primary" href="#/home">${t("gotIt")}</a>`,
    });
  }
  switch (d.level) {
    case "safe":
      return phoneShell({
        frame,
        top: brandHeader(frame),
        body: `<div class="body">${practice}<div class="status-line"><div class="mark-sm">${icon("check")}</div><div><h1 class="h-status">${escBr(
          d.headline,
        )}</h1><p class="home-subline" data-earthquake-warning>${esc(t("earthquakeWarningSubline"))}</p></div></div>${rowsHtml(d.rows)}<div class="spacer"></div></div>`,
        bottom: `<a class="btn primary" href="#/practice">${t("practice")}</a>`,
      });
    case "go":
      return phoneShell({
        frame,
        tone: "go-level",
        top: brandHeader(frame),
        body: `<div class="body">${practice}<div class="kicker kicker-advisory">${esc(d.kicker)}</div><h1 class="h-decision">${t("go")}</h1><p class="go-window">${esc(
          d.windowText ?? "",
        )}</p>${guidanceLabel()}${rowsHtml(d.rows)}<div class="spacer"></div></div>`,
        // Sean 13:19: "GO to high ground" is 128px, same as the upper rows (.btn-row).
        bottom: `<a class="btn primary btn-row" href="${navHref("go", d.practice)}">${UP(28)} ${t("goToHighGround")}</a>`,
      });
    case "go-now":
      return phoneShell({
        frame,
        tone: "alert",
        lightChrome: true,
        top: brandHeader(frame, { light: true, pillText: t("mockupExample") }),
        body: `<div class="body">${practice}<div class="kicker">${esc(d.kicker)}</div><h1 class="h-decision">${t("go")} <span class="now">${t("nowWord")}</span></h1><p class="lede go-now-lede">${esc(
          d.subline ?? "",
        )}</p>${arrivalWindowHtml(d)}<div class="go-now-rows">${guidanceLabel()}${rowsHtml(d.rows)}</div><div class="spacer"></div></div>`,
        // Sean 13:19: white "GO NOW" button is 150px (1.5x the old 100px) (.btn.go).
        bottom: `<a class="btn go" href="${navHref("go-now", d.practice)}"><span class="go-main">${UP(
          32,
        )} ${t("go")} <span class="now-on-light">${t("nowWord")}</span></span><span class="sub">${t("goNowSub")}</span></a>`,
      });
    case "no-data":
      return phoneShell({
        frame,
        top: brandHeader(frame),
        body: `<div class="body">${practice}<div class="status-line"><div><h1 class="h-status h-status-nodata">${escBr(
          t("alertFeedStale"),
        )}</h1><p class="home-subline" data-earthquake-warning>${esc(t("earthquakeWarningSubline"))}</p></div></div><div class="stale-feed" role="status" data-stale-feed><p class="last-heard" data-last-heard>${esc(
          d.lastHeardAt ? `${t("lastHeard")}${formatLocalTime(d.lastHeardAt)}` : t("lastUpdateUnknown"),
        )}</p><p>${esc(t("followLocalOfficials"))}</p></div>${guidanceLabel()}${rowsHtml(d.rows)}<div class="spacer"></div></div>`,
        bottom: `<a class="btn primary" href="#/practice">${t("practice")}</a>`,
      });
    case "stay":
      return phoneShell({
        frame,
        tone: "stay",
        top: brandHeader(frame),
        body: `<div class="body">${practice}<div class="kicker kicker-advisory">${esc(
          d.kicker,
        )}</div><h1 class="h-decision stay-headline">${t("stay")}</h1><p class="lede stay-lede">${esc(
          d.subline ?? "",
        )}</p>${guidanceLabel()}${rowsHtml(d.rows)}<div class="spacer"></div></div>`,
        bottom: `<a class="btn primary" href="#/home">${t("gotIt")}</a>`,
      });
  }
}
