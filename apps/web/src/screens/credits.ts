import { t } from "../i18n/en";
import type { MapPackStatus } from "../adapter/types";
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

function urlsHtml(urls: string[] | undefined): string {
  if (!urls?.length) return "";
  return `<p class="body-text credits-urls">${urls.map((u) => `<span>${esc(u)}</span>`).join(" · ")}</p>`;
}


/** Show a DOGAMI disclaimer as DOGAMI's own words. The disclaimer text itself is unchanged. */
function dogamiFineprint(fineprint: string | undefined): string {
  if (!fineprint) return "";
  const quoted = /dogami/i.test(fineprint) ? `DOGAMI: "${fineprint}"` : fineprint;
  return `<p class="fineprint" data-dogami-disclaimer>${esc(quoted)}</p>`;
}

export function aboutScreen(frame: FrameOpts, backHref = "#/home", pack?: MapPackStatus, licencesHref?: string): string {
  const packSections =
    pack?.credits?.length
      ? pack.credits
          .map((s) =>
            section(s.heading, s.paragraphs, urlsHtml(s.urls) + dogamiFineprint(s.fineprint)),
          )
          .join("")
      : "";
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
