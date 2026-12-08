import { esc } from "../ui/html";
import { t } from "../i18n/en";
import type { ScenarioId } from "../adapter/types";
import type { AreaSemanticsPresentation } from "../area/areaRegistry";
import { aboutHref } from "../router";
import { dangerZoneLegendHtml, dangerZoneToggleInner } from "../ui/dangerZoneToggle";
import { phoneShell, type FrameOpts } from "../screens/shell";
import type { AlertState } from "./alertState";
import { chromeBarsHtml, scenarioQuery } from "./shellChrome";
import { withTabChrome } from "./homeTabs";
import { tabsCopy } from "./tabsCopy";

const COMPASS_ICON = `<svg width="26" height="26" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2 L16 13 L12 11 L8 13 Z" fill="#c1121f"/><path d="M12 22 L8 11 L12 13 L16 11 Z" fill="#0b2c4b"/></svg>`;
const BACK_ICON = `<svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M15 5l-7 7 7 7" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

export type MapReturnTo = "home" | "points";

export interface MapTabOpts {
  scenario: ScenarioId;
  practice: boolean;
  alert: AlertState;
  /** Where the Back chip returns. Absent on the Map tab: no Back chip. */
  returnTo?: MapReturnTo;
  /** Pre-rendered point card (when opened from a Points row). */
  cardHtml?: string;
  areaHtml?: string;
  locateHtml?: string;
  zoneSemantics?: AreaSemanticsPresentation;
}

/**
 * The one full-screen Map (spec v3 section 5). Chrome: banner, map, Warning bar (Warning only), tab bar.
 * Controls: Back chip top-left (only with returnTo), eye top-right, compass bottom-right (under the eye
 * while a card is open), credit bottom-left. No header, no sub-screen maps.
 */
export function mapTabScreen(frame: FrameOpts, o: MapTabOpts): string {
  const back = o.returnTo
    ? `<a class="map-back-chip" data-map-back="${o.returnTo}" href="#/${o.returnTo}${esc(scenarioQuery(o.scenario, o.practice))}" aria-label="${esc(
        o.returnTo === "points" ? tabsCopy.backToPoints : tabsCopy.backToHome,
      )}">${BACK_ICON}<span>${esc(tabsCopy.backChipLabel)}</span></a>`
    : "";
  const creditHref = aboutHref("map", { scenario: o.scenario, practice: o.practice });
  const creditAria = `${t("osmCredit")}. Open About for data licences and credits.`;
  const html = phoneShell({
    frame,
    body: `<div class="map-wrap tab-map" data-card-open="${o.cardHtml ? "1" : "0"}"><div class="evac-map" data-map-screen role="region" aria-label="${esc(
      tabsCopy.mapAria,
    )}"></div><div class="map-area-top">${back}<div data-map-area>${o.areaHtml ?? ""}</div></div><button type="button" class="danger-zone-toggle" data-danger-zone-toggle aria-pressed="false" aria-label="${esc(
      t("showDangerZone"),
    )}" title="${esc(t("showDangerZone"))}">${dangerZoneToggleInner(false)}</button>${dangerZoneLegendHtml(false, o.zoneSemantics)}<div class="route-map-buttons"><div data-map-locate>${o.locateHtml ?? ""}</div><button type="button" class="mapbtn" data-map-compass aria-pressed="false" aria-label="Compass">${COMPASS_ICON}</button></div><div class="map-legal route-credit"><a class="map-osm-attr" data-map-credit href="${esc(
      creditHref,
    )}" aria-label="${esc(creditAria)}"><span class="credit-text">${esc(t("osmCredit"))}</span></a></div>${o.cardHtml ?? ""}</div>`,
  });
  return withTabChrome(html, chromeBarsHtml("map", o.alert, o.scenario, o.practice));
}
