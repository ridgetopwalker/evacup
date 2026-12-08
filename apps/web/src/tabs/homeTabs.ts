import { esc } from "../ui/html";
import { icon } from "../ui/icons";
import { t } from "../i18n/en";
import type { DecisionRow, DecisionView, ScenarioId } from "../adapter/types";
import { PRACTICE_BANNER, rowsHtml } from "../ui/rows";
import { brandHeader, phoneShell, type FrameOpts } from "../screens/shell";
import { chromeBarsHtml, officialAlertBannerHtml, scenarioQuery, tabBarHtml } from "./shellChrome";
import { fillTemplate, tabsCopy } from "./tabsCopy";
import type { AlertState } from "./alertState";
import type { ArrivalState } from "./arrival";

const UP = (size: number) => icon("up-arrow", size);

export interface HomeTabsOpts {
  alert: AlertState;
  arrival: ArrivalState | null;
  scenario: ScenarioId;
  practice: boolean;
  /** Rows for the no-alert / stale Home (Seaside row, Download maps, points). */
  homeRows: DecisionRow[];
  /** GO NOW decision for the Warning takeover (rows, subline). */
  warningDecision?: DecisionView;
  areaHtml?: string;
  areaName?: string;
}

function practiceRow(scenario: ScenarioId): DecisionRow {
  return { tone: "source", icon: "waves", label: t("practice"), href: `#/practice${scenarioQuery(scenario, false)}` };
}

/** Append the GO NOW bar (optional) and the tab bar before the closing shell tag. */
export function withTabChrome(shellHtml: string, bars: string): string {
  const idx = shellHtml.lastIndexOf("</div>");
  return shellHtml.slice(0, idx) + bars + shellHtml.slice(idx);
}

function statusBlock(alert: AlertState): string {
  if (alert.kind === "none-stale") {
    return `<div class="status-line" data-home-status="stale"><div><h1 class="h-status h-status-nodata">${esc(
      tabsCopy.startKickerStale,
    )}</h1><p class="home-subline">${esc(tabsCopy.staleLine)}</p></div></div>`;
  }
  if (alert.kind === "advisory" || alert.kind === "other") {
    // Advisory/Watch: the official alert banner (issuer wording) carries the status.
    // Home never says "No active official alert" here. Headline COPY: Lawyer pending.
    return `<div class="status-line" data-home-status="advisory"><div><p class="home-subline" data-earthquake-warning>${esc(
      t("earthquakeWarningSubline"),
    )}</p></div></div>`;
  }
  return `<div class="status-line" data-home-status="fresh"><div class="mark-sm">${icon("check")}</div><div><h1 class="h-status">${esc(
    t("copyYouReSafeRightNow"),
  )}</h1><p class="home-subline" data-earthquake-warning>${esc(t("earthquakeWarningSubline"))}</p></div></div>`;
}

function arrivalBlock(arrival: ArrivalState, alert: AlertState): string {
  const name = arrival.pointName;
  const hazard = arrival.inHazardZone
    ? `<p class="arrival-hazard" data-arrival-hazard>${icon("warning", 22)}<span>${esc(tabsCopy.arrivedHazardLine)}</span></p>`
    : "";
  if (alert.kind === "none-fresh") {
    return `<section class="arrival-block" data-home-arrival="none"><h1 class="arrival-title">${esc(
      fillTemplate(tabsCopy.arrivedNoAlert, { "point name": name }),
    )}</h1>${hazard}</section>`;
  }
  if (alert.kind === "none-stale") {
    return `<section class="arrival-block" data-home-arrival="stale"><h1 class="arrival-title">${esc(
      fillTemplate(tabsCopy.arrivedTitle, { "point name": name }),
    )}</h1><p class="arrival-body">${esc(tabsCopy.arrivedBodyStale)}</p>${hazard}</section>`;
  }
  return `<section class="arrival-block" data-home-arrival="alert"><p class="kicker arrival-kicker">${esc(
    alert.kind === "warning" ? tabsCopy.officialTsunamiWarning : alert.eventName,
  )}</p><h1 class="arrival-title">${esc(fillTemplate(tabsCopy.arrivedTitle, { "point name": name }))}</h1><p class="arrival-body">${esc(
    tabsCopy.arrivedBodyAlert,
  )}</p>${hazard}</section>`;
}

