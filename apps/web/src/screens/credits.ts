import { t } from "../i18n/en";
import { esc } from "../ui/html";
import { backHeader, phoneShell, type FrameOpts } from "./shell";

/**
 * Credits / "Data licences" screen. Text is the Lawyer drop-in text (memo 2026-12-04, D2).
 * URLs are written out so they can be read offline. No agency logos (B10, C12).
 * The ESA WorldCover credit is not shown: the bundled basemap has only a "roads" layer.
 */
function section(heading: string, paragraphs: string[], extra = ""): string {
  return `<section class="credits-section"><h2 class="credits-h">${esc(heading)}</h2>${paragraphs
    .map((p) => `<p class="body-text">${esc(p)}</p>`)
    .join("")}${extra}</section>`;
}

export function creditsScreen(frame: FrameOpts, backHref = "#/maps"): string {
  const osmUrls = `<p class="body-text credits-urls"><span>${esc(t("creditsOsmCopyrightUrl"))}</span> · <span>${esc(
    t("creditsOdblUrl"),
  )}</span></p>`;
  return phoneShell({
    frame,
    top: backHeader(backHref, frame),
    body: `<div class="body credits-body"><h1 class="h-status page-title-tight">${esc(t("creditsTitle"))}</h1>${section(
      t("creditsMapHeading"),
      [t("creditsOsm")],
      osmUrls + `<p class="body-text">${esc(t("creditsOsmOfferLocal"))}</p>`,
    )}${section(t("creditsElevationHeading"), [t("creditsUsgs"), t("creditsNoaa")])}${section(
      t("creditsDogamiHeading"),
      [t("creditsDogami")],
      `<p class="fineprint">${esc(t("creditsDogamiHold"))}</p>`,
    )}${section(t("creditsAlertsHeading"), [t("creditsAlerts")])}${section(t("creditsAboutHeading"), [
      t("creditsAbout"),
      t("creditsContact"),
    ])}<p class="fineprint" data-synthetic-note>${esc(t("creditsSyntheticNote"))}</p><div class="spacer"></div></div>`,
  });
}

/** Short DOGAMI disclaimer for assembly-area (points) and route (nav) screens, linking to the full text. */
export function dogamiShortHtml(cls = "", creditsLink = "#/credits?from=points"): string {
  return `<p class="dogami-short ${cls}" data-dogami-short>${esc(t("dogamiShort"))} ${esc(
    t("dogamiShortSynthetic"),
  )} <a href="${esc(creditsLink)}">${esc(t("creditsLink"))}</a></p>`;
}

