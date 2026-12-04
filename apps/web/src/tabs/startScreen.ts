import { esc } from "../ui/html";
import { icon } from "../ui/icons";
import { t } from "../i18n/en";
import type { DecisionRow, ScenarioId } from "../adapter/types";
import { rowsHtml } from "../ui/rows";
import { phoneShell, type FrameOpts } from "../screens/shell";
import { scenarioQuery } from "./shellChrome";
import { tabsCopy } from "./tabsCopy";
import type { AlertState } from "./alertState";

const UP = (size: number) => icon("up-arrow", size);

/**
 * GO NOW start screen (no Warning). Two taps: the bar opened this screen; the big
 * button starts directions. Back returns to the previous tab and starts nothing.
 */
export function goNowStartScreen(frame: FrameOpts, o: { alert: AlertState; scenario: ScenarioId; practice: boolean; backHref: string }): string {
  const stale = o.alert.kind === "none-stale";
  const advisory = o.alert.kind === "advisory" || o.alert.kind === "other";
  const kicker = advisory ? o.alert.eventName : stale ? tabsCopy.startKickerStale : tabsCopy.startKickerFresh;
  const status = advisory
    ? o.alert.official?.headline?.trim() || o.alert.issuerLine
    : stale
      ? tabsCopy.staleLine
      : tabsCopy.startStatusFresh;
  const grab: DecisionRow = {
    tone: "people",
    icon: "people",
    label: t("copyGrabFamilyAndFriends"),
    sublabel: t("copyDonTPackLeaveNow"),
  };
  const navHref = `#/nav${scenarioQuery(o.scenario, o.practice, { start: "1" })}`;
  return phoneShell({
    frame,
    tone: "alert",
    lightChrome: true,
    top: `<header class="header start-header"><a class="back back-light" href="${esc(o.backHref)}" aria-label="${esc(
      t("back"),
    )}">${icon("back")} ${esc(t("back"))}</a><h1 class="start-title">${esc(tabsCopy.startTitle)}</h1></header>`,
    body: `<div class="body start-body"><p class="kicker" data-start-kicker>${esc(kicker)}</p><p class="h-decision start-headline" aria-hidden="true">${t(
      "go",
    )} <span class="now">${t("nowWord")}</span></p><p class="lede start-shaking" data-start-shaking>${esc(
      tabsCopy.startShakingLine,
    )}</p><p class="start-status" data-start-status="${advisory ? "advisory" : stale ? "stale" : "fresh"}">${esc(
      status,
    )}</p><div class="start-rows">${rowsHtml([grab])}</div><div class="spacer"></div></div>`,
    bottom: `<a class="btn go start-go" data-start-nav="1" href="${esc(navHref)}"><span class="go-main">${UP(
      32,
    )} ${t("go")} <span class="now-on-light">${t("nowWord")}</span></span><span class="sub">${esc(t("goNowToHighGround").trim())}</span></a>`,
  });
}
