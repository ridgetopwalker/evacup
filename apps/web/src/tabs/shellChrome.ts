import { esc } from "../ui/html";
import { icon } from "../ui/icons";
import { TEST_BUILD_BANNER_TEXT } from "../ui/testBanner";
import { testToolsEnabled } from "../testing/testBuild";
import type { ScenarioId } from "../adapter/types";
import { tabsCopy } from "./tabsCopy";
import type { AlertState } from "./alertState";

export type TabId = "home" | "map" | "points" | "more";
/** Tab bar order (spec v3): Home, Map, GO NOW (centre), Points, More. */
export type TabSlot = TabId | "gonow";

// Inline SVG for each tab's icon (the centre GO NOW tab has its own arrow, UP_ARROW_TAB below).
const TAB_ICON: Record<TabId, string> = {
  home: `<svg viewBox="0 0 24 24" width="26" height="26" aria-hidden="true" focusable="false"><path d="M3 11.2 12 3.5l9 7.7V21h-6v-6H9v6H3Z" fill="currentColor"/></svg>`,
  map: `<svg viewBox="0 0 24 24" width="26" height="26" aria-hidden="true" focusable="false"><path d="M3 6.2 9 3.5l6 2.7 6-2.7v14.3l-6 2.7-6-2.7-6 2.7Z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><path d="M9 3.5v14.3M15 6.2v14.3" stroke="currentColor" stroke-width="2"/></svg>`,
  points: `<svg viewBox="0 0 24 24" width="26" height="26" aria-hidden="true" focusable="false"><path d="M12 22s7-6.4 7-12a7 7 0 1 0-14 0c0 5.6 7 12 7 12Z" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="12" cy="10" r="2.6" fill="currentColor"/></svg>`,
  more: `<svg viewBox="0 0 24 24" width="26" height="26" aria-hidden="true" focusable="false"><circle cx="5" cy="12" r="2.3" fill="currentColor"/><circle cx="12" cy="12" r="2.3" fill="currentColor"/><circle cx="19" cy="12" r="2.3" fill="currentColor"/></svg>`,
};

// Visible and accessible name of each tab, from tabsCopy.
const TAB_LABEL: Record<TabId, string> = {
  home: tabsCopy.tabHome,
  map: tabsCopy.tabMap,
  points: tabsCopy.tabPoints,
  more: tabsCopy.tabMore,
};

// Note: the scenario is left out of the query when it is the default one (the ordinary
// no-alert Home), and `extra` entries are added last, so an extra key replaces a same-named one.
/** Query that keeps the preview alert scenario and practice flag across tabs. */
export function scenarioQuery(scenario: ScenarioId, practice: boolean, extra: Record<string, string> = {}): string {
  const q = new URLSearchParams();
  if (scenario !== "safe") q.set("scenario", scenario);
  if (practice) q.set("practice", "1");
  for (const [k, v] of Object.entries(extra)) q.set(k, v);
  if (!testToolsEnabled()) q.delete("scenario");
  const s = q.toString();
  return s ? `?${s}` : "";
}

/** Hash link to a tab, keeping the scenario and practice flag in the query. */
export function tabHref(tab: TabId, scenario: ScenarioId, practice: boolean): string {
  return `#/${tab}${scenarioQuery(scenario, practice)}`;
}

// Arrow icon for the centre GO NOW tab.
const UP_ARROW_TAB = `<svg viewBox="0 0 24 24" width="28" height="28" aria-hidden="true" focusable="false"><path d="M12 3l8 9h-5v9H9v-9H4Z" fill="currentColor"/></svg>`;

/**
 * Five-item tab bar (spec v3). The GO NOW tab is never "active": with no Warning it opens the
 * GO NOW start screen; during an official Tsunami Warning it starts directions at once.
 */
