import { esc } from "../ui/html";
import { icon } from "../ui/icons";
import { t } from "../i18n/en";
import type { DecisionRow, ScenarioId } from "../adapter/types";
import { rowsHtml } from "../ui/rows";
import { phoneShell, type FrameOpts } from "../screens/shell";
import { scenarioQuery } from "./shellChrome";
import { fillTemplate, tabsCopy } from "./tabsCopy";
import type { AlertState } from "./alertState";
import type { EvacPoint } from "../adapter/types";
import { destinationSub, isCustom } from "./destination";
import { pointTagsHtml } from "./destinationUi";

// The up-arrow icon used on the start button.
const UP = (size: number) => icon("up-arrow", size);

/**
 * GO NOW start screen (no Warning). Two taps: the bar opened this screen; the big
 * button starts directions. Back returns to the previous tab and starts nothing.
 */
export interface StartDestination {
  point: EvacPoint;
  /** True after the user chose it (not the default nearest). */
  chosen: boolean;
  /** "0.4 mi northeast", only with a fix. */
  distanceText: string;
  /** Show the Change button (feature flag on). */
  canChange: boolean;
}

// The "Going to" block: the point's name, a sub line (nearest or chosen, with distance when
// there is a fix), a note for the user's own points, hazard tags for a point inside the
// hazard zone, and the Change link when the feature flag allows it.
function destinationBlockHtml(d: StartDestination, o: { scenario: ScenarioId; practice: boolean }): string {
  const sub = destinationSub(d.point, d.chosen, d.distanceText);
  const advice = isCustom(d.point)
    ? `<p class="start-dest-sub start-dest-advice" data-start-dest-advice>${esc(tabsCopy.startCustomAdvice)}</p>`
    : "";
  const change = d.canChange
    ? `<a class="dest-change" data-dest-change href="#/choose${esc(scenarioQuery(o.scenario, o.practice, { from: "start" }))}" aria-label="${esc(
        `${tabsCopy.change}. ${tabsCopy.changeDestination}`,
      )}">${esc(tabsCopy.change)}</a>`
    : "";
  return `<section class="start-dest" data-start-dest data-dest-id="${esc(d.point.id)}" data-dest-chosen="${d.chosen ? "1" : "0"}"><div class="start-dest-text"><p class="start-dest-kicker">${esc(
    tabsCopy.goingTo,
  )}</p><p class="start-dest-name" data-start-dest-name>${esc(d.point.name)}</p><p class="start-dest-sub" data-start-dest-sub>${esc(sub)}</p>${advice}${
    d.point.inZone === true ? pointTagsHtml({ ...d.point, kind: "official" }, {}) : ""
  }</div>${change}</section>`;
}

// Builds the GO NOW start screen. During an advisory or other official notice it shows only
// the notice headline and a Back link, with no start button. Otherwise it shows the
// fresh or stale status, the destination block when there is one, and the big GO NOW
// button that starts directions (`start=1`). The button's sub-label names the point when
// it is the user's own point or lies in the hazard zone; otherwise it says "to high ground".
export function goNowStartScreen(
  frame: FrameOpts,
  o: { alert: AlertState; scenario: ScenarioId; practice: boolean; backHref: string; destination?: StartDestination },
): string {
  const back = `<a class="back back-light" data-reset-dest href="${esc(o.backHref)}" aria-label="${esc(t("back"))}">${icon("back")} ${esc(t("back"))}</a>`;
  if (o.alert.kind === "advisory" || o.alert.kind === "other") {
    const headline = o.alert.official?.headline;
    return phoneShell({
      frame,
      tone: "alert",
      lightChrome: true,
      top: `<header class="header start-header">${back}</header>`,
      body: `<div class="body start-body"><p class="kicker" data-start-kicker>${esc(o.alert.eventName)}</p><h1 class="start-advisory-headline" data-start-headline>${esc(
        headline?.trim() ? headline : o.alert.issuerLine,
      )}</h1><p class="lede start-shaking" data-start-shaking>${esc(tabsCopy.advisoryLine)}</p></div>`,
    });
  }
  const stale = o.alert.kind === "none-stale";
  const kicker = stale ? tabsCopy.startKickerStale : tabsCopy.startKickerFresh;
  const status = stale ? tabsCopy.staleLine : tabsCopy.startStatusFresh;
  const grab: DecisionRow = {
    tone: "people",
    icon: "people",
    label: t("copyGrabFamilyAndFriends"),
    sublabel: t("copyDonTPackLeaveNow"),
  };
  const navHref = `#/nav${scenarioQuery(o.scenario, o.practice, { start: "1" })}`;
  const point = o.destination?.point;
  const goSub = point && (isCustom(point) || point.inZone === true)
    ? fillTemplate(tabsCopy.startGoToPoint, { "point name": point.name })
    : t("goNowToHighGround").trim();
  const goLabel = `${t("goNow")} ${goSub}`;
  const body = `<div class="body start-body"><p class="kicker" data-start-kicker>${esc(kicker)}</p><p class="h-decision start-headline" aria-hidden="true">${t(
    "go",
  )} <span class="now">${t("nowWord")}</span></p><p class="lede start-shaking" data-start-shaking>${esc(tabsCopy.startShakingLine)}</p><p class="start-status" data-start-status="${stale ? "stale" : "fresh"}">${esc(status)}</p>${
    o.destination ? destinationBlockHtml(o.destination, o) : ""
  }<div class="start-rows">${rowsHtml([grab])}</div><div class="spacer"></div></div>`;
  return phoneShell({
    frame,
    tone: "alert",
    lightChrome: true,
    top: `<header class="header start-header">${back}<h1 class="start-title">${esc(tabsCopy.startTitle)}</h1></header>`,
    body,
    bottom: `<a class="btn go start-go" data-start-nav="1" href="${esc(navHref)}" aria-label="${esc(goLabel)}"><span class="go-main">${UP(
      32,
    )} ${t("go")} <span class="now-on-light">${t("nowWord")}</span></span><span class="sub">${esc(goSub)}</span></a>`,
  });
}
