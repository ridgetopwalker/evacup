import { resolvePointSourceProfile, type PointSourceProfileId } from "@evacup/core";
import { t } from "../i18n/en";

export interface PointSourceLines {
  readonly sourceLine: string;
  readonly approximateLine?: string;
  readonly agencyLine?: string;
}

/**
 * Maps a core point-source profile ID to the Lawyer-cleared English UI strings
 * in `i18n/en.ts`. Keyed strictly by source ID (never by state), with no
 * DOGAMI fallback for unknown sources.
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
  manifestSource?: { readonly disclaimerSet?: unknown },
): PointSourceLines | undefined {
  const profile = resolvePointSourceProfile(point, manifestSource);
  return profile ? linesForProfileId(profile.id) : undefined;
}
