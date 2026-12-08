import { esc } from "../ui/html";
import { t } from "../i18n/en";
import type { ScenarioId } from "../adapter/types";
import { rowHtml } from "../ui/rows";
import { phoneShell, type FrameOpts } from "../screens/shell";
import {
  detectUnitsFromLocale,
  deviceLocales,
  readUnitsPreference,
  unitsLabel,
  type UnitsPreference,
} from "../nav/units";
import { chromeBarsHtml, scenarioQuery } from "./shellChrome";
import { withTabChrome } from "./homeTabs";
import { tabsCopy } from "./tabsCopy";
import { licenceCopy } from "../screens/licences";
import type { AlertState } from "./alertState";

/**
 * Radio buttons for the distance units setting. The "Automatic" label also names the units
 * that would be used, worked out from the device locale. `name` keeps radio groups apart
 * when the control appears on both the More and Details screens.
 */
export function unitsOptionsHtml(name = "distance-units"): string {
  const pref: UnitsPreference = readUnitsPreference();
  const detected = detectUnitsFromLocale(deviceLocales()).units;
  const options: Array<{ id: UnitsPreference; label: string }> = [
    { id: "automatic", label: `Automatic · ${unitsLabel(detected)}` },
    { id: "imperial", label: "Feet and miles" },
    { id: "metric", label: "Metres and km" },
  ];
  return options
    .map(
      (o) =>
        `<label class="settings-option"><input type="radio" name="${name}" value="${o.id}" data-units-option="${o.id}"${
          pref === o.id ? " checked" : ""
        } /><span>${esc(o.label)}</span></label>`,
    )
    .join("");
}

// `showSwitch` is true only in builds that allow hiding the test-build notice; every other
// build shows just the notice text, with no switch.
/** More tab: test-build notice switch (private-test flag), Distance units, Offline maps, Layers, About. */
export function moreTabScreen(
  frame: FrameOpts,
  o: { alert: AlertState; scenario: ScenarioId; practice: boolean; showSwitch: boolean; switchOn: boolean },
): string {
  const notice = o.showSwitch
    ? `<div class="more-notice" data-notice-row><div class="more-notice-row"><span class="more-notice-label" id="notice-label">${esc(
        tabsCopy.showTestNotice,
      )}</span><button type="button" class="toggle notice-toggle${o.switchOn ? "" : " off"}" role="switch" aria-checked="${
        o.switchOn
      }" aria-labelledby="notice-label" data-notice-toggle><span class="toggle-word" aria-hidden="true">${
        o.switchOn ? "ON" : "OFF"
      }</span></button></div><p class="more-notice-text" data-notice-text>${esc(tabsCopy.testNoticeText)}</p></div>`
    : `<div class="more-notice" data-notice-row><p class="more-notice-text" data-notice-text>${esc(tabsCopy.testNoticeText)}</p></div>`;
  const html = phoneShell({
    frame,
    top: `<header class="header"><h1 class="page-title more-title">${esc(tabsCopy.tabMore)}</h1></header>`,
    body: `<div class="body more-body">${notice}<fieldset class="settings-units more-units" data-settings-units><legend>Distance units</legend>${unitsOptionsHtml(
      "distance-units-more",
    )}</fieldset><div class="acc-stack more-links">${rowHtml({
      tone: "maps",
      icon: "download",
      label: t("offlineMaps"),
      href: `#/maps${scenarioQuery(o.scenario, o.practice)}`,
    })}${rowHtml({
      tone: "zone",
      icon: "pin",
      label: tabsCopy.layers,
      href: `#/layers${scenarioQuery(o.scenario, o.practice)}`,
    })}${rowHtml({
      tone: "source",
      icon: "info",
      label: t("aboutTitle"),
      href: `#/about${scenarioQuery(o.scenario, o.practice, { from: "more" })}`,
    })}${rowHtml({
      tone: "source",
      icon: "info",
      label: licenceCopy.rowLabel,
      href: `#/licences${scenarioQuery(o.scenario, o.practice, { from: "more" })}`,
    })}</div><div class="spacer"></div></div>`,
  });
  return withTabChrome(html, chromeBarsHtml("more", o.alert, o.scenario, o.practice));
}
