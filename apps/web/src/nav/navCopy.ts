/**
 * Navigation copy cleared by Lawyer (2026-12-04 12:00 PT), with conditions.
 * Keep these strings here so later Lawyer revisions drop in one place.
 */
export const navCopy = {
  directionsDisclaimer:
    "Directions are a guide only. Roads, bridges and paths may be blocked or damaged. Watch where you go, and follow official instructions and road closures.",
  drivingAddon: "If you're driving, mount your phone or have a passenger use it.",
  bannerInDistance: "In {distance}, {maneuver}",
  continueOnStreet: "Continue on {street}",
  turnLeftOnto: "Turn left onto {street}",
  turnRightOnto: "Turn right onto {street}",
  turnLeft: "Turn left",
  turnRight: "Turn right",
  offRouteFinding: "Off route. Finding a new way…",
  newRouteFound: "New route found.",
  noRoute:
    "No route found. In a tsunami warning or after a strong earthquake, officials advise going to high ground or inland right away. Follow official instructions.",
  arrived: "You've arrived at {point name}. Follow official instructions.",
  arrivedInHazard: "This place is in the hazard zone.",
  gpsWeak: "Location signal is weak. Directions may be wrong. Check your surroundings.",
  spokenDirections: "Spoken directions (on this device)",
  compassPrompt: "Allow motion and orientation so the map turns the way you face. This stays on your device.",
  allSteps: "All steps",
  compassNorth: "North up",
  compassHeading: "Heading up",
  recenter: "Recenter",
  /** Athena defaults (2026-12-04): these labels are fine. */
  more: "More",
  close: "Close",
  destination: "Destination",
  ifYouDrive: "If you drive",
  compass: "Compass",
  /**
   * Lawyer 2026-12-04 12:34 PT: the full disclaimer may live only in More if it is
   * shown on a start card every time navigation starts. Designer's flow has no start
   * card and GO NOW opens the route directly, so this exact line stays on the default view.
   */
  defaultViewGuideLine: "Guide only. Roads may be blocked. Follow official instructions.",
} as const;

/** Flip to false only if a start card is added that shows the full disclaimer every time. */
// Tabs layout (spec v2 §4.1, Lawyer L6): the start card shows the full disclaimer at every
// navigation start, so the default-view guide line is removed.
export const SHOW_DEFAULT_VIEW_GUIDE_LINE = false;

/** Replace each `{name}` in a template with `vars[name]`. A name with no value is left as `{name}` in the output. */
export function fillCopy(template: string, vars: Record<string, string>): string {
  return template.replace(/\{([^}]+)\}/g, (_, key: string) => vars[key] ?? `{${key}}`);
}
