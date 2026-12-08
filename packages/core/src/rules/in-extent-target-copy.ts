/**
 * Verbatim Lawyer W6 re-review strings (EvacUp Area Rules v3 Amendment A2, 2026-12-05).
 *
 * Every string below is copied verbatim, character for character, from Amendment A2.
 * Accessible names carry the exact same lines.
 * Keep 'Approximate location.' and Q2.2/Q2.3 lines untouched in their existing surfaces.
 */

export const POINT_NAME_PLACEHOLDER = "{point name}";

/** Point sheet copy (replaces W6; keep 'Approximate location.' and Q2.2/Q2.3 lines elsewhere). */
export const IN_EXTENT_POINT_SHEET_COPY =
  "Assembly area listed by local officials. It's inside the modeled flooding area, and its edges aren't exact. EvacUp suggests it only when it's a better place to go than where you are. If you can get higher or farther inland, do that.";

/** Route/nav card persistent hazard line under 'To {point name}'. */
export const IN_EXTENT_ROUTE_NAV_CARD_COPY =
  "This assembly area is inside the modeled flooding area. Keep going higher or farther inland if you can. Follow official instructions.";

/** GO NOW under-destination line (button sub stays 'to {point name}'). */
export const IN_EXTENT_GO_NOW_UNDER_DESTINATION_COPY =
  "Inside the modeled flooding area. This is the best match EvacUp found from here. If you can get higher or farther inland, do that.";

/** Arrival (WA in-extent) template containing `{point name}`. */
export const IN_EXTENT_ARRIVAL_COPY_TEMPLATE =
  "You've arrived at {point name}. It's inside the modeled flooding area. Go higher or farther inland if you can, and follow official instructions.";

export interface InExtentTargetCopyTemplates {
  readonly pointSheet: string;
  readonly routeNavCard: string;
  readonly goNowUnderDestination: string;
  readonly arrivalTemplate: string;
}

export const IN_EXTENT_TARGET_COPY: InExtentTargetCopyTemplates = {
  pointSheet: IN_EXTENT_POINT_SHEET_COPY,
  routeNavCard: IN_EXTENT_ROUTE_NAV_CARD_COPY,
  goNowUnderDestination: IN_EXTENT_GO_NOW_UNDER_DESTINATION_COPY,
  arrivalTemplate: IN_EXTENT_ARRIVAL_COPY_TEMPLATE,
};

export interface FormattedInExtentTargetCopy {
  readonly pointSheet: string;
  readonly routeNavCardHeading: string;
  readonly routeNavCard: string;
  readonly goNowButtonSub: string;
  readonly goNowUnderDestination: string;
  readonly arrival: string;
  /** Accessible names carry the exact same Lawyer-cleared lines. */
  readonly accessible: {
    readonly pointSheet: string;
    readonly routeNavCard: string;
    readonly goNowUnderDestination: string;
    readonly arrival: string;
  };
}

/**
 * Replaces every `{point name}` placeholder in `template` with the trimmed `pointName`.
 * Throws `RangeError` if `pointName` is blank.
 */
export function formatInExtentPointName(template: string, pointName: string): string {
  const cleaned = pointName.trim();
  if (!cleaned) {
    throw new RangeError("pointName must be a non-empty string");
  }
  // A replacer function inserts the name literally; a plain replacement string
  // would treat "$&" or "$1" in a point name as special patterns.
  return template.replaceAll(POINT_NAME_PLACEHOLDER, () => cleaned);
}

/** Formats the verbatim WA in-extent arrival line for `pointName`. */
export function formatInExtentArrivalCopy(pointName: string): string {
  return formatInExtentPointName(IN_EXTENT_ARRIVAL_COPY_TEMPLATE, pointName);
}

/**
 * Returns all four verbatim A2 copy lines (plus the companion 'To {point name}'
 * and 'to {point name}' sub-lines and matching accessible-name lines) for a
 * given in-extent point name.
 */
export function getInExtentTargetCopy(pointName: string): FormattedInExtentTargetCopy {
  const cleaned = pointName.trim();
  if (!cleaned) {
    throw new RangeError("pointName must be a non-empty string");
  }
  const arrival = formatInExtentArrivalCopy(cleaned);
  return {
    pointSheet: IN_EXTENT_POINT_SHEET_COPY,
    routeNavCardHeading: `To ${cleaned}`,
    routeNavCard: IN_EXTENT_ROUTE_NAV_CARD_COPY,
    goNowButtonSub: `to ${cleaned}`,
    goNowUnderDestination: IN_EXTENT_GO_NOW_UNDER_DESTINATION_COPY,
    arrival,
    accessible: {
      pointSheet: IN_EXTENT_POINT_SHEET_COPY,
      routeNavCard: IN_EXTENT_ROUTE_NAV_CARD_COPY,
      goNowUnderDestination: IN_EXTENT_GO_NOW_UNDER_DESTINATION_COPY,
      arrival,
    },
  };
}
