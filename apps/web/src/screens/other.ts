import type { EvacPoint, MapPackStatus } from "../adapter/types";
import { ALERT_DETAIL } from "../adapter/mockData";
import { esc } from "../ui/html";
import { icon } from "../ui/icons";
import { rowHtml } from "../ui/rows";
import { backHeader, phoneShell, type FrameOpts } from "./shell";

export function alertDetailScreen(frame: FrameOpts, backHref = "#/go-now"): string {
  return phoneShell({
    frame,
    top: backHeader(backHref, frame),
    body: `<div class="body"><h1 class="h-status" style="font-size:32px;margin:4px 0 16px;color:#0B2C4B">GO <span class="now-on-light">NOW</span> to high ground</h1><div class="acc-stack">${rowHtml(
      { tone: "why", icon: "info", label: "Why", paragraphs: ALERT_DETAIL.why },
    )}${rowHtml({ tone: "source", icon: "info", label: "Source & time", paragraphs: ALERT_DETAIL.source })}</div><div class="spacer"></div></div>`,
    bottom: `<a class="link-out link-out-tall" href="https://www.tsunami.gov/" target="_blank" rel="noopener noreferrer"><span>View official alert on tsunami.gov</span>${icon(
      "external",
    )}</a>`,
  });
}

export function practiceScreen(frame: FrameOpts): string {
  return phoneShell({
    frame,
    top: `<div class="tape" aria-hidden="true"></div>`,
    body: `<div class="body" style="padding-top:0"><div class="practice-bar" role="status"><strong>PRACTICE</strong> · This is not a real emergency</div><h1 class="h-status" style="font-size:28px;margin:0 0 16px">Practice a tsunami</h1><div class="acc-stack">${rowHtml(
      {
        tone: "why",
        icon: "info",
        label: "Other hazards",
        paragraphs: [
          "Flood, earthquake, tornado, hurricane, and volcano are coming later. In this first version, only tsunami has a finished decision and route.",
        ],
      },
    )}</div><div class="spacer"></div></div>`,
    bottom: `<a class="btn primary" href="#/go-now?practice=1">${icon("waves")} Start tsunami practice</a>`,
  });
}

export function pointsScreen(points: EvacPoint[], frame: FrameOpts): string {
  const rows = points
    .map((p) =>
      rowHtml({
        tone: p.inZone ? "zone" : "points",
        icon: p.inZone ? "warning" : "pin",
        label: p.name,
        paragraphs: [p.detail],
      }),
    )
    .join("");
  return phoneShell({
    frame,
    top: backHeader("#/home", frame),
    body: `<div class="body"><h1 class="h-status" style="font-size:28px;margin-bottom:16px">My evacuation points</h1><div class="acc-stack">${rows}</div><form class="add-point" id="add-point-form" hidden><label for="add-point-name">Name this point</label><input id="add-point-name" name="name" maxlength="80" autocomplete="off" required /><div class="add-point-actions"><button class="btn primary" type="submit">Save on this device</button><button class="btn ghost" type="button" data-cancel-add>Cancel</button></div><p class="fineprint">Saved only in this browser. Nothing is sent to a server.</p></form><div class="spacer"></div></div>`,
    bottom: `<button class="btn primary" type="button" data-add-point>${icon("plus")} Add a point</button>`,
  });
}

export function mapsScreen(pack: MapPackStatus, frame: FrameOpts): string {
  const on = pack.autoDownloadOnAlert;
  return phoneShell({
    frame,
    top: backHeader("#/home", frame),
    body: `<div class="body"><h1 class="h-status" style="font-size:28px;margin-bottom:16px">Offline maps</h1><div class="acc-stack"><div class="acc acc-settings"><button class="acc-row" type="button" aria-expanded="false"><span class="label" style="flex:1">Auto-download on alert</span><span class="toggle${
      on ? "" : " off"
    }" role="switch" tabindex="0" aria-checked="${on}" aria-label="Auto-download on alert, ${on ? "on" : "off"}" data-toggle-autodownload></span>${icon(
      "chevron",
    )}</button><div class="acc-panel" style="padding-left:16px">When an official alert is detected, EvacUp downloads a tight map and route pack for your area if it is not already on this device.</div></div>${rowHtml(
      {
        tone: "maps",
        icon: "download",
        label: `${pack.name}`,
        sublabel: `${pack.sizeLabel} · ${pack.statusText}`,
        paragraphs: [pack.detail],
      },
    )}</div><div class="spacer"></div></div>`,
  });
}

export { esc };
