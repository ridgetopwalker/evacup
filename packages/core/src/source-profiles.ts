/**
 * SPECIAL CASE: agency legal profiles (Lawyer-approved text per agency).
 *
 * Data sources from different agencies carry distinct legal text and zone
 * semantics that require Lawyer sign-off and therefore cannot be invented from
 * unsigned data. This table is the single allowed agency-specific exception in
 * core; adding a new area under an existing profile is data-only.
 *
 * Point source lines are keyed by each point's source ID (explicit ID prefix or
 * exact ID list), never by state, and never fall back to DOGAMI. Unknown
 * sources return undefined and render no agency or source line.
 */
import rawProfiles from "../regions/source-profiles.json" with { type: "json" };
import type { ZoneSemantics } from "./types.js";

export interface SourceProfile {
  readonly state: string;
  readonly origin: string;
  readonly zoneSemantics: ZoneSemantics;
  readonly showOutsideHazardGreenTint: boolean;
  readonly creditHeading: string;
  readonly prefixAgencyDisclaimer: boolean;
  readonly sourceIdPrefixes: readonly string[];
  readonly sourceExactIds: readonly string[];
}

export interface PointSourceProfile {
  readonly id: PointSourceProfileId;
  readonly profile: DisclaimerSet;
  readonly idPrefixes: readonly string[];
  readonly exactIds: readonly string[];
  readonly sourceLine: string;
  readonly approximateLine?: string;
  readonly agencyLine?: string;
}

export type DisclaimerSet = keyof typeof rawProfiles.profiles;
export type PointSourceProfileId = keyof typeof rawProfiles.pointSourceProfiles;

// SPECIAL CASE: agency legal profiles (Lawyer-approved text per agency).
export const SOURCE_PROFILES: Readonly<Record<DisclaimerSet, SourceProfile>> =
  rawProfiles.profiles as Readonly<Record<DisclaimerSet, SourceProfile>>;

// SPECIAL CASE: agency legal profiles (Lawyer-approved text per agency, keyed by point source ID).
export const POINT_SOURCE_PROFILES: Readonly<Record<PointSourceProfileId, PointSourceProfile>> = {
  "dogami-or": { id: "dogami-or", ...rawProfiles.pointSourceProfiles["dogami-or"] },
  "wadnr-ds22-l26": { id: "wadnr-ds22-l26", ...rawProfiles.pointSourceProfiles["wadnr-ds22-l26"] },
  "wadnr-brochure-oceanpark-2014": {
    id: "wadnr-brochure-oceanpark-2014",
    ...rawProfiles.pointSourceProfiles["wadnr-brochure-oceanpark-2014"],
  },
} as Readonly<Record<PointSourceProfileId, PointSourceProfile>>;

/** True when `value` names a known agency profile in SOURCE_PROFILES. */
export function isSourceProfileId(value: unknown): value is DisclaimerSet {
  return typeof value === "string" && Object.hasOwn(SOURCE_PROFILES, value);
}

/** Returns the agency profile for a known disclaimerSet, or undefined (fail closed). */
export function getSourceProfile(disclaimerSet: unknown): SourceProfile | undefined {
  return isSourceProfileId(disclaimerSet) ? SOURCE_PROFILES[disclaimerSet] : undefined;
}

/** Looks up the agency profile matching a pack-builder input `origin` (e.g. "dogami", "wadnr"). */
export function sourceProfileByOrigin(origin: string): { readonly id: DisclaimerSet; readonly profile: SourceProfile } | undefined {
  for (const id of Object.keys(SOURCE_PROFILES) as DisclaimerSet[]) {
    const profile = SOURCE_PROFILES[id];
    if (profile.origin === origin) return { id, profile };
  }
  return undefined;
}

/** Looks up the agency profile for a credit section from an explicit disclaimerSet or dataset source ID. */
export function sourceProfileForCreditSource(
  sourceId?: string,
  disclaimerSet?: unknown,
): { readonly id: DisclaimerSet; readonly profile: SourceProfile } | undefined {
  if (isSourceProfileId(disclaimerSet)) {
    return { id: disclaimerSet, profile: SOURCE_PROFILES[disclaimerSet] };
  }
  if (!sourceId) return undefined;
  for (const id of Object.keys(SOURCE_PROFILES) as DisclaimerSet[]) {
    const profile = SOURCE_PROFILES[id];
    if (profile.sourceExactIds.includes(sourceId)
      || profile.sourceIdPrefixes.some((prefix) => sourceId.startsWith(prefix))) {
      return { id, profile };
    }
  }
  return undefined;
}

/** The agency profile a dataset source ID itself names (exact ID or ID prefix), ignoring any disclaimerSet. */
function agencyProfileForSourceId(sourceId: string | undefined): DisclaimerSet | undefined {
  return sourceId ? sourceProfileForCreditSource(sourceId)?.id : undefined;
}

/**
 * Resolves the Lawyer-cleared point source-line profile for an official point.
 *
 * Keyed strictly by IDs listed in source-profiles.json, never by state, and
 * NEVER falls back to DOGAMI:
 * - A profile matches only when the point's own source ID or point ID is one of
 *   that profile's listed exact IDs or ID prefixes.
 * - The declared source ID (the manifest source's `id`, else `point.sourceId`)
 *   is authoritative: it must itself name the same agency profile as the
 *   matched point profile. A point whose declared source ID is unknown, or names
 *   a different agency (e.g. a WA source with a DOGAMI-looking point ID), gets
 *   no profile.
 * - A manifest `disclaimerSet` is never used to pick point lines, so a source
 *   that declares `"dogami-or"` cannot put DOGAMI text on a WA or unknown point.
 * Unknown sources return undefined.
 */
export function resolvePointSourceProfile(
  point: { readonly id?: string; readonly sourceId?: string },
  manifestSource?: { readonly id?: string; readonly disclaimerSet?: unknown },
): PointSourceProfile | undefined {
  const declaredSourceId = typeof manifestSource?.id === "string" && manifestSource.id.length > 0
    ? manifestSource.id
    : point.sourceId;
  const declaredAgency = agencyProfileForSourceId(declaredSourceId);
  if (!declaredAgency) return undefined;

  const candidates = [declaredSourceId, point.id].filter(
    (value): value is string => typeof value === "string" && value.length > 0,
  );
  // Only profiles belonging to the declared source's agency can match.
  const profiles = Object.values(POINT_SOURCE_PROFILES).filter((profile) => profile.profile === declaredAgency);

  // 1. Exact ID match (e.g. the 4 Ocean Park 2014 brochure point IDs).
  for (const profile of profiles) {
    if (candidates.some((id) => profile.exactIds.includes(id))) return profile;
  }

  // 2. Explicit ID prefix match (e.g. "wadnr-l26-", "o1319-asm-", "dogami-").
  for (const profile of profiles) {
    if (candidates.some((id) => profile.idPrefixes.some((prefix) => id.startsWith(prefix)))) {
      return profile;
    }
  }

  return undefined;
}
