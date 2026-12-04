import table from "./rules.v1.json" with { type: "json" };
import type { CapAlert, EvaluateRules, RuleConditions, RulesTable, Situation } from "../types.js";
import { assessLowLying } from "./flood.js";

export const rulesV1: RulesTable = table as RulesTable;

function eligible(alert: CapAlert, mode: Situation["mode"]): boolean {
  if (alert.msgType !== "Alert" && alert.msgType !== "Update") return false;
  if (mode === "simulation") return alert.status === "Exercise" || alert.status === "Test";
  return alert.isLive && alert.status === "Actual";
}

function matchesAlert(conditions: NonNullable<RuleConditions["alert"]>, situation: Situation): boolean {
  return situation.alerts.some((alert) => eligible(alert, situation.mode) && alert.info.some((info) => (
    (conditions.event === undefined || conditions.event.trim().toLowerCase() === info.event.trim().toLowerCase())
    && (conditions.urgency === undefined || conditions.urgency === info.urgency)
    && (conditions.severity === undefined || conditions.severity === info.severity)
    && (conditions.certainty === undefined || conditions.certainty === info.certainty)
  )));
}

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
        firstActions: decision.firstActions.map((action) => action.replaceAll("{timeWindowMinutes}", String(minutes))),
      }),
    } : {}),
    ...(row.conditions.lowLying !== undefined && floodAssessment
      ? { reasons: [...decision.reasons, floodAssessment.reason] } : {}),
    ...(evacuate && situation.hazard === "flood" ? { avoidWater: true } : {}),
    citationIds: [...new Set([row.citationId, ...(row.citationIds ?? [])])],
    matchedRuleId: row.id,
  };
};
