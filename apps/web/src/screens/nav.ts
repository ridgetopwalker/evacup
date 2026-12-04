import { dangerZoneLegendHtml, dangerZoneToggleInner } from "../ui/dangerZoneToggle";
import type { RouteView, WeatherView } from "../adapter/types";
import type { LayerVisibility } from "../map/layers";
import { layerToggleHtml, mapCreditHtml, weatherStripHtml } from "../ui/mapOverlays";
import { aboutHref } from "../router";
import { MAP_LAYERS } from "../map/layers";
import { navCopy, fillCopy, SHOW_DEFAULT_VIEW_GUIDE_LINE } from "../nav/navCopy";
import { formatDistance, maneuverBannerText, maneuverPhrase, navProgress, streetOf, type NavProgressProvider } from "../nav/navProgress";
import { readUnitsPreference, resolveUnits } from "../nav/units";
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
  return formatMilesLabelLocal(n);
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

type ManeuverKind = "turn-left" | "turn-right" | "u-turn" | "continue" | "arrive" | "detour" | "pin" | "start";

/** Maneuver arrows drawn from the Designer mocks (viewBox 72). */
function maneuverIcon(kind: ManeuverKind, color = "#ffffff"): string {
  const open = `<svg viewBox="0 0 72 72" aria-hidden="true" focusable="false">`;
  switch (kind) {
    case "turn-left":
      return `${open}<path d="M46 66 V34 C46 26 40 20 32 20 H22" fill="none" stroke="${color}" stroke-width="9" stroke-linecap="round" stroke-linejoin="round"/><path d="M30 6 L12 20 L30 34 Z" fill="${color}"/></svg>`;
    case "turn-right":
      return `${open}<path d="M26 66 V34 C26 26 32 20 40 20 H50" fill="none" stroke="${color}" stroke-width="9" stroke-linecap="round" stroke-linejoin="round"/><path d="M42 6 L60 20 L42 34 Z" fill="${color}"/></svg>`;
    case "u-turn":
      return `${open}<path d="M50 66 V30 C50 18 22 18 22 30 V40" fill="none" stroke="${color}" stroke-width="9" stroke-linecap="round" stroke-linejoin="round"/><path d="M10 36 L22 52 L34 36 Z" fill="${color}"/></svg>`;
    case "arrive":
      return `${open}<path d="M20 66 V8" stroke="${color}" stroke-width="7" stroke-linecap="round"/><path d="M24 10 H60 L52 24 L60 38 H24 Z" fill="${color}"/></svg>`;
    case "detour":
      return `${open}<path d="M20 66 V44 C20 34 30 34 36 34 C42 34 52 34 52 24 V20" fill="none" stroke="${color}" stroke-width="9" stroke-linecap="round"/><path d="M40 22 L52 6 L64 22 Z" fill="${color}"/></svg>`;
    case "pin":
      return `${open}<path d="M36 66s20-18 20-34a20 20 0 1 0-40 0c0 16 20 34 20 34Z" fill="${color}"/><circle cx="36" cy="31" r="7" fill="#0b2c4b"/></svg>`;
    default:
      return `${open}<path d="M36 66 V26" fill="none" stroke="${color}" stroke-width="9" stroke-linecap="round"/><path d="M36 4 L54 28 H18 Z" fill="${color}"/></svg>`;
  }
}

const COMPASS_ICON = `<svg width="26" height="26" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2 L16 13 L12 11 L8 13 Z" fill="#c1121f"/><path d="M12 22 L8 11 L12 13 L16 11 Z" fill="#0b2c4b"/></svg>`;
const MORE_CHEVRON = `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 15 L12 9 L18 15"/></svg>`;

const METERS_PER_MILE = 1609.344;

/** Route totals go through the one unit-aware formatter. */
function formatMilesLabelLocal(milesValue: number): string {
  return formatDistance(milesValue * METERS_PER_MILE) || (resolveUnits(readUnitsPreference()) === "metric" ? "0 m" : "0 ft");
}

export type RouteCardState = "navigating" | "off-route" | "arrived" | "no-route";

