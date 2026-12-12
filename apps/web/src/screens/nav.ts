import { dangerZoneLegendHtml, dangerZoneToggleInner } from "../ui/dangerZoneToggle";
import type { AreaSemanticsPresentation } from "../area/areaRegistry";
import type { RouteStep, RouteView, WeatherView } from "../adapter/types";
import type { LayerVisibility } from "../map/layers";
import { testToolsEnabled } from "../testing/testBuild";
import { layerToggleHtml, mapCreditHtml, weatherStripHtml } from "../ui/mapOverlays";
import { MAP_LAYERS } from "../map/layers";
import { navCopy, fillCopy, SHOW_DEFAULT_VIEW_GUIDE_LINE } from "../nav/navCopy";
import { formatDistance, maneuverBannerText, maneuverPhrase, navProgress, streetOf, type NavProgressProvider } from "../nav/navProgress";
import { readUnitsPreference, resolveUnits } from "../nav/units";
import { type CreditFlags } from "../router";
import { scenarioQuery as scenarioQueryLocal } from "../tabs/shellChrome";
import type { ScenarioId } from "../adapter/types";
import { asset, esc } from "../ui/html";
import { t } from "../i18n/en";
import { icon } from "../ui/icons";
import { PRACTICE_BANNER } from "../ui/rows";
import { tabsCopy } from "../tabs/tabsCopy";
import { demoLineHtml, isDemoLocation, isNoRouteCollapsed, noRouteChipHtml, noRouteDismissHtml, outsideAreaNoticeHtml } from "../nav/navNotices";
import { HOME_INDICATOR, STATUS_BAR } from "../ui/frame";
import type { FrameOpts } from "./shell";

// The check-mark icon used on the "I've arrived" button.
const CHECK = (size: number) => icon("check", size);

// Format a distance given in miles with the user's units setting (see formatMilesLabelLocal).
function formatMilesLabel(n: number): string {
  return formatMilesLabelLocal(n);
}

// Text for the desktop route-details panel: `a` is walk distance plus drive time and distance, `b` is the route's second note.
function detailsText(r: RouteView): { a: string; b: string } {
  const trail = r.usesTrail ? t("usesTrail") : "";
  return {
    a: `${formatMilesLabel(r.walkMiles)}${trail}. Driving is ${r.driveMinutes} min for ${formatMilesLabel(r.driveMiles)}.`,
    b: r.notes[1] ?? "",
  };
}

export type NavViewMode = "map" | "directions";

// A short message shown over the map during a trip, such as after a mid-trip destination change.
export interface NavToast {
  kind: "changed" | "failed" | "finding";
  text: string;
  /** Hazard line added to the "changed" toast for a hazard-zone point. */
  hazard?: string;
}

// Options for the navigation screens. Most of them are display flags that the app derives from
// state it keeps on the device (alert state, session flags, saved preferences).
export interface NavScreenOpts {
  /** Map | Directions view (this trip). Directions needs steps. */
  view?: NavViewMode;
  /** Mid-trip change toast. */
  toast?: NavToast;
  /** Change destination (feature flag on): Change button in the Directions view. */
  canChange?: boolean;
  /** Hazard line for the destination row (inZone true points only), kept for the whole trip. */
  destinationHazardLine?: string;
  /** Tag text under the destination name for user-added points. */
  destinationTag?: string;
  /** Start card visible (every navigation start, until Got it or 50 m along the route). */
  startCard?: boolean;
  /** Href of the Details screen. */
  detailsHref?: string;
  /** Force the collapsed no-route chip (tests / screenshots). */
  noRouteCollapsed?: boolean;
  /** An official alert is active (chip wording; demo location is not offered). */
  alertActive?: boolean;
  /** Demo location is on (tests / screenshots; defaults to the stored flag). */
  demoLocation?: boolean;
  testTools?: boolean;
  /** Href for "I've arrived" (ends navigation, lands on Home). */
  arrivedHref?: string;
  practice?: boolean;
  scenario?: ScenarioId;
  desktop?: boolean;
  /** Layer toggle state (browser-local). */
  layers?: LayerVisibility;
  /** NWS weather strip (STUB until T6). */
  weather?: WeatherView;
  /** Short on-map attribution from the loaded pack. */
  mapAttribution?: string;
  zoneSemantics?: AreaSemanticsPresentation;
}

