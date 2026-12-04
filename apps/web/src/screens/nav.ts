import type { RouteView, WeatherView } from "../adapter/types";
import type { LayerVisibility } from "../map/layers";
import { layerToggleHtml, mapCreditHtml, weatherStripHtml } from "../ui/mapOverlays";
import { type CreditFlags } from "../router";
import type { ScenarioId } from "../adapter/types";
import { asset, esc } from "../ui/html";
import { t } from "../i18n/en";
import { icon } from "../ui/icons";
import { PRACTICE_BANNER } from "../ui/rows";
import { HOME_INDICATOR, STATUS_BAR } from "../ui/frame";
import type { FrameOpts } from "./shell";

const CHECK = (size: number) => icon("check", size);

function formatMilesLabel(n: number): string {
  return `${n} ${n === 1 ? t("mile") : t("miles")}`;
}

function detailsText(r: RouteView): { a: string; b: string } {
  const trail = r.usesTrail ? t("usesTrail") : "";
  return {
    a: `${formatMilesLabel(r.walkMiles)}${trail}. Driving is ${r.driveMinutes} min for ${formatMilesLabel(r.driveMiles)}.`,
    b: r.notes[1] ?? "",
  };
}

export interface NavScreenOpts {
  practice?: boolean;
  scenario?: ScenarioId;
  desktop?: boolean;
  /** Layer toggle state (browser-local). */
  layers?: LayerVisibility;
  /** NWS weather strip (STUB until T6). */
  weather?: WeatherView;
  /** Short on-map attribution from the loaded pack. */
  mapAttribution?: string;
}

const OLD_CREDIT =
  '<div class="map-credit">© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap contributors</a></div>';

/** Replace the M0 credit with the multi-source credit and add layer toggles + weather strip inside the map area. */
function withMapOverlays(html: string, opts: NavScreenOpts): string {
  const overlays =
    (opts.layers ? layerToggleHtml(opts.layers) : "") + (opts.weather ? weatherStripHtml(opts.weather) : "");
  const flags: CreditFlags = { practice: opts.practice, scenario: opts.scenario, desktop: opts.desktop };
  return html.replace(OLD_CREDIT, () => overlays + `<div class="map-legal">${mapCreditHtml("nav", flags, opts.mapAttribution)}</div>`);
}

/** Phone navigation: map first, next turn, 12 min walk control + I'm safe. */
export function navPhoneScreen(r: RouteView, frame: FrameOpts, opts: NavScreenOpts = {}): string {
  const d = detailsText(r);
  const pill = frame.mockPill ? `<span class="pill mock">${t("mockup")}</span>` : "";
  const status = frame.frame ? STATUS_BAR : "";
  const indicator = frame.frame ? HOME_INDICATOR : `<div class="safe-bottom" aria-hidden="true"></div>`;
  const practice = opts.practice ? PRACTICE_BANNER : "";
  const dest = esc(r.destinationName);
  return withMapOverlays(`<div class="phone nav" id="stage">${status}${practice}<header class="header header-nav"><img class="logo" src="${asset(
    "img/evac-icon-c.png",
  )}" alt="" width="36" height="36" /><div class="wordmark wordmark-nav">${t("toPrefix")}${dest}</div><button class="map-only-toggle" type="button" data-map-only aria-pressed="false">${t("mapOnly")}</button>${pill}</header><div class="body body-nav"><div class="nav-turn" data-nav-turn><div class="next-label">${t("next")}</div><div class="turn">${esc(
    r.nextStep.instruction,
  )}</div><button class="nav-collapse" type="button" data-collapse-turn aria-expanded="true" aria-label="${esc(t("collapseNextTurn"))}">▾</button></div><div class="map-wrap"><div class="next-turn-chip" data-next-turn-chip><span class="next-label">${t("next")}</span><span class="turn">${esc(r.nextStep.instruction)}</span></div><div class="evac-map" data-map role="region" aria-label="${t("mapAriaPrefix")}${dest}"></div><div class="map-credit">© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap contributors</a></div></div></div><div class="sheet-slim" id="nav-sheet"><button class="handle" type="button" data-collapse-sheet aria-expanded="true" aria-label="${esc(t("collapseSheet"))}"></button><div class="sheet-bar"><button class="sheet-tap acc-route" type="button" data-sheet-toggle aria-expanded="false"><div class="eta"><span>${t("walk")}</span>${esc(
    String(r.walkMinutes),
  )} min</div>${icon("chevron")}</button><a class="btn safe" href="#/home">${CHECK(20)} ${t("imSafe")}</a></div><div class="sheet-details"><p class="body-text sheet-lead">${esc(
    d.a,
  )}</p><p class="body-text sheet-rest">${esc(d.b)}</p></div></div>${indicator}</div>`, opts);
}

/** Desktop navigation (1280x800 mockup): next turn + 12 min in the top bar; Route details row on the map. */
export function navDesktopScreen(r: RouteView, frame: FrameOpts, opts: NavScreenOpts = {}): string {
  const d = detailsText(r);
  const pill = frame.mockPill ? `<span class="pill mock-light">${t("mockupExampleData")}</span>` : "";
  const practice = opts.practice ? PRACTICE_BANNER : "";
  const dest = esc(r.destinationName);
  const trail = r.usesTrail ? t("usesTrail") : "";
  return withMapOverlays(`<div class="desktop" id="stage">${practice}<header class="desk-header desk-header-bar"><img class="logo" src="${asset(
    "img/evac-icon-c.png",
  )}" alt="" width="36" height="36" /><div class="wordmark">${t("appName")}</div><div class="dest">${t("toPrefix")}${dest} · ${esc(
    r.placeName,
  )}</div>${pill}</header><div class="desk-top"><div class="turn-block"><div class="next-label">${t("next")}</div><div class="turn">${esc(
    r.nextStep.instruction,
  )}</div></div><div class="mins">${esc(String(r.walkMinutes))} min ${t("walk").toLowerCase()}</div><a class="btn safe" href="#/home">${CHECK(
    20,
  )} ${t("imSafe")}</a></div><div class="desk-map-full"><div class="evac-map" data-map role="region" aria-label="${t("mapAriaPrefix")}${dest}"></div><div class="map-credit">© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap contributors</a></div><div class="desk-details"><div class="acc acc-route"><button class="acc-row" type="button" aria-expanded="false"><div class="icon-bubble warn">${icon(
    "warning",
  )}</div><span class="label">${t("routeDetails")}</span>${icon(
    "chevron",
  )}</button><div class="acc-panel"><p>Walk ${esc(String(r.walkMinutes))} min · ${esc(formatMilesLabel(r.walkMiles))}${esc(
    trail,
  )}. Drive ${esc(String(r.driveMinutes))} min · ${esc(formatMilesLabel(r.driveMiles))}.</p><p>${esc(d.b)}</p></div></div></div></div></div>`, opts);
}