/** Home tab: status, rows, Practice; Warning takeover; arrival state. */
export function homeTabScreen(frame: FrameOpts, o: HomeTabsOpts): string {
  const practice = o.practice ? PRACTICE_BANNER : "";
  const warning = o.alert.kind === "warning";
  const bars = () => chromeBarsHtml("home", o.alert, o.scenario, o.practice);

  if (o.arrival) {
    const rows: DecisionRow[] = [{ tone: "points", icon: "pin", label: t("pointsTitle"), href: tabPointsHref(o) }];
    if (!warning) rows.push(practiceRow(o.scenario));
    return withTabChrome(
      phoneShell({
        frame,
        top: brandHeader(frame),
        body: `<div class="body home-body home-rhythm">${practice}${
          o.alert.kind === "warning" ? officialAlertBannerHtml(o.alert, o.scenario, o.practice, { inline: true }) : ""
        }${arrivalBlock(o.arrival, o.alert)}${o.areaHtml === undefined ? "" : `<div data-home-area>${o.areaHtml}</div>`}${rowsHtml(rows)}<div class="spacer"></div></div>`,
      }),
      bars(),
    );
  }

  if (warning && o.warningDecision) {
    const d = o.warningDecision;
    const lede = d.placeName && d.subline?.endsWith(d.placeName) && o.areaName
      ? d.subline.slice(0, -d.placeName.length) + o.areaName : d.subline;
    const navHref = `#/nav${scenarioQuery(o.scenario, o.practice, { start: "1" })}`;
    return withTabChrome(
      phoneShell({
        frame,
        tone: "alert",
        lightChrome: true,
        top: brandHeader(frame, { light: true }),
        body: `<div class="body home-rhythm">${practice}<div class="home-status-group"><div class="kicker" data-warning-kicker>${esc(
          tabsCopy.officialTsunamiWarning,
        )}</div><h1 class="h-decision">${t("go")} <span class="now">${t("nowWord")}</span></h1><p class="lede go-now-lede">${esc(
          lede ?? "",
        )}</p></div>${o.areaHtml === undefined ? "" : `<div data-home-area>${o.areaHtml}</div>`}<div class="go-now-rows"><p class="guidance-label" data-guidance-label>${esc(t("evacupGuidance"))}</p>${rowsHtml(
          d.rows.filter((r) => r.tone !== "source"),
        )}</div><div class="spacer"></div></div>`,
        bottom: `<a class="btn go" data-reset-dest data-start-nav="1" href="${esc(navHref)}"><span class="go-main">${UP(
          32,
        )} ${t("go")} <span class="now-on-light">${t("nowWord")}</span></span><span class="sub">${esc(
          t("goNowToHighGround").trim(),
        )}</span></a>`,
      }),
      tabBarHtml("home", o.scenario, o.practice, o.alert),
    );
  }

  const rows = o.homeRows
    .filter((r) => r.tone !== "source" && !(r.href ?? "").startsWith("#/about")
      && !(o.areaHtml !== undefined && r.href?.startsWith("#/map?from=home")))
    .map((r) => withScenarioHref(r, o));
  rows.push(practiceRow(o.scenario));
  return withTabChrome(
    phoneShell({
      frame,
      top: brandHeader(frame),
      body: `<div class="body home-body home-rhythm">${practice}${statusBlock(o.alert)}${o.areaHtml === undefined ? "" : `<div data-home-area>${o.areaHtml}</div>`}${rowsHtml(rows)}<div class="spacer"></div></div>`,
    }),
    bars(),
  );
}

/** Map and Points link rows carry the scenario and practice flags; the area row also returns to Home. */
function withScenarioHref(r: DecisionRow, o: HomeTabsOpts): DecisionRow {
  const m = /^#\/(map|points)(?:\?(.*))?$/.exec(r.href ?? "");
  if (!m) return r;
  const from = new URLSearchParams(m[2] ?? "").get("from");
  return { ...r, href: `#/${m[1]}${scenarioQuery(o.scenario, o.practice, from ? { from } : {})}` };
}

function tabPointsHref(o: HomeTabsOpts): string {
  return `#/points${scenarioQuery(o.scenario, o.practice)}`;
}
