import { getSourceProfile, type DisclaimerSet, type ZoneSemantics } from "@evacup/core";
import { t } from "../i18n/en";
import type { AreaCreditsEntry } from "../adapter/packCredits";
import type { MapPackStatus, PackCreditSection } from "../adapter/types";
import { esc } from "../ui/html";
import { backHeader, phoneShell, type FrameOpts } from "./shell";
import { TEST_BUILD_BANNER_TEXT } from "../ui/testBanner";
import { licenceCopy, mapStyleLineHtml } from "./licences";

/**
 * About screen. Data-licence and attribution lines come from the loaded pack
 * (attribution.json or the manifest). EvacUp identity/contact is app-level.
 * Sean 2026-12-04 09:30 / 09:39: credits live here, not on main screens, and
 * are not hardcoded to one region.
 */
function section(heading: string | undefined, paragraphs: string[], extra = ""): string {
  const title = heading ? `<h2 class="credits-h">${esc(heading)}</h2>` : "";
  return `<section class="credits-section">${title}${paragraphs
    .map((p) => `<p class="body-text">${esc(p)}</p>`)
    .join("")}${extra}</section>`;
}

/** Present pack-supplied URLs as escaped text, with no link navigation from this section. */
function urlsHtml(urls: string[] | undefined): string {
  if (!urls?.length) return "";
  return `<p class="body-text credits-urls">${urls.map((u) => `<span>${esc(u)}</span>`).join(" · ")}</p>`;
}


// DOGAMI is the Oregon Department of Geology and Mineral Industries. Modeled
// inundation means predicted flooding from a tsunami scenario.
/**
 * Whether an area lets an unprofiled (legacy) section's DOGAMI disclaimer be quoted:
 * not for WA areas (WA profile or modeled-inundation semantics), as in 3bc5b92.
 */
function areaAllowsLegacyQuote(disclaimerSet?: DisclaimerSet, zoneSemantics?: ZoneSemantics): boolean {
  if (zoneSemantics === "modeled-inundation") return false;
  const profile = getSourceProfile(disclaimerSet);
  return profile ? profile.prefixAgencyDisclaimer : true;
}

/**
 * Show a DOGAMI disclaimer as DOGAMI's own words, decided PER SECTION:
 * - a section with its own agency profile is quoted only when that profile enables prefixing;
 * - a section with no profile (legacy pack, no disclaimerSet) keeps 3bc5b92's rule: quoted when
 *   it names DOGAMI, unless the area is a WA area.
 * - a section read from an unverified attribution.json is never quoted.
 * Everything else stays unprefixed.
 */
function areaFineprint(s: PackCreditSection, legacyQuoteAllowed: boolean): string {
  const fineprint = s.fineprint;
  if (!fineprint) return "";
  const profile = s.unverified ? undefined : getSourceProfile(s.disclaimerSet);
  // Both paths use the substring match /dogami/i, which also matches words like "DOGAMITE".
  // The legacy fallback can quote third-party fineprint as DOGAMI when a verified section
  // has no profile and the area allows legacy quotes.
  const quote = !s.unverified
    && /dogami/i.test(fineprint)
    && (profile ? profile.prefixAgencyDisclaimer : legacyQuoteAllowed);
  if (quote) {
    return `<p class="fineprint" data-dogami-disclaimer>${esc(`DOGAMI: "${fineprint}"`)}</p>`;
  }
  return `<p class="fineprint" data-area-disclaimer>${esc(fineprint)}</p>`;
}

/** Keep each downloaded area's notices together so a mixed list identifies their scope. */
function downloadedAreaCreditsHtml(entries: readonly AreaCreditsEntry[]): string {
  return entries
    .map((entry) => {
      const legacyQuote = areaAllowsLegacyQuote(entry.disclaimerSet, entry.zoneSemantics);
      const sections = entry.credits
        .map((s) => section(s.heading, s.paragraphs, urlsHtml(s.urls) + areaFineprint(s, legacyQuote)))
        .join("");
      return `<section class="credits-area-block" data-area-credits="${esc(entry.areaId)}"${
        entry.disclaimerSet ? ` data-disclaimer-set="${esc(entry.disclaimerSet)}"` : ""
      }><h2 class="credits-area-heading">${esc(entry.areaName)}</h2>${sections}${
        entry.syntheticNote ? `<p class="fineprint" data-synthetic-note>${esc(entry.syntheticNote)}</p>` : ""
      }</section>`;
    })
    .join("");
}

/** Combine active and downloaded pack credits with the app's About information. */
export function aboutScreen(
  frame: FrameOpts,
  backHref = "#/home",
  pack?: MapPackStatus,
  licencesHref?: string,
  downloadedAreaCredits?: readonly AreaCreditsEntry[],
): string {
  // When the active pack is in the downloaded list, its area block already renders the credits.
  const activePackIncluded = Boolean(
    pack && downloadedAreaCredits?.some((entry) => entry.areaId === pack.name),
  );
  const activeLegacyQuote = areaAllowsLegacyQuote(pack?.disclaimerSet, pack?.zoneSemantics);
  const activePackSections =
    !activePackIncluded && pack?.credits?.length
      ? pack.credits
          .map((s) =>
            section(s.heading, s.paragraphs, urlsHtml(s.urls) + areaFineprint(s, activeLegacyQuote)),
          )
          .join("")
      : "";
  const downloadedSections =
    downloadedAreaCredits && downloadedAreaCredits.length > 0
      ? downloadedAreaCreditsHtml(downloadedAreaCredits)
      : "";
  const packSections = activePackSections + downloadedSections;
  const aboutParas = [pack?.nonAffiliation || t("creditsAbout"), pack?.contact || t("creditsContact")];
  const synthetic = pack?.syntheticNote || (pack ? undefined : t("creditsSyntheticNote"));
  const packDetails = pack
    ? section(t("aboutPackDetails"), [
        pack.name,
        pack.statusText,
        pack.detail,
      ].filter((line) => Boolean(line)))
    : "";
  return phoneShell({
    frame,
    top: backHeader(backHref, frame),
    body: `<div class="body credits-body"><h1 class="h-status page-title-tight">${esc(t("aboutTitle"))}</h1><p class="fineprint about-test-notice" data-notice-text>${esc(
      TEST_BUILD_BANNER_TEXT,
    )}</p>${packSections}${mapStyleLineHtml()}${
      licencesHref ? `<p class="body-text"><a class="licences-link" data-licences-link href="${esc(licencesHref)}">${esc(licenceCopy.rowLabel)}</a></p>` : ""
    }${section(
      t("creditsAboutHeading"),
      aboutParas,
    )}${packDetails}${synthetic ? `<p class="fineprint" data-synthetic-note>${esc(synthetic)}</p>` : ""}<div class="spacer"></div></div>`,
  });
}

/** @deprecated Use aboutScreen. */
export const creditsScreen = aboutScreen;
