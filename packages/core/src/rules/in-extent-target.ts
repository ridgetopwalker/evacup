/**
 * EvacUp Area Rules v3 — Amendment A2 (Lawyer W6 re-review) + Amendment A1.
 *
 * Pure, browser-safe target eligibility and selection rules for evacuation points
 * that lie inside a modeled tsunami flooding extent (e.g. WA DNR tier-2 published
 * local assembly areas).
 *
 * All types are defined locally so this module can be wired into core exports
 * independently without conflicting with parallel core type changes.
 */

/**
 * Proposed minimum elevation gain (meters) required for an in-extent point to
 * qualify as improving the user's position when its route does not end outside
 * the modeled flooding extent.
 *
 * Rationale (PROPOSED; Sean/Lawyer to confirm, and Lawyer re-checks before any
 * public release):
 * EvacUp samples node elevations from NOAA coastal 5 m DEMs (with WA_South 3 m
 * resampled to 5 m) and USGS 3DEP gap-fill tiles, bilinearly resampled onto a
 * 0.0001-degree grid rounded to 0.1 m and bilinearly interpolated at routing
 * nodes. Because two independent DEM samples (`point - start`) are subtracted
 * after resampling, rounding, and horizontal GPS/snap offsets on coastal
 * slopes, a 3 m (~9.8 ft) margin is proposed as a conservative buffer above
 * expected vertical noise while remaining attainable on low-relief barrier-
 * peninsula dune ridges (e.g. Long Beach north peninsula). Specific numeric
 * vertical-accuracy budgets for the pinned NOAA and 3DEP tiles are unverified
 * planning assumptions until checked against the pinned product accuracy
 * metadata; this threshold must be confirmed by Sean and re-checked by Lawyer
 * before any public release.
 */
export const ELEVATION_MARGIN_M = 3;

/**
 * Hard strictly positive lower bound (meters) for any `elevationMarginM`
 * override. Prevents zero, epsilon-sized, or sub-meter overrides from ever
 * admitting equal-height or downhill in-extent targets.
 */
export const MIN_ELEVATION_MARGIN_M = 1;

/**
 * Maximum additional travel time (integer seconds) within which a reachable
 * out-of-extent assembly area or high ground is considered "about as close" as
 * an in-extent candidate and is preferred over it.
 *
 * Matches the v3 §2.1 choice-set tolerance (`epsilonSec = 120`, 2 minutes).
 */
export const OUT_OF_EXTENT_PREFERENCE_SEC = 120;

/** Floating-point guard for decimal meter subtractions such as 10.2 - 7.2. */
const ELEVATION_EPSILON_M = 1e-9;

export type PointTier = 1 | 2;
export type SelectionMode = "auto" | "manual";

export type TargetQualificationReason =
  | "out-of-extent"
  | "route-ends-outside-extent"
  | "elevation-margin";

export type TargetExclusionReason =
  | "unreachable"
  | "missing-travel-time"
  | "start-outside-extent"
  | "no-position-improvement";

export type TargetSelectionReason =
  | "fastest-out-of-extent"
  | "out-of-extent-preferred"
  | "in-extent-significantly-closer"
  | "only-in-extent-available"
  | "manual-pick";

export interface UserStartState {
  /** True when the user starts inside the modeled flooding extent. */
  readonly insideModeledExtent: boolean;
  /** User start elevation in meters (pack DEM datum), or null/undefined if unknown. */
  readonly elevationM?: number | null;
}

export interface TargetCandidate {
  /** Stable deterministic source identifier (e.g. "wadnr-l26-431"). */
  readonly sourceId: string;
  /** Optional display name. */
  readonly name?: string;
  /** Tier 1 (official agency data) or Tier 2 (published local assembly area). */
  readonly tier: PointTier;
  /** True when the point itself lies inside the modeled flooding extent. */
  readonly insideModeledExtent: boolean;
  /** True when a walking path exists to this point. */
  readonly walkReachable: boolean;
  /** True when vehicle access exists to this point. */
  readonly vehicleReachable: boolean;
  /**
   * Travel time to this candidate in integer seconds (walk time when walk-reachable,
   * or active-mode routing time). Null/undefined when routing timing is unavailable.
   * Non-integer or negative numeric values are rejected at the API boundary.
   */
  readonly travelTimeSec?: number | null;
  /** True when the route to this point ends outside the modeled flooding extent. */
  readonly routeEndsOutsideExtent?: boolean;
  /** Candidate point elevation in meters (same datum as start), or null/undefined if unknown. */
  readonly elevationM?: number | null;
}