// The old-style credit markup that the desktop template below still contains. withMapOverlays
// finds it by exact text and swaps it for the layer toggles, weather strip and credit link.
// If either copy of the text changes, the swap silently does nothing.
const OLD_CREDIT =
  '<div class="map-credit">© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap contributors</a></div>';

/** Replace the M0 credit with the multi-source credit and add layer toggles + weather strip inside the map area. */
function withMapOverlays(html: string, opts: NavScreenOpts): string {
  const overlays =
    (opts.layers ? layerToggleHtml(opts.layers) : "") + (opts.weather ? weatherStripHtml(opts.weather) : "");
  const flags: CreditFlags = { practice: opts.practice, scenario: opts.scenario, desktop: opts.desktop };
  return html.replace(OLD_CREDIT, () => overlays + `<div class="map-legal">${mapCreditHtml("nav", flags, opts.mapAttribution)}</div>`);
}

// The arrow shapes the route UI can draw.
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

// Compass icon for the heading-up button.
const COMPASS_ICON = `<svg width="26" height="26" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2 L16 13 L12 11 L8 13 Z" fill="#c1121f"/><path d="M12 22 L8 11 L12 13 L16 11 Z" fill="#0b2c4b"/></svg>`;

const METERS_PER_MILE = 1609.344;

/** Route totals go through the one unit-aware formatter. */
function formatMilesLabelLocal(milesValue: number): string {
  return formatDistance(milesValue * METERS_PER_MILE) || (resolveUnits(readUnitsPreference()) === "metric" ? "0 m" : "0 ft");
}

// Where the turn card stands: following the route, off route (finding a new way), arrived, or no route found.
export type RouteCardState = "navigating" | "off-route" | "arrived" | "no-route";

// Everything the pinned turn card shows. `lead` and `street` split the sentence so only the
// street name is shortened when the text is very large.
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

