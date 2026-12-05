/**
 * Tabs layout copy (spec v2, 2026-12-04). Strings marked "Lawyer" are verbatim from
 * `lawyer-tabs-copy-2026-12-04.md` (2:15 PM and 2:17 PM PT). Lawyer rulings override
 * the spec. Strings still waiting on Lawyer use the spec's interim wording and are
 * flagged in comments. Never "safe".
 */

export const tabsCopy = {
  // Tab labels (Home / Map / Points: COPY: Lawyer pending; More existing).
  tabHome: "Home",
  tabMap: "Map",
  tabPoints: "Points",
  tabMore: "More",
  // Centre tab (spec v3). Label fine as is (Sean). Accessible name, no Warning: COPY: Lawyer pending.
  tabGoNow: "GO NOW",
  tabGoNowAria: "GO NOW. Opens the GO NOW screen.",
  tabGoNowWarningAria: "GO NOW. Official Tsunami Warning. Go to high ground.",
  // Map screen (spec v3). Back chip names: COPY: Lawyer pending.
  mapAria: "Map",
  backToPoints: "Back to Points",
  backToHome: "Back to Home",
  backChipLabel: "Back",
  // Point card distance suffix (COPY: Lawyer pending; Designer default).
  straightLine: "straight line",
  // Nav views (Lawyer 3:17 PM: cleared as written).
  viewMap: "Map",
  viewDirections: "Directions",
  viewAria: "View",
  viewAnnounceMap: "Map view",
  viewAnnounceDirections: "Directions view",
  nextSteps: "Next steps",
  change: "Change",
  changeDestination: "Change destination",
  goingTo: "Going to",
  // Choose a destination (Lawyer 3:17 PM PT, verbatim).
  subNearest: "Nearest assembly area · {distance} {direction}, straight line",
  subChosenOfficial: "You chose this assembly area · {distance} {direction}, straight line",
  subChosenCustom: "My point · Not official · {distance} {direction}, straight line",
  chooserHint: "Nearest first. Distances are straight line, not walking distance.",
  tagCurrent: "Current destination",
  tagHazard: "In the hazard zone",
  tagNearest: "Nearest assembly area",
  tagCustom: "My point · Not official",
  finding: "Finding a way to {point name}…",
  toastChanged: "Going to {point name}. New route found.",
  toastHazard: "This point is in the hazard zone. Go higher or farther inland if you can.",
  toastFailed: "Couldn't find a route to {point name}. Still going to {current point name}.",
  goHere: "Go here",
  // Alert hazard confirm (Lawyer 3:32 PM PT, v4.2 strings; replaces the 3:17 wording).
  hazardConfirmTitle: "Go to a point in the hazard zone?",
  hazardConfirmBody:
    "On this app's map, {point} is in the tsunami hazard zone. The map and data may be outdated. Pick a point outside the zone if you can. Follow official instructions.",
  hazardChooseAnother: "Pick another",
  hazardGoAnyway: "Go there anyway",
  // Step checks with no official alert (Lawyer 3:32 PM PT). {point} = point name.
  pickAnother: "Pick another",
  checkLabel: "Check {n} of {total}",
  tickFirst: "Tick the box first",
  c1HazardTitle: "{point} is in the hazard zone on EvacUp's map",
  c1HazardBody:
    "EvacUp's tsunami map shows {point} inside the hazard zone. The map and data may be outdated, so the choice is yours. Follow official instructions.",
  c1CustomTitle: "{point} is a point you added",
  c1CustomBody:
    "EvacUp didn't make this point and can't tell you if it's a good place to go. The map and data may be outdated. Follow official instructions.",
  c1FartherTitle: "{point} isn't the nearest assembly area",
  c1FartherBody: "It may take longer to reach. The map and data may be outdated. Follow official instructions.",
  c2Title: "Do you know this area?",
  c2Body:
    "Only choose {point} if you know the area or have current local information, such as from officials. EvacUp's map and data may be outdated. Follow official instructions.",
  c2Next: "I know the area",
  c3Title: "Confirm {point}",
  c3Body: "EvacUp's map shows it in the hazard zone. The map and data may be outdated. Follow official instructions.",
  c3Check: "I understand {point} is in the hazard zone on EvacUp's map, and I choose to go there.",
  continue: "Continue",
  goThere: "Go there",
  advisoryLine: "Follow official instructions.",
  // Layers row in More (COPY: Lawyer pending).
  layers: "Layers",

  // Lawyer L1: standby GO NOW bar (no alert, stale, Advisory, Watch).
  barStandbySub: "Strong earthquake? Don't wait for an alert.",
  // Lawyer L2: Warning bar, official NWS/NTWC Tsunami Warning only.
  barWarningSub: "Official Tsunami Warning · go to high ground",
  // Spec accessible names (tail "Opens the GO NOW screen." COPY: Lawyer pending).
  barStandbyAria: "GO NOW. Strong earthquake? Don't wait for an alert. Opens the GO NOW screen.",
  barWarningAria: "GO NOW. Official Tsunami Warning. Go to high ground.",

  // Lawyer L1: GO NOW start screen (no Warning).
  startTitle: "Strong earthquake?",
  startKickerFresh: "No official alert",
  startShakingLine:
    "If the shaking was strong or lasted a long time, go to high ground or inland now. Follow official instructions.",
  startStatusFresh: "No official alert has been issued.",
  startKickerStale: "Alert status unknown",
  staleLine:
    "Can't check for official alerts right now. If you felt a strong earthquake, go now. Follow official instructions.",
  // Lawyer 08:41 AM PT: GO NOW start screen with a chosen destination.
  startGoToPoint: "to {point name}",
  startCustomAdvice: "If this point isn't higher or farther inland, pick another.",

  // Warning takeover kicker (Lawyer wording "Official Tsunami Warning").
  officialTsunamiWarning: "Official Tsunami Warning",

  // Lawyer cleared (L5): test-build notice switch.
  showTestNotice: "Show test-build notice",
  testNoticeText: "Test build. Not for real emergency use. Follow official instructions.",

  // Nav.
  details: "Details",
  // COPY: Lawyer pending ("Stop directions").
  stopDirections: "Stop directions",

  // Lawyer 2:17 (b): Stop-directions confirm.
  stopTitle: "Stop directions?",
  stopBody: "You'll stop getting directions. Your map and points stay on this device.",
  stopBodyAlert: "An official alert is still active. You'll stop getting directions. Follow official instructions.",
  keepDirections: "Keep directions",
  stop: "Stop",

  // Lawyer 2:17 (a): arrival on Home.
  arrivedTitle: "You've arrived at {point name}.",
  arrivedBodyAlert:
    "The official alert is still active. Stay where you are until officials say it's over. More waves can come for hours. Follow official instructions.",
  arrivedHazardLine: "This point is in the hazard zone. Go higher or farther inland if you can.",
  arrivedBodyStale: "Can't check for official alerts right now. Stay where you are until officials say it's over.",
  arrivedNoAlert: "You've arrived at {point name}. Follow official instructions.",

  // Region label for the official alert banner (working label, COPY: Lawyer pending).
  officialAlertRegion: "Official alert",
} as const;

export function fillTemplate(template: string, vars: Record<string, string>): string {
  return template.replace(/\{([^}]+)\}/g, (_, key: string) => vars[key] ?? `{${key}}`);
}
