import { esc } from "../ui/html";
import { backHeader, phoneShell, type FrameOpts } from "./shell";
import {
  detectUnitsFromLocale,
  deviceLocales,
  readUnitsPreference,
  unitsLabel,
  type UnitsPreference,
} from "../nav/units";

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
  return phoneShell({
    frame,
    top: backHeader(backHref, frame),
    body: `<div class="body"><h1 class="h-status page-title-tight">Settings</h1><fieldset class="settings-units" data-settings-units><legend>Distance units</legend>${rows}</fieldset></div>`,
  });
}