export interface EvaluateTargetOptions {
  /**
   * Minimum elevation gain in meters. Defaults to {@link ELEVATION_MARGIN_M}.
   * Must be a finite number `>= MIN_ELEVATION_MARGIN_M` (strictly positive).
   */
  readonly elevationMarginM?: number;
}

export interface SelectTargetOptions extends EvaluateTargetOptions {
  /**
   * Selection mode:
   * - `"auto"` (default, e.g. GO NOW): selects best eligible target; `requireConfirm` is always `false`.
   * - `"manual"`: user manually picks a point (optionally specified by `manualSourceId`);
   *   `requireConfirm` is `true` when the chosen target is inside the modeled extent.
   */
  readonly mode?: SelectionMode;
  /**
   * Tolerance in nonnegative integer seconds within which a reachable out-of-extent target
   * wins over a nearer in-extent target. Defaults to {@link OUT_OF_EXTENT_PREFERENCE_SEC}.
   */
  readonly outOfExtentPreferenceSec?: number;
  /** In manual mode, the specific `sourceId` picked by the user. */
  readonly manualSourceId?: string;
}

export type CandidateEligibility =
  | {
    readonly eligible: true;
    readonly candidate: TargetCandidate;
    readonly travelTimeSec: number;
    readonly qualifiedBy: TargetQualificationReason;
  }
  | {
    readonly eligible: false;
    readonly candidate: TargetCandidate;
    readonly reason: TargetExclusionReason;
  };

export interface ExcludedTargetRecord {
  readonly sourceId: string;
  readonly reason: TargetExclusionReason;
}

export type TargetSelectionResult =
  | {
    readonly selected: TargetCandidate;
    readonly travelTimeSec: number;
    readonly qualifiedBy: TargetQualificationReason;
    readonly selectionReason: TargetSelectionReason;
    /** True iff the chosen target is inside the modeled flooding extent (show persistent hazard wording). */
    readonly showHazardWording: boolean;
    /**
     * True iff the UI must keep the hazard-point confirm step.
     * Manual picks of an in-extent point require confirm; auto-selected GO NOW targets never do.
     */
    readonly requireConfirm: boolean;
    readonly excluded: readonly ExcludedTargetRecord[];
  }
  | {
    readonly selected: null;
    readonly showHazardWording: false;
    readonly requireConfirm: false;
    readonly excluded: readonly ExcludedTargetRecord[];
  };

