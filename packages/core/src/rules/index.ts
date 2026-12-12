/**
 * Stay-or-go rules engine. Turns a situation (hazard, the user's zone status,
 * active official alerts, data freshness, felt shaking, and so on) into one
 * decision: GO_NOW, GO, STAY, or NO_DATA, plus reasons, first actions, a travel
 * mode, and citations.
 *
 * The rules themselves live in rules.v1.json as an ordered table; the FIRST row
 * whose conditions all match wins, so row order encodes priority (official
 * orders first, then stale-data fallbacks, then hazard-specific rows). Every
 * row cites the guidance it follows (Ready.gov, DOGAMI, Washington Geological
 * Survey); see docs/RULES.md and its citation register.
 *
 * Terms: CAP (Common Alerting Protocol) is the standard format for official
 * alerts; `msgType` says whether a message is a new alert, an update, or a
 * cancel; `status` separates Actual alerts from Exercise and Test messages.
 */
import table from "./rules.v1.json" with { type: "json" };
import type { CapAlert, EvaluateRules, RuleConditions, RulesTable, Situation } from "../types.js";
import { assessLowLying } from "./flood.js";

export const rulesV1: RulesTable = table as RulesTable;

/**
 * Which alerts may drive a decision. Cancels and acknowledgements never do.
 * Live mode uses only real ("Actual", live) alerts; simulation mode uses only
 * Exercise or Test messages, so a drill can never be mistaken for a real alert
 * and a real alert never feeds a drill.
 */
function eligible(alert: CapAlert, mode: Situation["mode"]): boolean {
  if (alert.msgType !== "Alert" && alert.msgType !== "Update") return false;
  if (mode === "simulation") return alert.status === "Exercise" || alert.status === "Test";
  return alert.isLive && alert.status === "Actual";
}

/**
 * True when any eligible alert has an info block matching every condition the
 * row sets. Event names compare case- and whitespace-insensitively (feeds vary
 * in capitalization); urgency, severity and certainty use CAP's exact values.
 */
function matchesAlert(conditions: NonNullable<RuleConditions["alert"]>, situation: Situation): boolean {
  return situation.alerts.some((alert) => eligible(alert, situation.mode) && alert.info.some((info) => (
    (conditions.event === undefined || conditions.event.trim().toLowerCase() === info.event.trim().toLowerCase())
    && (conditions.urgency === undefined || conditions.urgency === info.urgency)
    && (conditions.severity === undefined || conditions.severity === info.severity)
    && (conditions.certainty === undefined || conditions.certainty === info.certainty)
  )));
}

/**
 * True when every condition the row specifies matches; a condition the row
 * leaves out matches anything. "Data unavailable" means either the alert feed
 * or the offline pack is not fresh. Felt-shaking timing only matches with a
 * known, non-negative elapsed time.
 */
function matches(conditions: RuleConditions, situation: Situation, hasTimeWindow: boolean): boolean {
  const { dataFreshness, minutesSinceFeltShaking } = situation;
  const unavailable = dataFreshness.alerts !== "fresh" || dataFreshness.pack !== "fresh";
  return (conditions.hazard === undefined || conditions.hazard === situation.hazard)
    && (conditions.zoneStatus === undefined || conditions.zoneStatus === situation.zoneStatus)
    && (conditions.officialOrderPresent === undefined || conditions.officialOrderPresent === situation.officialOrderPresent)
    && (conditions.feltStrongShaking === undefined || conditions.feltStrongShaking === situation.feltStrongShaking)
    && (conditions.maxMinutesSinceFeltShaking === undefined
      || (minutesSinceFeltShaking !== undefined && minutesSinceFeltShaking >= 0
        && minutesSinceFeltShaking <= conditions.maxMinutesSinceFeltShaking))
    && (conditions.dataFreshness?.alerts === undefined || conditions.dataFreshness.alerts === dataFreshness.alerts)
    && (conditions.dataFreshness?.pack === undefined || conditions.dataFreshness.pack === dataFreshness.pack)
    && (conditions.dataUnavailable === undefined || conditions.dataUnavailable === unavailable)
    && (conditions.mode === undefined || conditions.mode === (situation.mode ?? "live"))
    && (conditions.tsunamiSource === undefined || conditions.tsunamiSource === (situation.tsunamiSource ?? "unknown"))
    && (conditions.hasTimeWindow === undefined || conditions.hasTimeWindow === hasTimeWindow)
    && (conditions.alert === undefined || matchesAlert(conditions.alert, situation));
}

/**
 * Picks the first matching row and builds the decision.
 *
 * - Rows that would send people driving are skipped for tornadoes (shelter in
 *   place, never drive).
 * - The low-lying flood assessment is computed lazily, only if a row asks for it.
 * - No match falls back to NO_DATA: "Follow official instructions."
 * - An evacuation time window (from an authoritative distant-tsunami estimate)
 *   is passed through only for GO/GO_NOW rows that ask for it, and fills the
 *   `{timeWindowMinutes}` placeholder in the first actions. For display, round
 *   to the nearest whole minute (half up), with a minimum of one minute.
 * - Flood evacuations set `avoidWater` so the router avoids water-flagged edges.
 */
export const evaluateRules: EvaluateRules = (table, situation) => {
  const minutes = situation.timeWindowMinutes;
  const hasTimeWindow = minutes !== undefined && Number.isFinite(minutes) && minutes > 0;
  let floodAssessment: ReturnType<typeof assessLowLying> | undefined;
  const row = table.rows.find(({ conditions, decision }) =>
    (situation.hazard !== "tornado" || decision.mode !== "drive") && matches(conditions, situation, hasTimeWindow)
    && (conditions.lowLying === undefined || (floodAssessment ??= assessLowLying(situation)).lowLying === conditions.lowLying));
  if (!row) {
    return {
      action: "NO_DATA", mode: null, reasons: ["Follow official instructions."],
      citationIds: [], matchedRuleId: null,
    };
  }

  const decision = row.decision;
  const evacuate = decision.action === "GO" || decision.action === "GO_NOW";
  const forwardTimeWindow = evacuate && row.conditions.hasTimeWindow === true && hasTimeWindow;
  return {
    ...decision,
    ...(forwardTimeWindow ? {
      timeWindowMinutes: minutes,
      ...(decision.firstActions && {
        firstActions: decision.firstActions.map((action) =>
          action.replaceAll("{timeWindowMinutes}", String(Math.max(1, Math.round(minutes))))),
      }),
    } : {}),
    ...(row.conditions.lowLying !== undefined && floodAssessment
      ? { reasons: [...decision.reasons, floodAssessment.reason] } : {}),
    ...(evacuate && situation.hazard === "flood" ? { avoidWater: true } : {}),
    citationIds: [...new Set([row.citationId, ...(row.citationIds ?? [])])],
    matchedRuleId: row.id,
  };
};
