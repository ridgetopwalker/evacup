import { esc } from "../ui/html";
import { t } from "../i18n/en";
import type { ScenarioId } from "../adapter/types";
import { dangerZoneLegendHtml, dangerZoneToggleInner } from "../ui/dangerZoneToggle";
import { phoneShell, type FrameOpts } from "../screens/shell";
import type { AlertState } from "./alertState";
import { goNowBarHtml, tabBarHtml } from "./shellChrome";
import { withTabChrome } from "./homeTabs";

const COMPASS_ICON = `<svg width="26" height="26" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2 L16 13 L12 11 L8 13 Z" fill="#c1121f"/><path d="M12 22 L8 11 L12 13 L16 11 Z" fill="#0b2c4b"/></svg>`;

/** Map tab: area map with the danger-zone eye toggle, legend, compass and the OSM credit. */
export function mapTabScreen(frame: FrameOpts, o: { scenario: ScenarioId; practice: boolean; alert: AlertState }): string {
  const html = phoneShell({
    frame,
    body: `<div class="map-wrap tab-map"><div class="evac-map" data-area-map role="region" aria-label="Map"></div><button type="button" class="danger-zone-toggle" data-danger-zone-toggle aria-pressed="false" aria-label="${esc(
      t("showDangerZone"),
    )}" title="${esc(t("showDangerZone"))}">${dangerZoneToggleInner(false)}</button>${dangerZoneLegendHtml()}<div class="route-map-buttons"><button type="button" class="mapbtn" data-map-compass aria-pressed="false" aria-label="Compass">${COMPASS_ICON}</button></div><div class="map-legal route-credit"><a class="map-osm-attr" data-map-credit href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">${esc(
      t("osmCredit"),
    )}</a></div></div>`,
  });
  return withTabChrome(html, goNowBarHtml(o.alert, o.scenario, o.practice) + tabBarHtml("map", o.scenario, o.practice));
}
