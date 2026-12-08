import { esc } from "../ui/html";
import { icon } from "../ui/icons";
import { t } from "../i18n/en";
import type { RouteView, ScenarioId, WeatherView } from "../adapter/types";
import type { LayerVisibility } from "../map/layers";
import { navCopy } from "../nav/navCopy";
import { formatDistance } from "../nav/navProgress";
import { layersSectionHtml, weatherSectionHtml } from "../screens/nav";
import { phoneShell, type FrameOpts } from "../screens/shell";
import { unitsOptionsHtml } from "./moreTab";
import { scenarioQuery } from "./shellChrome";
import { tabsCopy } from "./tabsCopy";
import { isOfficialAlert, type AlertState } from "./alertState";

const METERS_PER_MILE = 1609.344;

// Inputs for the Details screen: the scenario and practice flag (kept in links), the layer
// and weather views, the alert state, and whether the Stop confirmation is open.
export interface DetailsOpts {
  scenario: ScenarioId;
  practice: boolean;
  layers?: LayerVisibility;
  weather?: WeatherView;
  alert: AlertState;
  confirmStop?: boolean;
  /** Change destination row (feature flag on). */
  canChange?: boolean;
  /** "My point · Not official" for user-added points. */
  destinationTag?: string;
  /** Hazard line for an inZone point; stays for the whole trip. */
  destinationHazardLine?: string;
}

// A distance given in miles, formatted by the user's units setting (feet or metres for short distances).
function milesLabel(miles: number): string {
  return formatDistance(miles * METERS_PER_MILE);
}

// Sections, top to bottom: destination (with walk time and distance), an optional "if you
// drive" block, the spoken-directions switch (hidden until a local voice is found), layers,
// distance units, weather, the directions disclaimer, and the Stop button. With
// `confirmStop` the Stop confirmation dialog is added after the screen.
/** Details (full screen, from nav). Back returns to Navigating. Stop directions is last. */
export function detailsScreen(r: RouteView, frame: FrameOpts, o: DetailsOpts): string {
  const dest = esc(r.destinationName);
  const trail = r.usesTrail ? t("usesTrail") : "";
  const walkLine =
    r.noRoute || r.walkMinutes <= 0
      ? ""
      : `${esc(t("walk"))} ${esc(String(r.walkMinutes))} min · ${esc(milesLabel(r.walkMiles))}${esc(trail)}`;
  const driveBlock =
    r.noRoute || r.driveMinutes <= 0
      ? ""
      : `<details class="more-disclosure" data-more-drive><summary class="row"><span>${esc(navCopy.ifYouDrive)}</span><span class="r">${icon(
          "chevron",
        )}</span></summary><p class="s">${esc(t("drivingIs"))} ${esc(String(r.driveMinutes))} min for ${esc(milesLabel(r.driveMiles))}.</p><p class="s">${esc(
          navCopy.drivingAddon,
        )}</p></details>`;
  const navHref = `#/nav${scenarioQuery(o.scenario, o.practice)}`;
  const changeBtn = o.canChange
    ? `<a class="details-change" data-dest-change href="#/choose${esc(
        scenarioQuery(o.scenario, o.practice, { from: "details" }),
      )}">${esc(tabsCopy.changeDestination)}</a>`
    : "";
  const body = `<div class="body details-body more-sheet-style"><div class="sec first"><div class="k">${esc(navCopy.destination)}</div><div class="v">${t(
    "toPrefix",
  )}${dest}</div>${walkLine ? `<div class="s">${walkLine}</div>` : ""}${
    o.destinationTag ? `<div class="s details-dest-tag" data-tag-custom>${esc(o.destinationTag)}</div>` : ""
  }${
    o.destinationHazardLine
      ? `<div class="s details-dest-hazard" data-dest-hazard>${icon("warning", 18)}<span>${esc(o.destinationHazardLine)}</span></div>`
      : ""
  }${changeBtn}</div>${driveBlock}<div class="row" data-voice-row hidden><span>${esc(
    navCopy.spokenDirections,
  )}</span><button type="button" class="toggle off" role="switch" aria-checked="false" aria-label="${esc(
    navCopy.spokenDirections,
  )}" data-voice-toggle></button></div><p class="fine" data-compass-prompt hidden>${esc(navCopy.compassPrompt)}</p>${layersSectionHtml(
    o.layers,
  )}<details class="more-disclosure" data-details-units><summary class="row"><span>Distance units</span><span class="r">${icon(
    "chevron",
  )}</span></summary><fieldset class="settings-units"><legend class="sr-only">Distance units</legend>${unitsOptionsHtml(
    "distance-units-details",
  )}</fieldset></details>${weatherSectionHtml(o.weather)}<p class="fine" data-nav-disclaimer>${esc(
    navCopy.directionsDisclaimer,
  )}</p><button type="button" class="stop-directions-btn" data-stop-open>${esc(tabsCopy.stopDirections)}</button><div class="spacer"></div></div>`;
  return (
    phoneShell({
      frame,
      top: `<header class="header details-header"><a class="back" href="${esc(navHref)}" aria-label="${esc(t("back"))}">${icon("back")} ${esc(
        t("back"),
      )}</a><h1 class="details-title">${esc(tabsCopy.details)}</h1></header>`,
      body,
    }).replace('class="phone "', 'class="phone details-screen"') + (o.confirmStop ? stopConfirmHtml(o.alert) : "")
  );
}

// The wording depends on whether an official alert is active. "Keep directions" is the
// default action; the dialog is `alertdialog` and modal for screen readers.
/** Stop directions confirm (Lawyer 2:17 b). Keep directions is primary, default and focused. */
export function stopConfirmHtml(alert: AlertState): string {
  const body = isOfficialAlert(alert.kind) ? tabsCopy.stopBodyAlert : tabsCopy.stopBody;
  return `<div class="stop-scrim" data-stop-scrim><div class="stop-dialog" role="alertdialog" aria-modal="true" aria-labelledby="stop-title" aria-describedby="stop-body"><h2 id="stop-title" class="stop-title">${esc(
    tabsCopy.stopTitle,
  )}</h2><p id="stop-body" class="stop-body">${esc(body)}</p><button type="button" class="stop-keep" data-stop-keep>${esc(
    tabsCopy.keepDirections,
  )}</button><button type="button" class="stop-stop" data-stop-confirm>${esc(tabsCopy.stop)}</button></div></div>`;
}