export function tabBarHtml(active: TabId | null, scenario: ScenarioId, practice: boolean, alert?: AlertState): string {
  const warning = alert?.kind === "warning";
  const tab = (id: TabId) => {
    const on = id === active;
    return `<a class="tab${on ? " active" : ""}" href="${esc(tabHref(id, scenario, practice))}" data-tab="${id}" aria-label="${esc(
      TAB_LABEL[id],
    )}"${on ? ' aria-current="page"' : ""}><span class="tab-pill">${TAB_ICON[id]}</span><span class="tab-label">${esc(
      TAB_LABEL[id],
    )}</span></a>`;
  };
  const goHref = warning ? `#/nav${scenarioQuery(scenario, practice, { start: "1" })}` : `#/start${scenarioQuery(scenario, practice)}`;
  const goNow = `<a class="tab tab-gonow" data-reset-dest href="${esc(goHref)}" data-tab="gonow" data-gonow-tab="${warning ? "warning" : "standby"}"${
    warning ? ' data-start-nav="1"' : ""
  } aria-label="${esc(warning ? tabsCopy.tabGoNowWarningAria : tabsCopy.tabGoNowAria)}"><span class="tab-gonow-ico">${UP_ARROW_TAB}</span><span class="tab-label tab-gonow-label"><span class="go-word">GO</span> <span class="now">NOW</span></span></a>`;
  return `<nav class="tab-bar" aria-label="Main" data-tab-count="5">${tab("home")}${tab("map")}${goNow}${tab("points")}${tab("more")}</nav>`;
}

// Right-pointing chevron used at the end of the GO NOW bar and the official alert banner.
const CHEVRON_RIGHT = `<svg viewBox="0 0 24 24" width="26" height="26" aria-hidden="true" focusable="false"><path d="M9 5l7 7-7 7" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

/**
 * Warning bar (Lawyer L2, spec v3 section 3). It exists only during an official Tsunami Warning;
 * with no Warning there is no GO NOW bar (the centre GO NOW tab replaces it). One tap starts directions.
 */
export function goNowBarHtml(alert: AlertState, scenario: ScenarioId, practice: boolean): string {
  if (alert.kind !== "warning") return "";
  const href = `#/nav${scenarioQuery(scenario, practice, { start: "1" })}`;
  return `<div class="gonow-bar-slot"><a class="gonow-bar" data-reset-dest data-gonow-bar="warning" data-start-nav="1" href="${esc(href)}" aria-label="${esc(
    tabsCopy.barWarningAria,
  )}"><span class="gonow-ico" aria-hidden="true">${icon(
    "up-arrow",
    30,
  )}</span><span class="gonow-txt"><span class="gonow-main"><span class="go-word">GO</span> <span class="now">NOW</span></span><span class="gonow-sub">${esc(
    tabsCopy.barWarningSub,
  )}</span></span><span class="gonow-chev" aria-hidden="true">${CHEVRON_RIGHT}</span></a></div>`;
}

/** Warning bar (Warning only) above the five-item tab bar. */
export function chromeBarsHtml(active: TabId | null, alert: AlertState, scenario: ScenarioId, practice: boolean): string {
  return goNowBarHtml(alert, scenario, practice) + tabBarHtml(active, scenario, practice, alert);
}

// The banner uses the shared text from ui/testBanner.ts; `visible` comes from the banner rules in testNotice.ts.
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

// This reads layout (scrollWidth vs clientWidth), so it has to run after the bar is in the page.
/**
 * Label fit (spec v3 section 2): if any tab label does not fit its cell, or the viewport is under
 * 340dp, inactive tabs show icon only (their aria-label stays) and GO NOW keeps its label.
 */
export function fitTabLabels(root: ParentNode, viewportWidth = typeof window !== "undefined" ? window.innerWidth : 390): void {
  const bar = root.querySelector<HTMLElement>(".tab-bar");
  if (!bar) return;
  bar.dataset.tabLabels = "all";
  const overflow = [...bar.querySelectorAll<HTMLElement>(".tab-label")].some((el) => el.scrollWidth > el.clientWidth + 1);
  bar.dataset.tabLabels = overflow || viewportWidth < 340 ? "active-only" : "all";
}
