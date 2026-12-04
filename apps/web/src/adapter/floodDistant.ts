/**
 * STUB: flash-flood and distant-tsunami presentation until Sol's core API is
 * committed and present in this worktree's @evacup/core. Do not edit or copy core.
 *
 * Uncommitted shape observed on feature/m1-core (not landed as of 1f6690a):
 * - Situation.lowLyingAnswer?: "yes" | "no" (omitted = unknown; treated as low-lying)
 * - Situation.floodPack + assessLowLying() for GPS
 * - RuleConditions.lowLying?: boolean
 * - tsunami-distant-warning-timed with hasTimeWindow → GO_NOW
 *
 * The UI input is LowLyingState (true | false | "unknown"), mapped by
 * toLowLyingAnswer(). Presentation uses the signed string table. Do not present
 * these screens as a live official feed.
 */
import { FLASH_FLOOD_STUB, DISTANT_TSUNAMI_STUB } from "./stubs";
import { t } from "../i18n/en";
import type { DecisionView, LowLyingState } from "./types";

/** Sample distant-arrival window used only by the stub (about 4 hours). */
export const DISTANT_WINDOW_MINUTES = 240;

/** Map the UI input to the likely Situation.lowLyingAnswer field. Unknown is omitted. */
export function toLowLyingAnswer(state: LowLyingState): "yes" | "no" | undefined {
  if (state === true) return "yes";
  if (state === false) return "no";
  return undefined;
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

/** Build the flash-flood decision view from the lowLying caller input. */
export function flashFloodDecision(opts?: {
  practice?: boolean;
  lowLying?: LowLyingState;
  dismissFloodAsk?: boolean;
}): DecisionView {
  const lowLying: LowLyingState = opts?.lowLying ?? "unknown";
  const practice = Boolean(opts?.practice);
  const ask = lowLying === "unknown" && !opts?.dismissFloodAsk;
  const safer = lowLying === "unknown" || lowLying === true;
  const q = new URLSearchParams();
  if (practice) q.set("practice", "1");
  const view: DecisionView = {
    level: safer ? "go-now" : "stay",
    practice,
    kicker: t("floodKicker"),
    headline: safer ? t("goNow") : t("floodNotLowLyingHeadline"),
    subline: safer ? t("floodGoNowSub") : t("floodNotLowLyingAdvice"),
    placeName: t("placeSeaside"),
    inZone: safer,
    inZoneText: safer ? t("floodLowLyingArea") : t("floodNotLowLyingArea"),
    rows: [
      {
        tone: "why",
        icon: "info",
        label: t("why"),
        paragraphs: [
          safer
            ? lowLying === true
              ? t("floodLowLyingAdvice")
              : t("floodUnknownAdvice")
            : t("floodNotLowLyingAdvice"),
          FLASH_FLOOD_STUB,
        ],
      },
    ],
    source: floodSource(),
    hazard: "flood",
    lowLying,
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
export function distantTsunamiDecision(opts?: { practice?: boolean; timeWindowMinutes?: number }): DecisionView {
  const practice = Boolean(opts?.practice);
  const minutes = opts?.timeWindowMinutes ?? DISTANT_WINDOW_MINUTES;
  const hours = Math.max(1, Math.round(minutes / 60));
  return {
    level: "go-now",
    practice,
    kicker: t("copyTsunamiWarning"),
    headline: t("goNow"),
    subline: t("floodGoNowSub"),
    placeName: t("placeSeaside"),
    inZone: true,
    inZoneText: t("inZone"),
    arrivalWindowText: `${t("distantArrivalPrefix")}${hours} ${hours === 1 ? t("hr") : t("hours")}${t("distantArrivalSuffix")}`,
    rows: [
      {
        tone: "why",
        icon: "info",
        label: t("why"),
        paragraphs: [t("distantGoNowAdvice"), DISTANT_TSUNAMI_STUB],
      },
    ],
    source: tsunamiSource(),
    hazard: "tsunami",
  };
}