export interface InstructionCard {
  state: RouteCardState;
  icon: ManeuverKind;
  distance: string;
  text: string;
  /** Maneuver words before the street name, so only the street truncates at 200% font. */
  lead?: string;
  /** Street name (core name, else edgeName, else ref). */
  street?: string;
  /** Full Lawyer sentence for the polite live region. */
  spoken: string;
  hazardNote: string;
}

/** Instruction card content from the route and the nav-progress seam. */
export function instructionCardFor(r: RouteView, provider: NavProgressProvider = navProgress): InstructionCard {
  if (r.noRoute) {
    return { state: "no-route", icon: "pin", distance: "", text: navCopy.noRoute, spoken: navCopy.noRoute, hazardNote: "" };
  }
  const steps = r.steps?.length ? r.steps : [r.nextStep];
  const progress = provider.getProgress({ steps, routeGeometry: r.geometry });
  const step = steps[progress.currentStepIndex] ?? r.nextStep;
  if (progress.offRoute) {
    return { state: "off-route", icon: "detour", distance: "", text: navCopy.offRouteFinding, spoken: navCopy.offRouteFinding, hazardNote: "" };
  }
  if (progress.arrived || step.maneuver === "arrive") {
    const text = maneuverBannerText(step.maneuver === "arrive" ? step : { ...step, maneuver: "arrive" }, 0, {
      destinationName: r.destinationName,
      inHazardZone: r.destinationInHazardZone,
    });
    const hazard = r.destinationInHazardZone ? navCopy.arrivedInHazard : "";
    return { state: "arrived", icon: "arrive", distance: "", text: fillCopy(navCopy.arrived, { "point name": r.destinationName }), spoken: text, hazardNote: hazard };
  }
  let phrase = maneuverPhrase(step);
  if (!phrase) phrase = t("continueToHighGround").replace(/\.$/, "");
  const street = streetOf(step);
  const distance = formatDistance(progress.distanceToManeuverM);
  const icon: ManeuverKind =
    step.maneuver === "turn-left" || step.maneuver === "turn-right" || step.maneuver === "u-turn" ? step.maneuver : "continue";
  const spoken = maneuverBannerText(step, progress.distanceToManeuverM) || phrase;
  const streetAt = street && phrase.endsWith(street) ? phrase.length - street.length : -1;
  // Keep the connector ("onto" / "on") with the street so the first line is only the
  // maneuver. At 200% font that first line stays one line, and the second line is the
  // street, which can ellipsize.
  let lead = streetAt > 0 ? phrase.slice(0, streetAt) : phrase;
  let streetLine = streetAt > 0 ? street : "";
  const connector = lead.match(/\s(onto|on)\s$/i);
  if (connector && streetLine) {
    streetLine = `${connector[1]} ${streetLine}`;
    lead = lead.slice(0, connector.index).trimEnd();
  }
  return {
    state: "navigating",
    icon,
    distance,
    text: phrase,
    lead,
    street: streetLine,
    spoken,
    hazardNote: "",
  };
}

export function stepRowsHtml(r: RouteView): string {
  const steps = (r.steps ?? []).filter((s) => s.maneuver !== "start" || (r.steps ?? []).length === 1);
  if (!steps.length) return "";
  return steps
    .map((s) => {
      const kind: ManeuverKind =
        s.maneuver === "turn-left" || s.maneuver === "turn-right" || s.maneuver === "u-turn" || s.maneuver === "arrive"
          ? s.maneuver
          : "continue";
      const phrase =
        s.maneuver === "arrive"
          ? `Arrive at ${r.destinationName}`
          : maneuverPhrase(s) || s.instruction.replace(/\.$/, "");
      const dist = s.maneuver === "arrive" ? "" : formatDistance(s.distanceM ?? 0);
      return `<li>${maneuverIcon(kind, "#0b2c4b")}<span>${esc(phrase)}</span>${dist ? `<span class="d">${esc(dist)}</span>` : ""}</li>`;
    })
    .join("");
}

