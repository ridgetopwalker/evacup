import type { DecisionView } from "../adapter/types";
import { esc, escBr, navHref } from "../ui/html";
import { icon } from "../ui/icons";
import { PRACTICE_BANNER, rowsHtml } from "../ui/rows";
import { brandHeader, phoneShell, type FrameOpts } from "./shell";

const UP = (size: number) => icon("up-arrow", size);

/** Home (safe), GO, GO NOW, STAY and no-data decision screens. */
export function decisionScreen(d: DecisionView, frame: FrameOpts): string {
  const practice = d.practice ? PRACTICE_BANNER : "";
  switch (d.level) {
    case "safe":
      return phoneShell({
        frame,
        top: brandHeader(frame),
        body: `<div class="body">${practice}<div class="status-line"><div class="mark-sm">${icon("check")}</div><div><h1 class="h-status">${escBr(
          d.headline,
        )}</h1></div></div>${rowsHtml(d.rows)}<div class="spacer"></div></div>`,
        bottom: `<a class="btn primary" href="#/practice">Practice</a>`,
      });
    case "go":
      return phoneShell({
        frame,
        tone: "go-level",
        top: brandHeader(frame),
        body: `<div class="body">${practice}<div class="kicker kicker-advisory">${esc(d.kicker)}</div><h1 class="h-decision">GO</h1><p class="go-window">${esc(
          d.windowText ?? "",
        )}</p>${rowsHtml(d.rows)}<div class="spacer"></div></div>`,
        // Sean 13:19: "GO to high ground" is 128px, same as the upper rows (.btn-row).
        bottom: `<a class="btn primary btn-row" href="${navHref("go", d.practice)}">${UP(28)} GO to high ground</a>`,
      });
    case "go-now":
      return phoneShell({
        frame,
        tone: "alert",
        lightChrome: true,
        top: brandHeader(frame, { light: true, pillText: "Mockup · Example" }),
        body: `<div class="body">${practice}<div class="kicker">${esc(d.kicker)}</div><h1 class="h-decision">GO <span class="now">NOW</span></h1><p class="lede go-now-lede">${esc(
          d.subline ?? "",
        )}</p><div class="go-now-rows">${rowsHtml(d.rows)}</div><div class="spacer"></div></div>`,
        // Sean 13:19: white "GO NOW" button is 150px (1.5x the old 100px) (.btn.go).
        bottom: `<a class="btn go" href="${navHref("go-now", d.practice)}"><span class="go-main">${UP(
          32,
        )} GO <span class="now-on-light">NOW</span></span><span class="sub">with family &amp; friends · start walking</span></a>`,
      });
    case "no-data":
      return phoneShell({
        frame,
        top: brandHeader(frame),
        body: `<div class="body">${practice}<div class="status-line"><div><h1 class="h-status h-status-nodata">${escBr(
          d.headline,
        )}</h1></div></div>${rowsHtml(d.rows)}<div class="spacer"></div></div>`,
        bottom: `<a class="btn primary" href="#/practice">Practice</a>`,
      });
    case "stay":
      return phoneShell({
        frame,
        tone: "stay",
        top: brandHeader(frame),
        body: `<div class="body">${practice}<div class="kicker kicker-advisory">${esc(
          d.kicker,
        )}</div><h1 class="h-decision stay-headline">STAY</h1><p class="lede stay-lede">${esc(
          d.subline ?? "",
        )}</p>${rowsHtml(d.rows)}<div class="spacer"></div></div>`,
        bottom: `<a class="btn primary" href="#/home">Got it</a>`,
      });
  }
}
