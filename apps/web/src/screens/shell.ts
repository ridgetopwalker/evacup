import { t } from "../i18n/en";
import { asset, esc, safeHref } from "../ui/html";
import { icon } from "../ui/icons";
import { HOME_INDICATOR, STATUS_BAR } from "../ui/frame";

export interface FrameOpts {
  /** Draw the mockup's phone status bar + home indicator (screenshot mode, `?frame=1`). */
  frame: boolean;
  /** Draw the mockup's "Mockup" pill in the header (screenshot mode only). */
  mockPill: boolean;
}

// Colour theme of a screen; the empty string is the default look.
export type ScreenTone = "" | "alert" | "go-level" | "stay" | "nav";

/** Top bar with the EvacUp logo and wordmark (and the screenshot-only "Mockup" pill). */
export function brandHeader(opts: FrameOpts, o: { light?: boolean; pillText?: string } = {}): string {
  const pill = opts.mockPill
    ? `<span class="pill ${o.light ? "mock-light" : "mock"}">${o.pillText ?? t("mockup")}</span>`
    : "";
  const mark = o.light ? " wordmark-light" : "";
  return `<header class="header"><img class="logo" src="${asset("img/evac-icon-c.png")}" alt="" width="36" height="36" /><div class="wordmark${mark}">${t("appName")}</div>${pill}</header>`;
}

/** Top bar with a Back link. A back target that is not a hash route or https link falls back to Home. */
export function backHeader(backHref: string, opts: FrameOpts): string {
  const pill = opts.mockPill ? `<span class="pill mock">${t("mockup")}</span>` : "";
  const href = safeHref(backHref) ?? "#/home";
  return `<header class="header"><a class="back" href="${esc(href)}">${icon("back")} ${t("back")}</a><div class="spacer"></div>${pill}</header>`;
}

/**
 * The common screen wrapper: optional top bar, body, and a bottom action area. In screenshot
 * mode it draws the mockup's status bar and home indicator; otherwise it adds an empty spacer
 * at the bottom. The spacer is at least 12px tall and grows with the device's bottom inset;
 * CSS hides it on screens that have a tab bar.
 */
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
