import { resolvePointSourceProfile, type PointSourceProfileId, type SafePoint } from "@evacup/core";
import { tier2PointPresentation } from "../area/areaRegistry";
import { t } from "../i18n/en";

export interface PointSourceLines {
  readonly sourceLine: string;
  readonly approximateLine?: string;
  readonly agencyLine?: string;
}

/**
 * Source, approximate-location and agency lines for one official point row.
 * Every field is optional: a point with an unknown or synthetic source and no
 * tier-2 presentation gets none of them.
 */
export interface OfficialPointLines {
  readonly sourceLine?: string;
  readonly approximateLine?: string;
  readonly agencyLine?: string;
}

/**
 * Maps a core point-source profile ID to the Lawyer-cleared English UI strings
 * in `i18n/en.ts`. Keyed strictly by source ID (never by state), with no
 * DOGAMI fallback for unknown sources. The DOGAMI line is reachable only
 * through the `dogami-or` source-ID profile.
 */
function linesForProfileId(id: PointSourceProfileId): PointSourceLines {
  switch (id) {
    case "dogami-or":
      return { sourceLine: t("dogamiSourceLine") };
    case "wadnr-ds22-l26":
      return {
        sourceLine: t("waL26SourceLine"),
        agencyLine: t("waDnrAgencyLine"),
      };
    case "wadnr-brochure-oceanpark-2014":
      return {
        sourceLine: t("waBrochureOceanPark2014SourceLine"),
        approximateLine: t("waBrochureOceanPark2014ApproximateLine"),
        agencyLine: t("waDnrAgencyLine"),
      };
  }
}

/** Resolves Lawyer-cleared source/agency lines for an official point, or undefined when unknown. */
export function pointSourceLinesFor(
  point: { readonly id?: string; readonly sourceId?: string },
  manifestSource?: { readonly id?: string; readonly disclaimerSet?: unknown; readonly zoneSemantics?: unknown },
): PointSourceLines | undefined {
  const profile = resolvePointSourceProfile(point, manifestSource);
  return profile ? linesForProfileId(profile.id) : undefined;
}

/**
 * The one code path for an official point's source, approximate-location and
 * agency lines (Points rows, the map point card and its aria-label).
 *
 * 1. A source-ID profile match (pointSourceLinesFor) supplies the Lawyer-cleared
 *    lines, only when every source signal (source ID, manifest disclaimerSet and
 *    zone semantics, point ID pattern) agrees; any conflict gives no profile.
 *    A tier-2 point whose profile has no approximate line still gets the
 *    tier-2 "Approximate location." notice.
 * 2. With no profile match, a tier-2 (published local) point keeps only its
 *    tier-2 "Approximate location." notice. The pack's free-text point
 *    attribution is NEVER used as a source or agency line (it is not
 *    Lawyer-controlled and may name another agency); it stays in credits/About.
 * 3. Anything else (unknown source, synthetic sample, tier 1 without a profile)
 *    gets no lines. Nothing here falls back to DOGAMI or picks text by state.
 */
export function officialPointLinesFor(
  point: {
    readonly id?: string;
    readonly sourceId?: string;
    readonly tier?: SafePoint["tier"];
    readonly kind?: SafePoint["kind"];
  },
  manifestSource?: { readonly id?: string; readonly disclaimerSet?: unknown; readonly zoneSemantics?: unknown },
): OfficialPointLines | undefined {
  const profileLines = pointSourceLinesFor(point, manifestSource);
  const tier2 = tier2PointPresentation({
    tier: point.tier,
    kind: point.kind ?? "assembly-area",
  });
  if (profileLines) {
    const approximateLine = profileLines.approximateLine
      ?? (tier2.distinctMarker ? tier2.approximateLocationLine : undefined);
    return {
      sourceLine: profileLines.sourceLine,
      ...(approximateLine ? { approximateLine } : {}),
      ...(profileLines.agencyLine ? { agencyLine: profileLines.agencyLine } : {}),
    };
  }
  if (tier2.distinctMarker && tier2.approximateLocationLine) {
    return { approximateLine: tier2.approximateLocationLine };
  }
  return undefined;
}
