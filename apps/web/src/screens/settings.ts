import { t } from "../i18n/en";
import { esc } from "../ui/html";
import { rowHtml } from "../ui/rows";
import { backHeader, phoneShell, type FrameOpts } from "./shell";
import {
  detectUnitsFromLocale,
  deviceLocales,
  readUnitsPreference,
  unitsLabel,
  type UnitsPreference,
} from "../nav/units";

/**
 * Show the saved unit policy and preview the locale-derived units for Automatic.
 * The choice stays distinct from the units it currently resolves to.
 */
export function settingsScreen(frame: FrameOpts, backHref = "#/nav"): string {
  const pref: UnitsPreference = readUnitsPreference();
  const detected = detectUnitsFromLocale(deviceLocales()).units;
  const options: Array<{ id: UnitsPreference; label: string }> = [
    { id: "automatic", label: `Automatic · ${unitsLabel(detected)}` },
    { id: "imperial", label: "Feet and miles" },
    { id: "metric", label: "Metres and km" },
  ];
  const rows = options
    .map(
      (o) =>
        `<label class="settings-option"><input type="radio" name="distance-units" value="${o.id}" data-units-option="${o.id}"${
          pref === o.id ? " checked" : ""
        } /><span>${esc(o.label)}</span></label>`,
    )
    .join("");
  const areasRow = rowHtml({
    tone: "maps",
    icon: "download",
    label: t("area.downloads.title"),
    href: "#/areas?from=settings",
  });
  return phoneShell({
    frame,
    top: backHeader(backHref, frame),
    body: `<div class="body"><h1 class="h-status page-title-tight">Settings</h1><fieldset class="settings-units" data-settings-units><legend>Distance units</legend>${rows}</fieldset><div class="acc-stack settings-links" data-settings-areas>${areasRow}</div></div>`,
  });
}
