import type { RouteView } from "../adapter/types";
import { esc } from "../ui/html";
import { icon } from "../ui/icons";
import { HOME_INDICATOR, STATUS_BAR } from "../ui/frame";
import type { FrameOpts } from "./shell";

const CHECK = (size: number) => icon("check", size);

function detailsText(r: RouteView): { a: string; b: string } {
  return {
    a: `${r.walkMiles} mile · uses a trail. Driving is ${r.driveMinutes} min for ${r.driveMiles} miles.`,
    b: r.notes[1] ?? "",
  };
}

/** Phone navigation: map first, next turn, 12 min walk control + I'm safe. */
export function navPhoneScreen(r: RouteView, frame: FrameOpts): string {
  const d = detailsText(r);
  const pill = frame.mockPill ? `<span class="pill mock">Mockup</span>` : "";
  const status = frame.frame ? STATUS_BAR : "";
  const indicator = frame.frame ? HOME_INDICATOR : `<div class="safe-bottom" aria-hidden="true"></div>`;
  return `<div class="phone nav" id="stage">${status}<header class="header" style="background:#d9e4ea;padding-bottom:6px"><img class="logo" src="/img/evac-icon-c.png" alt="" width="36" height="36" /><div class="wordmark" style="font-size:16px;font-weight:700;letter-spacing:-0.02em">To ${esc(
    r.destinationName,
  )}</div>${pill}</header><div class="body" style="padding-left:0;padding-right:0;display:flex;flex-direction:column;flex:1;min-height:0"><div class="nav-turn"><div class="next-label">Next</div><div class="turn">${esc(
    r.nextStep.instruction,
  )}</div></div><div class="map-wrap"><div class="evac-map" data-map role="application" aria-label="Map showing the walking route to ${esc(
    r.destinationName,
  )}"></div><div class="map-credit">© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap contributors</a></div></div></div><div class="sheet-slim" id="nav-sheet"><i class="handle"></i><div class="sheet-bar"><button class="sheet-tap acc-route" type="button" data-sheet-toggle aria-expanded="false"><div class="eta"><span>Walk</span>${
    r.walkMinutes
  } min</div>${icon("chevron")}</button><a class="btn safe" href="#/home">${CHECK(20)} I'm safe</a></div><div class="sheet-details"><p class="body-text" style="margin:0 0 8px">${esc(
    d.a,
  )}</p><p class="body-text" style="margin:0">${esc(d.b)}</p></div></div>${indicator}</div>`;
}

/** Desktop navigation (1280x800 mockup): next turn + 12 min in the top bar; Route details row on the map. */
export function navDesktopScreen(r: RouteView, frame: FrameOpts): string {
  const pill = frame.mockPill ? `<span class="pill mock-light">Mockup · Example data</span>` : "";
  return `<div class="desktop" id="stage"><header class="desk-header" style="min-height:56px;padding:10px 20px"><img class="logo" src="/img/evac-icon-c.png" alt="" width="36" height="36" /><div class="wordmark">EvacUp</div><div class="dest">To ${esc(
    r.destinationName,
  )} · ${esc(r.placeName)}</div>${pill}</header><div class="desk-top"><div class="turn-block"><div class="next-label">Next</div><div class="turn">${esc(
    r.nextStep.instruction,
  )}</div></div><div class="mins">${r.walkMinutes} min walk</div><a class="btn safe" href="#/home">${CHECK(
    20,
  )} I'm safe</a></div><div class="desk-map-full"><div class="evac-map" data-map role="application" aria-label="Map showing the walking route to ${esc(
    r.destinationName,
  )}"></div><div class="map-credit">© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap contributors</a></div><div class="desk-details"><div class="acc acc-route"><button class="acc-row" type="button" aria-expanded="false"><div class="icon-bubble warn">${icon(
    "warning",
  )}</div><span class="label">Route details</span>${icon(
    "chevron",
  )}</button><div class="acc-panel"><p>Walk ${r.walkMinutes} min · ${r.walkMiles} mile · uses a trail. Drive ${
    r.driveMinutes
  } min · ${r.driveMiles} miles.</p><p>${esc(r.notes[1] ?? "")}</p></div></div></div></div></div>`;
}
