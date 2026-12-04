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
