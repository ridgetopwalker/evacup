import type { AlertDetailView, EvacPoint, MapPackStatus } from "../adapter/types";
import { esc, safeHref } from "../ui/html";
import { icon } from "../ui/icons";
import { rowHtml } from "../ui/rows";
import { backHeader, phoneShell, type FrameOpts } from "./shell";

export function alertDetailScreen(detail: AlertDetailView, frame: FrameOpts, backHref = "#/go-now"): string {
  const officialHref = safeHref(detail.officialUrl);
  const heading =
    detail.headingLevel === "go-now"
      ? `GO <span class="now-on-light">NOW</span> to high ground`
      : esc(detail.heading);
  return phoneShell({
    frame,
    top: backHeader(backHref, frame),
    body: `<div class="body"><h1 class="h-status alert-heading">${heading}</h1><div class="acc-stack">${rowHtml(
      { tone: "why", icon: "info", label: "Why", paragraphs: detail.why },
    )}${rowHtml({ tone: "source", icon: "info", label: "Source & time", paragraphs: detail.sourceParagraphs })}</div><div class="spacer"></div></div>`,
    bottom: officialHref
      ? `<a class="link-out link-out-tall" href="${esc(officialHref)}" target="_blank" rel="noopener noreferrer"><span>${esc(
          detail.officialLabel,
        )}</span>${icon("external")}</a>`
      : "",
  });
}

export function practiceScreen(frame: FrameOpts): string {
  return phoneShell({
    frame,
    top: `<div class="tape" aria-hidden="true"></div>`,
    body: `<div class="body practice-body"><div class="practice-bar" role="status"><strong>PRACTICE</strong> · This is not a real emergency</div><h1 class="h-status page-title">Practice a tsunami</h1><div class="acc-stack">${rowHtml(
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
    body: `<div class="body"><h1 class="h-status page-title-tight">My evacuation points</h1><div class="acc-stack">${rows}</div><form class="add-point" id="add-point-form" hidden><label for="add-point-name">Name this point</label><input id="add-point-name" name="name" maxlength="80" autocomplete="off" required /><div class="add-point-actions"><button class="btn primary" type="submit">Save on this device</button><button class="btn ghost" type="button" data-cancel-add>Cancel</button></div><p class="fineprint">Saved only in this browser. Nothing is sent to a server.</p></form><div class="spacer"></div></div>`,
    bottom: `<button class="btn primary" type="button" data-add-point>${icon("plus")} Add a point</button>`,
  });
}

export function mapsScreen(pack: MapPackStatus, frame: FrameOpts): string {
  const on = pack.autoDownloadOnAlert;
  return phoneShell({
    frame,
    top: backHeader("#/home", frame),
    body: `<div class="body"><h1 class="h-status page-title-tight">Offline maps</h1><div class="acc-stack"><div class="acc acc-settings"><div class="acc-header"><button class="acc-row" type="button" aria-expanded="false"><span class="label label-flex">Auto-download on alert</span>${icon(
      "chevron",
    )}</button><button class="toggle${on ? "" : " off"}" type="button" role="switch" aria-checked="${on}" aria-label="Auto-download on alert, ${
      on ? "on" : "off"
    }" data-toggle-autodownload></button></div><div class="acc-panel acc-panel-indent">When an official alert is detected, EvacUp downloads a tight map and route pack for your area if it is not already on this device.</div></div>${rowHtml(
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
