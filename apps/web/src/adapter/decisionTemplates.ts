import { t } from "../i18n/en";
import type { DecisionView, ScenarioId } from "./types";

const KIT = [
  { label: t("copyMedications") },
  { label: t("copyPhoneAndCharger") },
  { label: t("copyIdsAndCash") },
  { label: t("copyPetsAndLeashes") },
  { label: t("copyRadioOrFlashlight") },
];

const EMPTY_SOURCE = {
  agency: t("officialAlertGeneric").replace(/:$/, "."),
  issuedText: t("lastUpdateUnknown"),
  hazardText: "",
  officialUrl: "https://www.tsunami.gov/",
  officialLabel: t("copyViewOfficialAlertOnTsunamiGov"),
};

/**
 * Region-neutral decision view templates for `createCoreAdapter`. All place
 * names, alert text, routes, and issue times are filled in from the loaded pack
 * and parsed CAP alerts.
 */
export function decisionTemplate(level: Exclude<ScenarioId, "flash-flood" | "distant" | "safe">): DecisionView {
  switch (level) {
    case "go":
      return {
        level: "go",
        practice: false,
        kicker: t("copyTsunamiWarning"),
        headline: t("go"),
        placeName: "",
        inZone: true,
        inZoneText: t("inZone"),
        rows: [
          {
            tone: "pack",
            icon: "download",
            label: t("copyWhatToTake"),
            paragraphs: ["You have about an hour, so pack a short kit, then leave for high ground."],
            checklist: KIT.map((item) => ({ ...item })),
          },
          {
            tone: "people",
            icon: "people",
            label: t("copyWhoToBring"),
            paragraphs: [],
          },
        ],
        source: { ...EMPTY_SOURCE },
      };
    case "go-now":
      return {
        level: "go-now",
        practice: false,
        kicker: t("copyTsunamiWarning"),
        headline: t("goNow"),
        placeName: "",
        inZone: true,
        inZoneText: t("inZone"),
        rows: [
          {
            tone: "people",
            icon: "people",
            label: t("copyGrabFamilyAndFriends"),
            sublabel: t("copyDonTPackLeaveNow"),
            paragraphs: [],
          },
          {
            tone: "why",
            icon: "info",
            label: t("copyWhyThisDecision"),
            paragraphs: [],
          },
        ],
        source: { ...EMPTY_SOURCE },
      };
    case "stay":
      return {
        level: "stay",
        practice: false,
        kicker: t("copyTsunamiAdvisory"),
        headline: t("stay"),
        subline: t("copyStayAwayFromTheBeach"),
        placeName: "",
        inZone: true,
        inZoneText: t("inZone"),
        rows: [
          {
            tone: "why",
            icon: "info",
            label: t("copyWhyThisAdvisory"),
            paragraphs: [],
          },
          {
            tone: "pack",
            icon: "download",
            label: t("copyWhatToTakeIfYouLeave"),
            checklist: KIT.map((item) => ({ ...item })),
          },
        ],
        source: { ...EMPTY_SOURCE },
      };
    case "no-data":
      return {
        level: "no-data",
        practice: false,
        kicker: "",
        headline: t("copyWeDonTHaveEnoughData"),
        placeName: "",
        inZone: false,
        inZoneText: "",
        rows: [
          {
            tone: "why",
            icon: "info",
            label: t("why"),
            paragraphs: [t("copyEvacupCouldNotMakeAStay")],
          },
        ],
        source: { ...EMPTY_SOURCE },
      };
  }
}
