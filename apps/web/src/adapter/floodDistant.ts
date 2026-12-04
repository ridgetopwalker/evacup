/**
 * Presentation helpers for flash-flood and distant-tsunami decisions from
 * evaluateRules. The UI does not re-implement low-lying assessment or the
 * timed-warning action; those live in @evacup/core.
 *
 * Public core API used here:
 * - evaluateRules(rulesV1, situation) → Decision
 * - Situation.lowLyingAnswer?: "yes" | "no" (omitted = unanswered → low-lying)
 * - Situation.location + Situation.floodPack for GPS assessment
 * - Situation.timeWindowMinutes / Decision.timeWindowMinutes
 *
 * assessLowLying() exists in core but is not re-exported from @evacup/core;
 * the adapter calls evaluateRules only.
 *
 * Bundled flash-flood CAP is a synthetic fixture, not a live official feed.
 */
import type { Decision } from "@evacup/core";
import { t } from "../i18n/en";
import type { DecisionView } from "./types";
import { levelFromAction } from "./types";

/** Sample distant-arrival window for the #/distant preview (about 4 hours). */
export const DISTANT_WINDOW_MINUTES = 240;

/** Map a route/UI yes-no-unknown value to Situation.lowLyingAnswer. */
export function toLowLyingAnswer(value: true | false | "unknown" | "yes" | "no" | undefined): "yes" | "no" | undefined {
  if (value === true || value === "yes") return "yes";
  if (value === false || value === "no") return "no";
  return undefined;
}

/** Arrival window shown as information, never as a "leave within" delay. */
export function arrivalWindowInfo(minutes: number | undefined): string | undefined {
  if (minutes === undefined || !Number.isFinite(minutes) || minutes <= 0) return undefined;
  const amount =
    minutes >= 60 && minutes % 60 === 0
      ? `${minutes / 60} ${minutes === 60 ? t("hr") : t("hours")}`
      : `${Math.round(minutes)} ${t("min")}`;
  return `${t("distantArrivalPrefix")}${amount}${t("distantArrivalSuffix")}`;
}

function floodSource(): DecisionView["source"] {
  return {
    agency: t("floodSourceAgency"),
    issuedText: t("lastUpdateUnknown"),
    hazardText: t("floodHazardText"),
    officialUrl: "https://www.weather.gov/",
    officialLabel: t("floodOfficialLabel"),
  };
}

function tsunamiSource(): DecisionView["source"] {
  return {
    agency: t("officialNtwcAlert").replace(/:$/, "."),
    issuedText: t("lastUpdateUnknown"),
    hazardText: t("distantHazardText"),
    officialUrl: "https://www.tsunami.gov/",
    officialLabel: t("copyViewOfficialAlertOnTsunamiGov"),
  };
}

/** Build the flash-flood screen from a core Decision. The ask is UI-only when there is no GPS. */
export function presentFlashFlood(
  decision: Decision,
  opts?: {
    practice?: boolean;
    hasGps?: boolean;
    lowLyingAnswer?: "yes" | "no";
    dismissFloodAsk?: boolean;
    placeName?: string;
  },
): DecisionView {
  const practice = Boolean(opts?.practice);
  const hasGps = Boolean(opts?.hasGps);
  const answer = opts?.lowLyingAnswer;
  const ask = !hasGps && answer === undefined && !opts?.dismissFloodAsk;
  const level = levelFromAction(decision.action);
  const goNow = level === "go-now";
  const advice = decision.firstActions?.[0];
  const q = new URLSearchParams();
  if (practice) q.set("practice", "1");
  const view: DecisionView = {
    level,
    practice,
    coreDecision: decision,
    kicker: t("floodKicker"),
    headline: goNow ? t("goNow") : t("floodNotLowLyingHeadline"),
    subline: goNow ? t("floodGoNowSub") : advice ?? t("floodNotLowLyingAdvice"),
    placeName: opts?.placeName ?? "",
    inZone: goNow,
    inZoneText: goNow ? t("floodLowLyingArea") : t("floodNotLowLyingArea"),
    rows: [
      {
        tone: "why",
        icon: "info",
        label: t("why"),
        paragraphs: [...decision.reasons, ...(decision.firstActions ?? [])],
      },
    ],
    source: floodSource(),
    hazard: "flood",
    lowLying: hasGps ? (goNow ? true : false) : answer === "yes" ? true : answer === "no" ? false : "unknown",
  };
  if (ask) {
    const withFlag = (flag: string) => {
      const p = new URLSearchParams(q);
      p.set("lowLying", flag);
      return `#/flood?${p.toString()}`;
    };
    const dismiss = new URLSearchParams(q);
    dismiss.set("dismiss", "1");
    view.floodAsk = {
      question: t("floodAskQuestion"),
      yesHref: withFlag("yes"),
      noHref: withFlag("no"),
      dismissHref: `#/flood?${dismiss.toString()}`,
    };
  }
  return view;
}

/** Distant tsunami warning with a time window: GO NOW, window shown as information. */
export function presentDistantTsunami(
  decision: Decision,
  opts?: { practice?: boolean; placeName?: string },
): DecisionView {
  const practice = Boolean(opts?.practice);
  const advice = decision.firstActions?.[0] ?? t("distantGoNowAdvice");
  return {
    level: "go-now",
    practice,
    coreDecision: decision,
    kicker: t("copyTsunamiWarning"),
    headline: t("goNow"),
    subline: t("floodGoNowSub"),
    placeName: opts?.placeName ?? "",
    inZone: true,
    inZoneText: t("inZone"),
    arrivalWindowText: arrivalWindowInfo(decision.timeWindowMinutes),
    rows: [
      {
        tone: "why",
        icon: "info",
        label: t("why"),
        paragraphs: [...decision.reasons, advice],
      },
    ],
    source: tsunamiSource(),
    hazard: "tsunami",
  };
}
