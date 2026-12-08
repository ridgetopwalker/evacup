/**
 * Distance units (Sean 2026-12-04 12:41 PT via Designer).
 * Automatic (default): feet/miles for the regions in IMPERIAL_REGIONS, metres/km elsewhere.
 * Device locale region first (offline). A country from the current position may refine
 * it later, but only on-device and never via a network lookup.
 * The choice is stored on the device only.
 */
export type DistanceUnits = "imperial" | "metric";
export type UnitsPreference = "automatic" | DistanceUnits;

export const UNITS_KEY = "evacup.settings.distanceUnits.v1";

/** UK (GB) is PROPOSED for road distances. Keep this the one table to change. */
export const IMPERIAL_REGIONS: readonly string[] = ["US", "LR", "MM", "GB"];

/**
 * The two-letter country code of a locale tag such as "en-US", uppercased. A tag without a
 * region ("en") is expanded to its most likely region first. Returns undefined when none can be found.
 */
export function regionFromLocale(locale: string | undefined): string | undefined {
  if (!locale) return undefined;
  try {
    const loc = new Intl.Locale(locale);
    const region = loc.region ?? loc.maximize().region;
    return region ? region.toUpperCase() : undefined;
  } catch {
    const m = /[-_]([A-Za-z]{2})\b/.exec(locale);
    return m ? m[1].toUpperCase() : undefined;
  }
}

/**
 * Pick units from the first locale that yields a region: imperial for regions in
 * IMPERIAL_REGIONS, metric otherwise. With no usable locale the result is metric.
 */
export function detectUnitsFromLocale(locales: readonly string[]): { units: DistanceUnits; region?: string } {
  for (const locale of locales) {
    const region = regionFromLocale(locale);
    if (region) return { units: IMPERIAL_REGIONS.includes(region) ? "imperial" : "metric", region };
  }
  return { units: "metric" };
}

/** The device's language tags, preferred list first, then the single `navigator.language`; empty outside a browser. */
export function deviceLocales(): string[] {
  if (typeof navigator === "undefined") return [];
  const list = Array.isArray(navigator.languages) ? [...navigator.languages] : [];
  if (navigator.language) list.push(navigator.language);
  return list;
}

/** The saved choice, or "automatic" when nothing is saved or storage is blocked. */
export function readUnitsPreference(storage?: Pick<Storage, "getItem">): UnitsPreference {
  try {
    const raw = (storage ?? globalThis.localStorage).getItem(UNITS_KEY);
    if (raw === "imperial" || raw === "metric" || raw === "automatic") return raw;
  } catch {
    // Restricted storage: fall back to Automatic.
  }
  return "automatic";
}

/** Save the choice. A storage error is ignored, so the choice then lasts only until reload. */
export function writeUnitsPreference(pref: UnitsPreference, storage?: Pick<Storage, "setItem">): void {
  try {
    (storage ?? globalThis.localStorage).setItem(UNITS_KEY, pref);
  } catch {
    // Ignore: the choice simply won't persist.
  }
}

/** The units to display: an explicit choice wins; "automatic" is worked out from the device locales. */
export function resolveUnits(pref: UnitsPreference, locales: readonly string[] = deviceLocales()): DistanceUnits {
  if (pref === "imperial" || pref === "metric") return pref;
  return detectUnitsFromLocale(locales).units;
}

/** Settings label for a unit system (English text kept in this file, not in the i18n table). */
export function unitsLabel(units: DistanceUnits): string {
  return units === "imperial" ? "Feet and miles" : "Metres and km";
}
