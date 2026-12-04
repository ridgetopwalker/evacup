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

export function detectUnitsFromLocale(locales: readonly string[]): { units: DistanceUnits; region?: string } {
  for (const locale of locales) {
    const region = regionFromLocale(locale);
    if (region) return { units: IMPERIAL_REGIONS.includes(region) ? "imperial" : "metric", region };
  }
  return { units: "metric" };
}

export function deviceLocales(): string[] {
  if (typeof navigator === "undefined") return [];
  const list = Array.isArray(navigator.languages) ? [...navigator.languages] : [];
  if (navigator.language) list.push(navigator.language);
  return list;
}

export function readUnitsPreference(storage?: Pick<Storage, "getItem">): UnitsPreference {
  try {
    const raw = (storage ?? globalThis.localStorage).getItem(UNITS_KEY);
    if (raw === "imperial" || raw === "metric" || raw === "automatic") return raw;
  } catch {
    // Restricted storage: fall back to Automatic.
  }
  return "automatic";
}

export function writeUnitsPreference(pref: UnitsPreference, storage?: Pick<Storage, "setItem">): void {
  try {
    (storage ?? globalThis.localStorage).setItem(UNITS_KEY, pref);
  } catch {
    // Ignore: the choice simply won't persist.
  }
}

export function resolveUnits(pref: UnitsPreference, locales: readonly string[] = deviceLocales()): DistanceUnits {
  if (pref === "imperial" || pref === "metric") return pref;
  return detectUnitsFromLocale(locales).units;
}

export function unitsLabel(units: DistanceUnits): string {
  return units === "imperial" ? "Feet and miles" : "Metres and km";
}