function layersSectionHtml(visibility?: LayerVisibility): string {
  const rows = MAP_LAYERS.map((layer) => {
    const on = layer.locked ? true : (visibility?.[layer.id] ?? true);
    if (layer.locked) {
      return `<li class="layer-row locked" data-layer="${layer.id}" data-locked="1"><span class="layer-name">${esc(layer.label)}</span><span class="layer-lock">${esc(t("layerLocked"))}</span></li>`;
    }
    return `<li class="layer-row" data-layer="${layer.id}"><span class="layer-name">${esc(layer.label)}</span><button class="toggle${on ? "" : " off"}" type="button" role="switch" aria-checked="${on}" aria-label="${esc(layer.label)}" data-layer-toggle="${layer.id}"></button></li>`;
  }).join("");
  return `<details class="more-disclosure" data-more-layers><summary class="row"><span>${esc(t("layers"))}</span><span class="r">${icon("chevron")}</span></summary><ul class="layer-list">${rows}</ul><p class="fine">${esc(t("layerSafetyNote"))}</p></details>`;
}

function weatherSectionHtml(w?: WeatherView): string {
  if (!w || w.stub) return "";
  return `<details class="more-disclosure" data-more-weather><summary class="row"><span>${esc(t("weatherTitle"))}</span><span class="r">${icon("chevron")}</span></summary>${weatherStripHtml(w)}</details>`;
}

