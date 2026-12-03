import { HOME_INDICATOR, STATUS_BAR } from "../ui/frame";

export interface FrameOpts {
  /** Draw the mockup's phone status bar + home indicator (screenshot mode, `?frame=1`). */
  frame: boolean;
  /** Draw the mockup's "Mockup" pill in the header (screenshot mode only). */
  mockPill: boolean;
}

export type ScreenTone = "" | "alert" | "go-level" | "stay" | "nav";

export function brandHeader(opts: FrameOpts, o: { light?: boolean; pillText?: string } = {}): string {
  const pill = opts.mockPill
    ? `<span class="pill ${o.light ? "mock-light" : "mock"}">${o.pillText ?? "Mockup"}</span>`
    : "";
  return `<header class="header"><img class="logo" src="/img/evac-icon-c.png" alt="" width="36" height="36" /><div class="wordmark"${
    o.light ? ' style="color:#f5f4f2"' : ""
  }>EvacUp</div>${pill}</header>`;
}

export function backHeader(backHref: string, opts: FrameOpts): string {
  const pill = opts.mockPill ? `<span class="pill mock">Mockup</span>` : "";
  return `<header class="header"><a class="back" href="${backHref}"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 6l-6 6 6 6"/></svg> Back</a><div class="spacer"></div>${pill}</header>`;
}

export function phoneShell(o: {
  tone?: ScreenTone;
  top?: string;
  body: string;
  bottom?: string;
  frame: FrameOpts;
  lightChrome?: boolean;
}): string {
  const status = o.frame.frame ? STATUS_BAR.replace('class="status"', `class="status${o.lightChrome ? " light" : ""}"`) : "";
  const indicator = o.frame.frame
    ? HOME_INDICATOR.replace('class="home-indicator"', `class="home-indicator${o.lightChrome ? " light" : ""}"`)
    : `<div class="safe-bottom" aria-hidden="true"></div>`;
  return `<div class="phone ${o.tone ?? ""}" id="stage">${status}${o.top ?? ""}${o.body}${
    o.bottom ? `<div class="bottom">${o.bottom}</div>` : ""
  }${indicator}</div>`;
}
