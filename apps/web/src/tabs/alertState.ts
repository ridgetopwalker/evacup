import type { AlertDetailView, DecisionView, OfficialAlertText, ScenarioId } from "../adapter/types";

/**
 * Alert state shown by the tabs shell (spec v2 section 2).
 *
 * The M1 preview has no live alert-feed poller (T5 is a stub). Each preview scenario is
 * a stand-in for one feed result:
 *   safe / home        fresh feed, no active alert
 *   no-data            stale or failed feed, no known alert
 *   go-now             official NWS/NTWC Tsunami Warning
 *   stay               official Tsunami Advisory
 *   go / distant       official distant tsunami warning
 *   flash-flood        official flash-flood warning
 *
 * Fresh = last successful check <= 10 min ago and parsed OK (Designer default).
 */
export type AlertKind = "none-fresh" | "none-stale" | "warning" | "advisory" | "other";

export const FEED_FRESH_MINUTES = 10;

export interface AlertState {
  kind: AlertKind;
  /** True when the feed is fresh (last successful check <= FEED_FRESH_MINUTES ago). */
  fresh: boolean;
  /** Stable id of the active official alert message, when one is active. */
  alertId: string | null;
  /** Issuer's event name, verbatim (e.g. "Tsunami Advisory"). */
  eventName: string;
  /** "{issuer} · {issued time}", from the adapter. */
  issuerLine: string;
  official?: OfficialAlertText;
}

/** Any official alert (Warning, Advisory, Watch, other) forces the test-build banner on. */
export function isOfficialAlert(kind: AlertKind): boolean {
  return kind === "warning" || kind === "advisory" || kind === "other";
}

export function alertKindFor(scenario: ScenarioId, decision: Pick<DecisionView, "level">, practice = false): AlertKind {
  if (practice) return "none-fresh";
  switch (scenario) {
    case "safe":
      return decision.level === "no-data" ? "none-stale" : "none-fresh";
    case "no-data":
      return "none-stale";
    case "go-now":
      return "warning";
    case "stay":
      return "advisory";
    case "go":
    case "distant":
    case "flash-flood":
      return "other";
  }
}

function eventFromHazardText(hazardText: string | undefined): string {
  // "Hazard: Tsunami warning · <region>." -> "Tsunami warning"
  const m = hazardText?.match(/^[^:]*:\s*([^·.]+)/);
  return m ? m[1].trim() : "";
}

export function buildAlertState(
  scenario: ScenarioId,
  decision: DecisionView,
  detail: AlertDetailView | undefined,
  practice = false,
): AlertState {
  const kind = alertKindFor(scenario, decision, practice);
  const official = detail?.officialAlert;
  const active = isOfficialAlert(kind);
  const issuer = official?.sourceLabel.replace(/:$/, "") ?? decision.source.agency;
  const issued = official?.asOfText ?? decision.source.issuedText;
  return {
    kind,
    fresh: kind !== "none-stale",
    alertId: active ? `${scenario}:${official?.asOfText ?? decision.source.issuedText}` : null,
    eventName: active ? official?.event || eventFromHazardText(decision.source.hazardText) || decision.kicker : "",
    issuerLine: active ? [issuer, issued].filter(Boolean).join(" · ") : "",
    official,
  };
}