/** Phone route view per Designer's route-view-ui-plan (2026-12-04). */
export function navPhoneScreen(r: RouteView, frame: FrameOpts, opts: NavScreenOpts = {}): string {
  const status = frame.frame ? STATUS_BAR : "";
  const indicator = frame.frame ? HOME_INDICATOR : "";
  const practice = opts.practice ? PRACTICE_BANNER : "";
  const dest = esc(r.destinationName);
  const card = instructionCardFor(r);
  const arrived = card.state === "arrived";
  const flags: CreditFlags = { practice: opts.practice, scenario: opts.scenario, desktop: opts.desktop };
  const trail = r.usesTrail ? t("usesTrail") : "";
  const walkLine =
    r.noRoute || r.walkMinutes <= 0
      ? ""
      : `${esc(t("walk"))} ${esc(String(r.walkMinutes))} min · ${esc(formatMilesLabelLocal(r.walkMiles))}${esc(trail)}`;
  const steps = r.steps ?? [];
  const stepCount = steps.filter((s) => s.maneuver !== "start").length;
  const stepsBlock = r.noRoute
    ? `<div class="row disabled" aria-disabled="true"><span>${esc(navCopy.allSteps)}</span><span class="r">No route found</span></div>`
    : stepCount
      ? `<details class="more-disclosure" data-step-list><summary class="row"><span>${esc(navCopy.allSteps)}</span><span class="r">${stepCount} step${stepCount === 1 ? "" : "s"}${icon("chevron")}</span></summary><ol class="steps">${stepRowsHtml(r)}</ol></details>`
      : "";
  const driveBlock =
    r.noRoute || r.driveMinutes <= 0
      ? ""
      : `<details class="more-disclosure" data-more-drive><summary class="row"><span>${esc(navCopy.ifYouDrive)}</span><span class="r">${icon("chevron")}</span></summary><p class="s">${esc(t("drivingIs"))} ${esc(String(r.driveMinutes))} min for ${esc(formatMilesLabelLocal(r.driveMiles))}.</p><p class="s">${esc(navCopy.drivingAddon)}</p></details>`;
  const guideLine =
    SHOW_DEFAULT_VIEW_GUIDE_LINE && !arrived
      ? `<p class="route-guide-line" data-default-guide-line>${esc(navCopy.defaultViewGuideLine)}</p>`
      : "";
  const safe = `<a class="btn safe route-safe-action" href="#/home">${CHECK(26)} ${t("imSafe")}</a>`;

  return `<div class="phone nav route-view" id="stage" data-route-state="${card.state}">${status}${practice}<section class="instr-card${card.state === "navigating" ? "" : " msg"}" data-instr-card><div class="instr-arrow" aria-hidden="true">${maneuverIcon(card.icon)}</div><div class="instr-txt">${
    card.distance ? `<div class="instr-dist" data-instr-distance>${esc(card.distance)}</div>` : ""
  }<div class="instr-main" data-instr-text>${
      card.street
        ? `<span class="instr-lead">${esc(card.lead ?? "")}</span><span class="instr-street" data-instr-street>${esc(card.street)}</span>`
        : esc(card.text)
    }</div>${
    card.hazardNote ? `<div class="instr-sub">${icon("warning", 18)}<span>${esc(card.hazardNote)}</span></div>` : ""
  }</div><div class="sr-only" aria-live="polite" data-nav-live>${esc(card.spoken)}</div></section><div class="map-wrap route-map"><div class="evac-map" data-map role="region" aria-label="${t("mapAriaPrefix")}${dest}"></div><button type="button" class="danger-zone-toggle" data-danger-zone-toggle aria-pressed="false" aria-label="${esc(t("showDangerZone"))}" title="${esc(t("showDangerZone"))}">${dangerZoneToggleInner(false)}</button>${dangerZoneLegendHtml()}<div class="route-map-buttons"><button type="button" class="mapbtn" data-recenter hidden aria-label="${esc(navCopy.recenter)}">${icon("pin")}</button><button type="button" class="mapbtn" data-compass-toggle aria-pressed="false" aria-label="${esc(navCopy.compass)}">${COMPASS_ICON}</button></div><div class="map-legal route-credit">${mapCreditHtml("nav", flags, t("osmCredit"))}</div></div>${guideLine}<div class="route-bar" id="nav-bar"><div class="handle" aria-hidden="true"></div><div class="bar-row">${
    arrived ? "" : `<button type="button" class="more-btn" data-more-open aria-expanded="false" aria-controls="nav-sheet">${MORE_CHEVRON} ${esc(navCopy.more)}</button>`
  }${safe}</div></div><section class="more-sheet" id="nav-sheet" hidden aria-label="${esc(navCopy.more)}"><div class="sheet-head"><span class="sheet-grab" data-more-grab aria-hidden="true"></span><button type="button" class="close" data-more-close>${esc(navCopy.close)}</button></div><div class="sheet-body"><div class="sec first"><div class="k">${esc(navCopy.destination)}</div><div class="v">${t("toPrefix")}${dest}</div>${
    walkLine ? `<div class="s">${walkLine}</div>` : ""
  }</div>${stepsBlock}${driveBlock}<div class="row" data-voice-row hidden><span>${esc(navCopy.spokenDirections)}</span><button type="button" class="toggle off" role="switch" aria-checked="false" aria-label="${esc(navCopy.spokenDirections)}" data-voice-toggle></button></div><p class="fine" data-compass-prompt hidden>${esc(navCopy.compassPrompt)}</p>${layersSectionHtml(opts.layers)}${weatherSectionHtml(opts.weather)}<p class="fine" data-nav-disclaimer>${esc(navCopy.directionsDisclaimer)}</p><a class="link about-link" href="${esc(aboutHref("nav", flags))}">${esc(t("creditsLink"))}</a><a class="link settings-link" href="#/settings?from=nav" data-settings-link>Settings</a><div class="fade" aria-hidden="true"></div></div><div class="route-bar sheet-bar-pin"><div class="bar-row">${safe}</div></div></section>${indicator}</div>`;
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
  )} ${t("imSafe")}</a></div><div class="desk-map-full"><div class="evac-map" data-map role="region" aria-label="${t("mapAriaPrefix")}${dest}"></div><button type="button" class="danger-zone-toggle" data-danger-zone-toggle aria-pressed="false" aria-label="${esc(t("showDangerZone"))}" title="${esc(t("showDangerZone"))}">${dangerZoneToggleInner(false)}</button>${dangerZoneLegendHtml()}<div class="map-credit">© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap contributors</a></div><div class="desk-details"><div class="acc acc-route"><button class="acc-row" type="button" aria-expanded="false"><div class="icon-bubble warn">${icon(
    "warning",
  )}</div><span class="label">${t("routeDetails")}</span>${icon(
    "chevron",
  )}</button><div class="acc-panel"><p>Walk ${esc(String(r.walkMinutes))} min · ${esc(formatMilesLabel(r.walkMiles))}${esc(
    trail,
  )}. Drive ${esc(String(r.driveMinutes))} min · ${esc(formatMilesLabel(r.driveMiles))}.</p>${d.b ? `<p>${esc(d.b)}</p>` : ""}</div></div></div></div></div>`, opts);
}