/** Code-unit string order (not locale-aware), so ties break the same way on every device. */
function compareIds(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/** Travel times are whole seconds per Area Rules v3 §2.1 (docs/AREA-RULES.md), so fractional values are rejected. */
function isNonNegativeIntegerSec(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/**
 * Applies the default elevation margin and rejects any override below the hard
 * floor, so a caller cannot weaken the "meaningfully higher" test to zero.
 */
function resolveElevationMarginM(raw: number | undefined): number {
  const marginM = raw ?? ELEVATION_MARGIN_M;
  if (!isFiniteNumber(marginM) || marginM < MIN_ELEVATION_MARGIN_M) {
    throw new RangeError(
      `elevationMarginM must be a finite number >= ${MIN_ELEVATION_MARGIN_M} m`,
    );
  }
  return marginM;
}

/**
 * Per-point accessibility check (Amendment A1 / A2 condition 6).
 * A point is excluded solely on per-point grounds only if it has neither a
 * walking path nor vehicle access. Its position inside the modeled extent
 * never excludes it in isolation.
 */
export function isPointAccessible(candidate: Pick<TargetCandidate, "walkReachable" | "vehicleReachable">): boolean {
  return candidate.walkReachable || candidate.vehicleReachable;
}

/**
 * Evaluates whether a single candidate qualifies as a target relative to `start`
 * under v3 Amendment A2 conditions 1, 2, and 4 (with A1).
 */
export function evaluateTargetCandidate(
  start: UserStartState,
  candidate: TargetCandidate,
  options: EvaluateTargetOptions = {},
): CandidateEligibility {
  // Order of checks matters: invalid input throws first, then physical
  // reachability, then missing timing, then the position-improvement tests, so
  // each exclusion carries the most specific reason.
  const marginM = resolveElevationMarginM(options.elevationMarginM);

  // Enforce the integer-seconds contract (v3 §2.1) whenever a numeric travel time is supplied.
  if (candidate.travelTimeSec !== undefined && candidate.travelTimeSec !== null) {
    if (!isNonNegativeIntegerSec(candidate.travelTimeSec)) {
      throw new RangeError(
        `travelTimeSec for ${candidate.sourceId} must be a nonnegative integer number of seconds`,
      );
    }
  }

  // Condition 4 (A1 + A2 #6): excluded if unreachable (no walk path and no vehicle access).
  if (!isPointAccessible(candidate)) {
    return { eligible: false, candidate, reason: "unreachable" };
  }

  // Distinguish missing/unavailable routing timing from physical inaccessibility.
  if (candidate.travelTimeSec === undefined || candidate.travelTimeSec === null) {
    return { eligible: false, candidate, reason: "missing-travel-time" };
  }

  const travelTimeSec = candidate.travelTimeSec;

  // Out-of-extent points are always eligible targets when reachable with valid timing.
  if (!candidate.insideModeledExtent) {
    return {
      eligible: true,
      candidate,
      travelTimeSec,
      qualifiedBy: "out-of-extent",
    };
  }

  // Condition 2: never pick an in-extent point for a user who starts outside the modeled extent.
  if (!start.insideModeledExtent) {
    return { eligible: false, candidate, reason: "start-outside-extent" };
  }

  // Condition 1 (branch A): route ends outside the modeled extent.
  if (candidate.routeEndsOutsideExtent === true) {
    return {
      eligible: true,
      candidate,
      travelTimeSec,
      qualifiedBy: "route-ends-outside-extent",
    };
  }

  // Condition 1 (branch B): point is strictly higher than start by at least marginM.
  // Unknown elevation (start or point) never qualifies on elevation.
  if (isFiniteNumber(start.elevationM) && isFiniteNumber(candidate.elevationM)) {
    const gainM = candidate.elevationM - start.elevationM;
    if (gainM > 0 && gainM + ELEVATION_EPSILON_M >= marginM) {
      return {
        eligible: true,
        candidate,
        travelTimeSec,
        qualifiedBy: "elevation-margin",
      };
    }
  }

  return { eligible: false, candidate, reason: "no-position-improvement" };
}

type EligibleEntry = Extract<CandidateEligibility, { readonly eligible: true }>;

/**
 * Deterministic intra-group comparator:
 * 1. Shortest travel time (ascending)
 * 2. Tier 1 beats Tier 2 on exact ties (v3 §4.2 / §5)
 * 3. Lexicographic `sourceId` (ascending, v3 §2.2 / §5)
 */
function compareEligible(a: EligibleEntry, b: EligibleEntry): number {
  return (a.travelTimeSec - b.travelTimeSec)
    || (a.candidate.tier - b.candidate.tier)
    || compareIds(a.candidate.sourceId, b.candidate.sourceId);
}

/**
 * Selects the evacuation target from `candidates` relative to `start` under
 * v3 Amendment A2 (conditions 1-6) and Amendment A1.
 *
 * Guarantees deterministic output independent of input array order.
 */
export function selectEvacuationTarget(
  start: UserStartState,
  candidates: readonly TargetCandidate[],
  options: SelectTargetOptions = {},
): TargetSelectionResult {
  // Validate the margin up front so a bad option throws even when there are no candidates.
  resolveElevationMarginM(options.elevationMarginM);
  const mode: SelectionMode = options.mode ?? "auto";
  const preferenceSec = options.outOfExtentPreferenceSec ?? OUT_OF_EXTENT_PREFERENCE_SEC;
  if (!isNonNegativeIntegerSec(preferenceSec)) {
    throw new RangeError("outOfExtentPreferenceSec must be a nonnegative integer number of seconds");
  }

  // Sort deterministically by sourceId before evaluation so output is input-order independent.
  const sortedCandidates = [...candidates].sort((a, b) => compareIds(a.sourceId, b.sourceId));

  // A manual pick bypasses ranking but not eligibility: the picked point must
  // still pass the same per-candidate checks. Because it was the user's choice,
  // an in-extent pick always asks for confirmation.
  if (mode === "manual" && options.manualSourceId !== undefined) {
    const picked = sortedCandidates.find((c) => c.sourceId === options.manualSourceId);
    if (!picked) {
      return { selected: null, showHazardWording: false, requireConfirm: false, excluded: [] };
    }
    const evaluation = evaluateTargetCandidate(start, picked, options);
    if (!evaluation.eligible) {
      return {
        selected: null,
        showHazardWording: false,
        requireConfirm: false,
        excluded: [{ sourceId: picked.sourceId, reason: evaluation.reason }],
      };
    }
    const inExtent = evaluation.candidate.insideModeledExtent;
    return {
      selected: evaluation.candidate,
      travelTimeSec: evaluation.travelTimeSec,
      qualifiedBy: evaluation.qualifiedBy,
      selectionReason: "manual-pick",
      showHazardWording: inExtent,
      requireConfirm: inExtent,
      excluded: [],
    };
  }

  const outOfExtent: EligibleEntry[] = [];
  const inExtent: EligibleEntry[] = [];
  const excluded: ExcludedTargetRecord[] = [];

  // Split eligible candidates into two groups. Points outside the modeled
  // flooding extent are preferred; in-extent points only win when they are
  // clearly closer (condition 3 below).
  for (const candidate of sortedCandidates) {
    const evaluation = evaluateTargetCandidate(start, candidate, options);
    if (!evaluation.eligible) {
      excluded.push({ sourceId: candidate.sourceId, reason: evaluation.reason });
      continue;
    }
    if (candidate.insideModeledExtent) {
      inExtent.push(evaluation);
    } else {
      outOfExtent.push(evaluation);
    }
  }

  outOfExtent.sort(compareEligible);
  inExtent.sort(compareEligible);

  const bestOut = outOfExtent[0];
  const bestIn = inExtent[0];

  if (!bestOut && !bestIn) {
    return { selected: null, showHazardWording: false, requireConfirm: false, excluded };
  }

  let winner: EligibleEntry;
  let selectionReason: TargetSelectionReason;

  if (bestOut && bestIn) {
    // Condition 3: prefer a reachable out-of-extent assembly area or high ground
    // whenever it is "about as close" (within OUT_OF_EXTENT_PREFERENCE_SEC of bestIn).
    if (bestOut.travelTimeSec <= bestIn.travelTimeSec + preferenceSec) {
      winner = bestOut;
      selectionReason = bestOut.travelTimeSec <= bestIn.travelTimeSec
        ? "fastest-out-of-extent"
        : "out-of-extent-preferred";
    } else {
      winner = bestIn;
      selectionReason = "in-extent-significantly-closer";
    }
  } else if (bestOut) {
    winner = bestOut;
    selectionReason = "fastest-out-of-extent";
  } else {
    winner = bestIn!;
    selectionReason = "only-in-extent-available";
  }

  const targetInExtent = winner.candidate.insideModeledExtent;
  // Condition 5: manual picks of a hazard point keep confirm; auto-selected GO NOW gets no confirm.
  const requireConfirm = mode === "manual" && targetInExtent;

  return {
    selected: winner.candidate,
    travelTimeSec: winner.travelTimeSec,
    qualifiedBy: winner.qualifiedBy,
    selectionReason: mode === "manual" ? "manual-pick" : selectionReason,
    showHazardWording: targetInExtent,
    requireConfirm,
    excluded,
  };
}
