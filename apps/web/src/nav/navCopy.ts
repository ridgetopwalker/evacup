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
} as const;

export function fillCopy(template: string, vars: Record<string, string>): string {
  return template.replace(/\{([^}]+)\}/g, (_, key: string) => vars[key] ?? `{${key}}`);
}
