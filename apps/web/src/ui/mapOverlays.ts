import type { WeatherView } from "../adapter/types";
import { aboutHref, type CreditFlags } from "../router";
import { MAP_LAYERS, layerDef, type LayerVisibility } from "../map/layers";
import { t } from "../i18n/en";
import { esc } from "./html";

/** Layer toggle panel for the nav map. Must-keep (S) layers render as locked, disabled switches. */
export function layerToggleHtml(visibility: LayerVisibility): string {
  const rows = MAP_LAYERS.map((layer) => {
    const on = layer.locked ? true : visibility[layer.id];
    if (layer.locked) {
      return `<li class="layer-row locked" data-layer="${layer.id}" data-locked="1"><span class="layer-name">${esc(
        layer.label,
      )}</span><span class="layer-lock">${esc(t("layerLocked"))}</span></li>`;
    }
    return `<li class="layer-row" data-layer="${layer.id}"><span class="layer-name">${esc(
      layer.label,
    )}</span><button class="toggle${on ? "" : " off"}" type="button" role="switch" aria-checked="${on}" aria-label="${esc(
      layer.label,
    )}, ${on ? "shown" : "hidden"}" data-layer-toggle="${layer.id}"></button></li>`;
  }).join("");
  return `<details class="layer-panel" data-layer-panel><summary>${esc(t("layers"))}</summary><ul class="layer-list">${rows}</ul><p class="layer-note">${esc(
    t("layerSafetyNote"),
  )}</p></details>`;
}

/** Update the toggle buttons in place after a change (keeps the panel open). */
export function syncLayerToggles(root: ParentNode, visibility: LayerVisibility): void {
  root.querySelectorAll<HTMLButtonElement>("[data-layer-toggle]").forEach((btn) => {
    const id = btn.dataset.layerToggle as keyof LayerVisibility;
    const def = layerDef(id);
    const on = def.locked ? true : visibility[id];
    btn.setAttribute("aria-checked", String(on));
    btn.setAttribute("aria-label", `${def.label}, ${on ? "shown" : "hidden"}`);
    btn.classList.toggle("off", !on);
  });
}

/** NWS weather strip, evacuation-relevant only. STUB until the T6 snapshot exists. */
export function weatherStripHtml(w: WeatherView): string {
  const hours = w.hours
    .map(
      (h) =>
        `<li class="wx-hour"><span class="wx-label">${esc(h.label)}</span><span class="wx-temp">${esc(
          String(h.tempF),
        )}°</span><span class="wx-wind">${esc(h.wind)}</span><span class="wx-sum">${esc(h.summary)}</span></li>`,
    )
    .join("");
  const alerts = w.alerts.map((a) => `<span class="wx-alert">${esc(a)}</span>`).join("");
  const stub = w.stub ? `<span class="wx-stub" data-stub="weather">${esc(t("weatherStub"))}</span>` : "";
  return `<section class="wx-strip" data-weather aria-label="${esc(t("weatherTitle"))}"><button class="nav-collapse wx-collapse" type="button" data-collapse-weather aria-expanded="true" aria-label="${esc(t("collapseWeather"))}">▾</button><div class="wx-head"><strong>${esc(
    t("weatherTitle"),
  )}</strong><span class="wx-scope">${esc(t("weatherEvacOnly"))}</span>${alerts}<span class="wx-asof">${esc(
    t("weatherAsOf"),
  )} ${esc(w.asOfText)}${w.stale ? ` · ${esc(t("weatherCached"))}` : ""}</span>${stub}</div><ul class="wx-hours">${hours}</ul></section>`;
}

/** Small on-map OSM attribution (OSMF guideline + Sean 2026-12-04 09:30).
 * Visible, unobtrusive mark; tapping it opens About (full ODbL text, offline).
 * The control meets a 44px tap target. USGS, DOGAMI and other credits live on About only.
 */
export function mapCreditHtml(from: "nav" = "nav", extras?: CreditFlags, mapAttribution?: string): string {
  const mark = (mapAttribution ?? "").trim();
  if (!mark) return "";
  const aria = t("aboutOsmAria").includes("OpenStreetMap") && /openstreetmap/i.test(mark)
    ? t("aboutOsmAria")
    : `${mark}. Open About for data licences and credits.`;
  return `<a class="map-osm-attr" data-map-credit href="${esc(aboutHref(from, extras))}" aria-label="${esc(aria)}">${esc(mark)}</a>`;
}
