import { t } from "../i18n/en";
import type { MapPackStatus } from "../adapter/types";
import { esc } from "../ui/html";
import { backHeader, phoneShell, type FrameOpts } from "./shell";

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

export function aboutScreen(frame: FrameOpts, backHref = "#/home", pack?: MapPackStatus): string {
  const packSections =
    pack?.credits?.length
      ? pack.credits
          .map((s) =>
            section(s.heading, s.paragraphs, urlsHtml(s.urls) + (s.fineprint ? `<p class="fineprint">${esc(s.fineprint)}</p>` : "")),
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
    body: `<div class="body credits-body"><h1 class="h-status page-title-tight">${esc(t("aboutTitle"))}</h1>${packSections}${section(
      t("creditsAboutHeading"),
      aboutParas,
    )}${packDetails}${synthetic ? `<p class="fineprint" data-synthetic-note>${esc(synthetic)}</p>` : ""}<div class="spacer"></div></div>`,
  });
}

/** @deprecated Use aboutScreen. */
export const creditsScreen = aboutScreen;
