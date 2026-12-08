import type { LicenceDoc } from "../adapter/types";
import { esc } from "../ui/html";
import { backHeader, phoneShell, type FrameOpts } from "./shell";

/**
 * About > Open-source licences. Full, unchanged texts from the pack (THIRD-PARTY-NOTICES,
 * LICENSE, font OFL). The map credit stays "© OpenStreetMap contributors". The only
 * Protomaps mention is the factual style line below (Lawyer 2026-12-04): no promotion.
 */
export const licenceCopy = {
  title: "Open-source licences",
  rowLabel: "Open-source licences",
  mapStyle: "Map style based on Protomaps",
  empty: "This map pack does not list any licence files.",
} as const;

/** The one-line map style credit shown above the licence texts. */
export function mapStyleLineHtml(): string {
  return `<p class="fineprint map-style-line" data-map-style-line>${esc(licenceCopy.mapStyle)}</p>`;
}

/** The licences screen: each document's full text in a scrollable block, or a short note when the pack lists none. */
export function licencesScreen(frame: FrameOpts, backHref: string, docs: readonly LicenceDoc[]): string {
  const sections = docs.length
    ? docs
        .map(
          (d) =>
            `<section class="licence-doc" data-licence-doc="${esc(d.path)}"><h2 class="credits-h">${esc(
              d.title,
            )}</h2><pre class="licence-text" tabindex="0">${esc(d.text)}</pre></section>`,
        )
        .join("")
    : `<p class="body-text" data-licences-empty>${esc(licenceCopy.empty)}</p>`;
  return phoneShell({
    frame,
    top: backHeader(backHref, frame),
    body: `<div class="body credits-body licences-body"><h1 class="h-status page-title-tight">${esc(
      licenceCopy.title,
    )}</h1><p class="fineprint" data-osm-credit>© OpenStreetMap contributors</p>${mapStyleLineHtml()}${sections}<div class="spacer"></div></div>`,
  });
}
