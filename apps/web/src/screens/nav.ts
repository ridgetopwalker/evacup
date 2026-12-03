import type { RouteView } from "../adapter/types";
import { asset, esc } from "../ui/html";
import { icon } from "../ui/icons";
import { PRACTICE_BANNER } from "../ui/rows";
import { HOME_INDICATOR, STATUS_BAR } from "../ui/frame";
import type { FrameOpts } from "./shell";

const CHECK = (size: number) => icon("check", size);

function detailsText(r: RouteView): { a: string; b: string } {
  const trail = r.usesTrail ? " · uses a trail" : "";
  return {
    a: `${r.walkMiles} mile${trail}. Driving is ${r.driveMinutes} min for ${r.driveMiles} miles.`,
    b: r.notes[1] ?? "",
  };
}

export interface NavScreenOpts {
  practice?: boolean;
}

/** Phone navigation: map first, next turn, 12 min walk control + I'm safe. */
export function navPhoneScreen(r: RouteView, frame: FrameOpts, opts: NavScreenOpts = {}): string {
  const d = detailsText(r);
  const pill = frame.mockPill ? `<span class="pill mock">Mockup</span>` : "";
  const status = frame.frame ? STATUS_BAR : "";
  const indicator = frame.frame ? HOME_INDICATOR : `<div class="safe-bottom" aria-hidden="true"></div>`;
  const practice = opts.practice ? PRACTICE_BANNER : "";
  const dest = esc(r.destinationName);
  return `<div class="phone nav" id="stage">${status}${practice}<header class="header header-nav"><img class="logo" src="${asset(
    "img/evac-icon-c.png",
  )}" alt="" width="36" height="36" /><div class="wordmark wordmark-nav">To ${dest}</div>${pill}</header><div class="body body-nav"><div class="nav-turn"><div class="next-label">Next</div><div class="turn">${esc(
    r.nextStep.instruction,
  )}</div></div><div class="map-wrap"><div class="evac-map" data-map role="region" aria-label="Map showing the walking route to ${dest}"></div><div class="map-credit">© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap contributors</a></div></div></div><div class="sheet-slim" id="nav-sheet"><i class="handle"></i><div class="sheet-bar"><button class="sheet-tap acc-route" type="button" data-sheet-toggle aria-expanded="false"><div class="eta"><span>Walk</span>${esc(
    String(r.walkMinutes),
  )} min</div>${icon("chevron")}</button><a class="btn safe" href="#/home">${CHECK(20)} I'm safe</a></div><div class="sheet-details"><p class="body-text sheet-lead">${esc(
    d.a,
  )}</p><p class="body-text sheet-rest">${esc(d.b)}</p></div></div>${indicator}</div>`;
}

/** Desktop navigation (1280x800 mockup): next turn + 12 min in the top bar; Route details row on the map. */
export function navDesktopScreen(r: RouteView, frame: FrameOpts, opts: NavScreenOpts = {}): string {
  const d = detailsText(r);
  const pill = frame.mockPill ? `<span class="pill mock-light">Mockup · Example data</span>` : "";
  const practice = opts.practice ? PRACTICE_BANNER : "";
  const dest = esc(r.destinationName);
  const trail = r.usesTrail ? " · uses a trail" : "";
  return `<div class="desktop" id="stage">${practice}<header class="desk-header desk-header-bar"><img class="logo" src="${asset(
    "img/evac-icon-c.png",
  )}" alt="" width="36" height="36" /><div class="wordmark">EvacUp</div><div class="dest">To ${dest} · ${esc(
    r.placeName,
  )}</div>${pill}</header><div class="desk-top"><div class="turn-block"><div class="next-label">Next</div><div class="turn">${esc(
    r.nextStep.instruction,
  )}</div></div><div class="mins">${esc(String(r.walkMinutes))} min walk</div><a class="btn safe" href="#/home">${CHECK(
    20,
  )} I'm safe</a></div><div class="desk-map-full"><div class="evac-map" data-map role="region" aria-label="Map showing the walking route to ${dest}"></div><div class="map-credit">© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap contributors</a></div><div class="desk-details"><div class="acc acc-route"><button class="acc-row" type="button" aria-expanded="false"><div class="icon-bubble warn">${icon(
    "warning",
  )}</div><span class="label">Route details</span>${icon(
    "chevron",
  )}</button><div class="acc-panel"><p>Walk ${esc(String(r.walkMinutes))} min · ${esc(String(r.walkMiles))} mile${esc(
    trail,
  )}. Drive ${esc(String(r.driveMinutes))} min · ${esc(String(r.driveMiles))} miles.</p><p>${esc(d.b)}</p></div></div></div></div></div>`;
}