// How the card is chosen: no route gives the "no route" message. Otherwise progress comes
// from the live fix when given (a live fix has already been matched to the route by core), else
// from the progress provider. Order of checks: off route, then arrived, then the
// next maneuver. Without a live fix, a route whose next step is already "arrive" is shown as arrived.
// When the upcoming step is the arrival, the card shows "continue" toward the destination on the previous street.
/** Instruction card content from the route and the nav-progress seam. */
export function instructionCardFor(
  r: RouteView,
  provider: NavProgressProvider = navProgress,
  live?: import("../nav/navProgress").NavProgress,
): InstructionCard {
  if (r.noRoute) {
    return { state: "no-route", icon: "pin", distance: "", text: navCopy.noRoute, spoken: navCopy.noRoute, hazardNote: "" };
  }
  const steps = r.steps?.length ? r.steps : [r.nextStep];
  const progress = live ?? provider.getProgress({ steps, routeGeometry: r.geometry });
  const upcoming = steps[progress.currentStepIndex] ?? r.nextStep;
  if (progress.offRoute) {
    return { state: "off-route", icon: "detour", distance: "", text: navCopy.offRouteFinding, spoken: navCopy.offRouteFinding, hazardNote: "" };
  }
  if (progress.arrived || (!live && upcoming.maneuver === "arrive")) {
    const text = maneuverBannerText({ ...upcoming, maneuver: "arrive" }, 0, {
      destinationName: r.destinationName,
      inHazardZone: r.destinationInHazardZone,
    });
    const hazard = r.destinationInHazardZone ? navCopy.arrivedInHazard : "";
    return { state: "arrived", icon: "arrive", distance: "", text: fillCopy(navCopy.arrived, { "point name": r.destinationName }), spoken: text, hazardNote: hazard };
  }
  const step: RouteStep = upcoming.maneuver === "arrive"
    ? { ...upcoming, maneuver: "continue", name: streetOf(steps[progress.currentStepIndex - 1]),
      instruction: t("toPrefix") + r.destinationName }
    : upcoming;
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

/** Accessible name of the turn card: the spoken sentence followed by the word for Details. */
export function instructionCardLabel(card: InstructionCard): string {
  return `${card.spoken || card.text}. ${tabsCopy.details}`;
}

/** The inside of the turn card: arrow, distance, and the maneuver text (with the street on its own line when known). */
export function instructionCardContentHtml(card: InstructionCard): string {
  return `<div class="instr-arrow" aria-hidden="true">${maneuverIcon(card.icon)}</div><div class="instr-txt">${
    card.distance ? `<div class="instr-dist" data-instr-distance>${esc(card.distance)}</div>` : ""
  }<div class="instr-main" data-instr-text>${
    card.street
      ? `<span class="instr-lead">${esc(card.lead ?? "")}</span><span class="instr-street" data-instr-street>${esc(card.street)}</span>`
      : esc(card.text)
  }</div>${card.hazardNote ? `<div class="instr-sub">${icon("warning", 18)}<span>${esc(card.hazardNote)}</span></div>` : ""}</div>`;
}

/** Every step as a list item, hiding the "start" step unless it is the only one. */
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

/** Directions view rows: the steps after the current one (finished steps leave the list). */
export function directionRowsHtml(r: RouteView, currentIndex = -1): string {
  const all = r.steps ?? [];
  const idx = currentIndex >= 0 ? currentIndex : Math.max(0, all.findIndex((s) => s.maneuver && s.maneuver !== "start"));
  const rest = all.slice(idx + 1).filter((s) => s.maneuver !== "start");
  return rest
    .map((s) => {
      const kind: ManeuverKind =
        s.maneuver === "turn-left" || s.maneuver === "turn-right" || s.maneuver === "u-turn" || s.maneuver === "arrive"
          ? s.maneuver
          : "continue";
      const phrase = s.maneuver === "arrive" ? `Arrive at ${r.destinationName}` : maneuverPhrase(s) || s.instruction.replace(/\.$/, "");
      const dist = s.maneuver === "arrive" ? "" : formatDistance(s.distanceM ?? 0);
      return `<li class="dir-step${kind === "arrive" ? " is-arrive" : ""}"><span class="dir-ico">${maneuverIcon(kind, kind === "arrive" ? "#ffffff" : "#0b2c4b")}</span><span class="dir-text">${esc(
        phrase,
      )}</span>${dist ? `<span class="dir-dist">${esc(dist)}</span>` : ""}</li>`;
    })
    .join("");
}

/** True when the route has steps to list (the Map | Directions control is hidden otherwise). */
export function routeHasSteps(r: RouteView): boolean {
  return !r.noRoute && (r.steps ?? []).some((s) => s.maneuver && s.maneuver !== "start");
}

// The Directions view: destination block (with walk time, tags and the Change link), then the
// remaining steps. `detailsHref` is accepted but not used.
function directionsViewHtml(r: RouteView, opts: NavScreenOpts, detailsHref: string): string {
  const walk = r.walkMinutes > 0 ? `${esc(t("walk"))} ${esc(String(r.walkMinutes))} min · ${esc(formatMilesLabelLocal(r.walkMiles))}` : "";
  const change = opts.canChange
    ? `<a class="dir-change" data-dest-change href="#/choose${esc(
        scenarioQueryLocal(opts.scenario ?? "safe", Boolean(opts.practice), { from: "nav" }),
      )}" aria-label="${esc(`${tabsCopy.change}. ${tabsCopy.changeDestination}`)}">${esc(tabsCopy.change)}</a>`
    : "";
  void detailsHref;
  return `<section class="dir-view" data-dir-view aria-label="${esc(tabsCopy.viewDirections)}"><div class="dir-dest" data-dir-dest><span class="dir-dest-ico" aria-hidden="true">${icon(
    "pin",
    26,
  )}</span><div class="dir-dest-text"><div class="dir-dest-name" data-dir-dest-name>${t("toPrefix")}${esc(r.destinationName)}</div>${
    walk ? `<div class="dir-dest-sub">${walk}</div>` : ""
  }${opts.destinationTag ? `<div class="dir-dest-tag" data-tag-custom>${esc(opts.destinationTag)}</div>` : ""}${
    opts.destinationHazardLine
      ? `<div class="dir-dest-hazard" data-dest-hazard>${icon("warning", 18)}<span>${esc(opts.destinationHazardLine)}</span></div>`
      : ""
  }</div>${change}</div><h2 class="dir-next">${esc(tabsCopy.nextSteps)}</h2><ol class="dir-steps" data-dir-steps>${directionRowsHtml(r)}</ol></section>`;
}

// The Map | Directions tab control, plus a hidden live region that announces the change.
function viewSwitchHtml(view: NavViewMode): string {
  const map = `<svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M3 6l6-2 6 2 6-2v14l-6 2-6-2-6 2zM9 4v14M15 6v14" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>`;
  const list = `<svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M8 6h13M8 12h13M8 18h13M3.5 6h.01M3.5 12h.01M3.5 18h.01" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg>`;
  const seg = (id: NavViewMode, label: string, ico: string) =>
    `<button type="button" role="tab" class="view-seg${view === id ? " selected" : ""}" data-nav-view-tab="${id}" aria-selected="${view === id}">${ico}<span>${esc(label)}</span></button>`;
  return `<div class="view-switch" role="tablist" aria-label="${esc(tabsCopy.viewAria)}" data-view-switch>${seg("map", tabsCopy.viewMap, map)}${seg(
    "directions",
    tabsCopy.viewDirections,
    list,
  )}</div><div class="sr-only" role="status" aria-live="polite" data-view-live></div>`;
}

/** The toast markup. A "finding" toast has no close button and stays until it is replaced. */
export function toastHtml(toast: NavToast | undefined): string {
  if (!toast) return "";
  return `<div class="nav-toast" data-nav-toast data-toast-kind="${toast.kind}" role="status" aria-live="polite"><div class="nav-toast-text"><span data-toast-main>${esc(
    toast.text,
  )}</span>${toast.hazard ? ` <span data-toast-hazard>${esc(toast.hazard)}</span>` : ""}</div>${
    toast.kind === "finding"
      ? ""
      : `<button type="button" class="nav-toast-x" data-toast-dismiss aria-label="${esc("Dismiss")}"><svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"/></svg></button>`
  }</div>`;
}

/** Layer switch rows (no preview map). Used by the Layers page and by Details. */
export function layerRowsHtml(visibility?: LayerVisibility): string {
  return MAP_LAYERS.map((layer) => {
    const on = layer.locked ? true : (visibility?.[layer.id] ?? true);
    if (layer.locked) {
      return `<li class="layer-row locked" data-layer="${layer.id}" data-locked="1"><span class="layer-name">${esc(layer.label)}</span><span class="layer-lock">${esc(t("layerLocked"))}</span></li>`;
    }
    return `<li class="layer-row" data-layer="${layer.id}"><span class="layer-name">${esc(layer.label)}</span><button class="toggle${on ? "" : " off"}" type="button" role="switch" aria-checked="${on}" aria-label="${esc(layer.label)}" data-layer-toggle="${layer.id}"></button></li>`;
  }).join("");
}

/** The Layers disclosure for Details. */
export function layersSectionHtml(visibility?: LayerVisibility): string {
  const rows = layerRowsHtml(visibility);
  return `<details class="more-disclosure" data-more-layers><summary class="row"><span>${esc(t("layers"))}</span><span class="r">${icon("chevron")}</span></summary><ul class="layer-list">${rows}</ul><p class="fine">${esc(t("layerSafetyNote"))}</p></details>`;
}

/** The Weather disclosure for Details. Hidden when there is no weather or it is only sample (stub) data. */
export function weatherSectionHtml(w?: WeatherView): string {
  if (!w || w.stub) return "";
  return `<details class="more-disclosure" data-more-weather><summary class="row"><span>${esc(t("weatherTitle"))}</span><span class="r">${icon("chevron")}</span></summary>${weatherStripHtml(w)}</details>`;
}

function routeMapControlsHtml(): string {
  return `<div class="route-map-buttons"><p class="route-compass-prompt" data-compass-prompt hidden>${esc(navCopy.compassPrompt)}</p><button type="button" class="mapbtn" data-recenter hidden aria-label="${esc(navCopy.recenter)}">${icon("pin")}</button><button type="button" class="mapbtn" data-compass-toggle hidden aria-pressed="false" aria-label="${esc(navCopy.compass)}">${COMPASS_ICON}</button></div>`;
}

// Layout, top to bottom: practice bar, optional demo-location line (test builds only), the
// turn card, then the map area with the Map | Directions switch, no-route chip and
// outside-area notice, and a bottom slot. The bottom slot is the start card (disclaimer and
// "Got it") while it is open and the route is not arrived, otherwise the "I've arrived"
// button, with the Details link before it unless the route is arrived.
// The demo-location controls need a test build or test mode, practice mode, and no active alert.
/** Phone route view per Designer's route-view-ui-plan (2026-12-04). */
export function navPhoneScreen(r: RouteView, frame: FrameOpts, opts: NavScreenOpts = {}): string {
  const status = frame.frame ? STATUS_BAR : "";
  const indicator = frame.frame ? HOME_INDICATOR : "";
  const practice = opts.practice ? PRACTICE_BANNER : "";
  const dest = esc(r.destinationName);
  const card = instructionCardFor(r);
  const arrived = card.state === "arrived";
  const flags: CreditFlags = { practice: opts.practice, scenario: opts.scenario, desktop: opts.desktop };
  const guideLine =
    SHOW_DEFAULT_VIEW_GUIDE_LINE && !arrived
      ? `<p class="route-guide-line" data-default-guide-line>${esc(navCopy.defaultViewGuideLine)}</p>`
      : "";
  const detailsHref = opts.detailsHref ?? "#/details";
  const safe = `<button type="button" class="btn safe route-safe-action" data-arrived>${CHECK(26)} ${t("imSafe")}</button>`;
  const startCard = Boolean(opts.startCard) && !arrived;
  const hasSteps = routeHasSteps(r);
  const view: NavViewMode = hasSteps && opts.view === "directions" ? "directions" : "map";
  const noRoute = card.state === "no-route";
  const collapsed = opts.noRouteCollapsed ?? isNoRouteCollapsed();
  const alertActive = Boolean(opts.alertActive);
  const demoAllowed = testToolsEnabled()
    && (opts.testTools ?? true) && Boolean(opts.practice) && !alertActive;
  const demoOn = demoAllowed && (opts.demoLocation ?? isDemoLocation());
  const bottomSlot = startCard
    ? `<section class="nav-start-card" data-start-card aria-label="${esc(t("gotIt"))}"><p class="nsc-text" data-nav-disclaimer>${esc(
        navCopy.directionsDisclaimer,
      )}</p><p class="nsc-text nsc-drive">${esc(navCopy.drivingAddon)}</p><button type="button" class="nsc-gotit" data-start-card-gotit>${esc(
        t("gotIt"),
      )}</button></section>`
    : `<div class="route-bar" id="nav-bar"><div class="bar-row">${
        arrived
          ? ""
          : `<a class="more-btn details-btn" data-details-link href="${esc(detailsHref)}">${esc(tabsCopy.details)}</a>`
      }${safe}</div></div>`;

  return `<div class="phone nav route-view" id="stage" data-route-state="${card.state}" data-nav-view="${view}" data-start-card-open="${startCard ? "1" : "0"}" data-no-route-collapsed="${
    noRoute && collapsed ? "1" : "0"
  }" data-outside-area="0">${status}${practice}${demoAllowed && opts.testTools === undefined ? demoLineHtml(demoOn) : ""}<div class="instr-slot" data-instr-slot><a class="instr-card${card.state === "navigating" ? "" : " msg"}" data-instr-card data-details-link href="${esc(detailsHref)}" aria-label="${esc(instructionCardLabel(card))}">${instructionCardContentHtml(card)}</a><div class="sr-only" aria-live="polite" data-nav-live>${esc(card.spoken)}</div>${
    noRoute ? noRouteDismissHtml() : ""
  }</div><div class="map-wrap route-map">${hasSteps ? viewSwitchHtml(view) : ""}${noRoute ? noRouteChipHtml(collapsed, alertActive) : ""}${outsideAreaNoticeHtml(r.placeName, demoAllowed)}<div class="evac-map" data-map role="region" aria-label="${t("mapAriaPrefix")}${dest}"></div><button type="button" class="danger-zone-toggle" data-danger-zone-toggle aria-pressed="false" aria-label="${esc(t("showDangerZone"))}" title="${esc(t("showDangerZone"))}">${dangerZoneToggleInner(false)}</button>${dangerZoneLegendHtml(false, opts.zoneSemantics)}${routeMapControlsHtml()}<div class="map-legal route-credit">${mapCreditHtml("nav", flags, t("osmCredit"))}</div>${hasSteps ? directionsViewHtml(r, opts, detailsHref) : ""}${toastHtml(opts.toast)}</div>${guideLine}${bottomSlot}${indicator}</div>`;
}

// Desktop layout is the same data in a wide frame: next turn, walk minutes, "I've arrived",
// the map, and a route details panel with walk and drive totals.
/** Desktop navigation (1280x800 mockup): next turn + 12 min in the top bar; Route details row on the map. */
export function navDesktopScreen(r: RouteView, frame: FrameOpts, opts: NavScreenOpts = {}): string {
  const d = detailsText(r);
  const pill = frame.mockPill ? `<span class="pill mock-light">${t("mockupExampleData")}</span>` : "";
  const practice = opts.practice ? PRACTICE_BANNER : "";
  const dest = esc(r.destinationName);
  const trail = r.usesTrail ? t("usesTrail") : "";
  return withMapOverlays(`<div class="desktop" id="stage" data-nav-route>${practice}<header class="desk-header desk-header-bar"><img class="logo" src="${asset(
    "img/evac-icon-c.png",
  )}" alt="" width="36" height="36" /><div class="wordmark">${t("appName")}</div><div class="dest">${t("toPrefix")}${dest} · ${esc(
    r.placeName,
  )}</div>${pill}</header><div class="desk-top"><div class="turn-block"><div class="next-label">${t("next")}</div><div class="turn" data-desktop-turn aria-live="polite">${esc(
    r.nextStep.instruction,
  )}</div></div><div class="mins">${esc(String(r.walkMinutes))} min ${t("walk").toLowerCase()}</div><button type="button" class="btn safe" data-arrived>${CHECK(
    20,
  )} ${t("imSafe")}</button></div><div class="desk-map-full">${outsideAreaNoticeHtml(r.placeName, false)}<div class="evac-map" data-map role="region" aria-label="${t("mapAriaPrefix")}${dest}"></div><button type="button" class="danger-zone-toggle" data-danger-zone-toggle aria-pressed="false" aria-label="${esc(t("showDangerZone"))}" title="${esc(t("showDangerZone"))}">${dangerZoneToggleInner(false)}</button>${dangerZoneLegendHtml(false, opts.zoneSemantics)}${routeMapControlsHtml()}<div class="map-credit">© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap contributors</a></div><div class="desk-details"><div class="acc acc-route"><button class="acc-row" type="button" aria-expanded="false"><div class="icon-bubble warn">${icon(
    "warning",
  )}</div><span class="label">${t("routeDetails")}</span>${icon(
    "chevron",
  )}</button><div class="acc-panel"><p>Walk ${esc(String(r.walkMinutes))} min · ${esc(formatMilesLabel(r.walkMiles))}${esc(
    trail,
  )}. Drive ${esc(String(r.driveMinutes))} min · ${esc(formatMilesLabel(r.driveMiles))}.</p>${d.b ? `<p>${esc(d.b)}</p>` : ""}</div></div></div></div></div>`, opts);
}
