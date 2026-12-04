import { esc } from "../ui/html";
import { icon } from "../ui/icons";
import { TEST_BUILD_BANNER_TEXT } from "../ui/testBanner";
import type { ScenarioId } from "../adapter/types";
import { tabsCopy } from "./tabsCopy";
import type { AlertState } from "./alertState";

export type TabId = "home" | "map" | "points" | "more";

const TAB_ICON: Record<TabId, string> = {
  home: `<svg viewBox="0 0 24 24" width="26" height="26" aria-hidden="true" focusable="false"><path d="M3 11.2 12 3.5l9 7.7V21h-6v-6H9v6H3Z" fill="currentColor"/></svg>`,
  map: `<svg viewBox="0 0 24 24" width="26" height="26" aria-hidden="true" focusable="false"><path d="M3 6.2 9 3.5l6 2.7 6-2.7v14.3l-6 2.7-6-2.7-6 2.7Z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><path d="M9 3.5v14.3M15 6.2v14.3" stroke="currentColor" stroke-width="2"/></svg>`,
  points: `<svg viewBox="0 0 24 24" width="26" height="26" aria-hidden="true" focusable="false"><path d="M12 22s7-6.4 7-12a7 7 0 1 0-14 0c0 5.6 7 12 7 12Z" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="12" cy="10" r="2.6" fill="currentColor"/></svg>`,
  more: `<svg viewBox="0 0 24 24" width="26" height="26" aria-hidden="true" focusable="false"><circle cx="5" cy="12" r="2.3" fill="currentColor"/><circle cx="12" cy="12" r="2.3" fill="currentColor"/><circle cx="19" cy="12" r="2.3" fill="currentColor"/></svg>`,
};

const TAB_LABEL: Record<TabId, string> = {
  home: tabsCopy.tabHome,
  map: tabsCopy.tabMap,
  points: tabsCopy.tabPoints,
  more: tabsCopy.tabMore,
};

/** Query that keeps the preview alert scenario and practice flag across tabs. */
export function scenarioQuery(scenario: ScenarioId, practice: boolean, extra: Record<string, string> = {}): string {
  const q = new URLSearchParams();
  if (scenario !== "safe") q.set("scenario", scenario);
  if (practice) q.set("practice", "1");
  for (const [k, v] of Object.entries(extra)) q.set(k, v);
  const s = q.toString();
  return s ? `?${s}` : "";
}

export function tabHref(tab: TabId, scenario: ScenarioId, practice: boolean): string {
  return `#/${tab}${scenarioQuery(scenario, practice)}`;
}

export function tabBarHtml(active: TabId | null, scenario: ScenarioId, practice: boolean): string {
  const items = (["home", "map", "points", "more"] as TabId[])
    .map((tab) => {
      const on = tab === active;
      return `<a class="tab${on ? " active" : ""}" href="${esc(tabHref(tab, scenario, practice))}" data-tab="${tab}"${
        on ? ' aria-current="page"' : ""
      }><span class="tab-pill">${TAB_ICON[tab]}</span><span class="tab-label">${esc(TAB_LABEL[tab])}</span></a>`;
    })
    .join("");
  return `<nav class="tab-bar" aria-label="Main">${items}</nav>`;
}

const CHEVRON_RIGHT = `<svg viewBox="0 0 24 24" width="26" height="26" aria-hidden="true" focusable="false"><path d="M9 5l7 7-7 7" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

/**
 * Persistent GO NOW bar (spec v2 section 3.1).
 * Warning: one tap starts directions. Otherwise: opens the GO NOW start screen.
 */
export function goNowBarHtml(alert: AlertState, scenario: ScenarioId, practice: boolean): string {
  const warning = alert.kind === "warning";
  const href = warning ? `#/nav${scenarioQuery(scenario, practice, { start: "1" })}` : `#/start${scenarioQuery(scenario, practice)}`;
  const sub = warning ? tabsCopy.barWarningSub : tabsCopy.barStandbySub;
  const aria = warning ? tabsCopy.barWarningAria : tabsCopy.barStandbyAria;
  return `<div class="gonow-bar-slot"><a class="gonow-bar" data-gonow-bar="${warning ? "warning" : "standby"}"${
    warning ? ' data-start-nav="1"' : ""
  } href="${esc(href)}" aria-label="${esc(aria)}"><span class="gonow-ico" aria-hidden="true">${icon(
    "up-arrow",
    30,
  )}</span><span class="gonow-txt"><span class="gonow-main"><span class="go-word">GO</span> <span class="now">NOW</span></span><span class="gonow-sub" aria-hidden="true">${esc(
    sub,
  )}</span></span><span class="gonow-chev" aria-hidden="true">${CHEVRON_RIGHT}</span></a></div>`;
}

/** Test-build banner in layout flow at the top of the app. */
export function testBannerFlowHtml(visible: boolean): string {
  if (!visible) return "";
  return `<div class="test-build-banner" role="status" data-test-banner>${TEST_BUILD_BANNER_TEXT}</div>`;
}

/**
 * Official alert banner (Advisory / Watch / other official messages), issuer wording.
 * Whole banner is a link to the pushed official-alert screen.
 */
export function officialAlertBannerHtml(
  alert: AlertState,
  scenario: ScenarioId,
  practice: boolean,
  opts: { compact?: boolean; inline?: boolean } = {},
): string {
  // Lawyer 2:17 (a): the arrival state on Home keeps the official alert banner (issuer wording), also for a Warning.
  if (alert.kind !== "advisory" && alert.kind !== "other" && !(opts.inline && alert.kind === "warning")) return "";
  const href = `#/alert${scenarioQuery(scenario, practice)}`;
  return `<a class="official-alert-banner${opts.compact ? " one-line" : ""}${opts.inline ? " inline" : ""}" data-official-alert-banner href="${esc(
    href,
  )}" aria-label="${esc(`${tabsCopy.officialAlertRegion}: ${alert.eventName}. ${alert.issuerLine}`)}"><span class="oab-ico" aria-hidden="true">${icon(
    "warning",
    22,
  )}</span><span class="oab-txt"><strong class="oab-event">${esc(alert.eventName)}</strong>${
    opts.compact ? "" : `<span class="oab-issuer">${esc(alert.issuerLine)}</span>`
  }</span><span class="oab-chev" aria-hidden="true">${CHEVRON_RIGHT}</span></a>`;
}
