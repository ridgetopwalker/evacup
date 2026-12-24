import { autoAddedOfficialPoints } from "../adapter/officialPointHazard";
import {
  createPackReader,
  haversineDistance,
  type LngLat,
  type PackManifest,
  type PackSignatureVerifier,
} from "@evacup/core";
import { t } from "../i18n/en";
import { isOutsidePackBounds, type Bounds } from "../nav/navNotices";
import { formatDistance } from "../nav/navProgress";
import { readUnitsPreference, resolveUnits, type DistanceUnits } from "../nav/units";
import type { AreaDownloads } from "../offline/areaDownloads";
import { esc } from "../ui/html";

/**
 * Straight-line distance threshold (metres) from the user's current fix to the
 * nearest assembly point across all downloaded areas, beyond which the
 * non-blocking "outside your downloaded areas" banner is shown.
 *
 * PROPOSED (product call for Sean; Lawyer will check before public release).
 * 10,000 m (~6.2 mi) stays clear of false positives within a downloaded coastal
 * town (typical width 2-5 km; 20 min walk at 1.1 m/s is ~1.3 km) while alerting
 * travelers who have driven away from their downloaded areas.
 */
export const FAR_FROM_ASSEMBLY_AREA_M = 10_000;

/** Session-only dismissal key. Stored strictly in sessionStorage, NEVER localStorage. */
export const FAR_FROM_DISMISSED_KEY = "evacup.area.farFromDismissed.v1";

export interface DownloadedAreaLocationInfo {
  readonly areaId: string;
  readonly name: string;
  readonly bounds?: Bounds;
  readonly assemblyPoints: readonly LngLat[];
}

export type FarFromBannerEvaluation =
  | { readonly show: false }
  | {
      readonly show: true;
      readonly variant: "default" | "offline";
      readonly distanceM: number;
      readonly formattedDistance: string;
    }
  | {
      readonly show: true;
      readonly variant: "near-other";
      readonly nearAreaId: string;
      readonly nearAreaName: string;
      readonly distanceM: number;
      readonly formattedDistance: string;
    };

function getSessionStorage(
  storage?: Pick<Storage, "getItem" | "setItem" | "removeItem">,
): Pick<Storage, "getItem" | "setItem" | "removeItem"> | null {
  if (storage) return storage;
  try {
    return globalThis.sessionStorage ?? null;
  } catch {
    return null;
  }
}

export function isFarFromBannerDismissed(
  storage?: Pick<Storage, "getItem" | "setItem" | "removeItem">,
): boolean {
  try {
    return getSessionStorage(storage)?.getItem(FAR_FROM_DISMISSED_KEY) === "1";
  } catch {
    return false;
  }
}

/** Hide the far-from banner for this session only (sessionStorage; never localStorage). */
export function dismissFarFromBanner(
  storage?: Pick<Storage, "getItem" | "setItem" | "removeItem">,
): void {
  try {
    getSessionStorage(storage)?.setItem(FAR_FROM_DISMISSED_KEY, "1");
  } catch {
    // Session storage is optional in restricted environments.
  }
}

export function resetFarFromBannerDismissal(
  storage?: Pick<Storage, "getItem" | "setItem" | "removeItem">,
): void {
  try {
    getSessionStorage(storage)?.removeItem(FAR_FROM_DISMISSED_KEY);
  } catch {
    // Session storage is optional.
  }
}

function minDistanceToAssemblyPoints(fix: LngLat, points: readonly LngLat[]): number {
  let best = Number.POSITIVE_INFINITY;
  for (const pt of points) {
    const d = haversineDistance(fix, pt);
    if (d < best) best = d;
  }
  return best;
}

export interface EvaluateFarFromBannerInput {
  readonly fix: { readonly lat: number; readonly lon: number } | undefined;
  readonly activeAreaId?: string;
  readonly activeAreaBounds?: Bounds;
  readonly downloadedAreas: readonly DownloadedAreaLocationInfo[];
  readonly online?: boolean;
  readonly thresholdM?: number;
  readonly units?: DistanceUnits;
  readonly session?: Pick<Storage, "getItem" | "setItem" | "removeItem">;
}

/**
 * Pure on-device evaluation for the far-from-assembly-areas banner.
 * Measures straight-line distance from the user's fix to the nearest assembly
 * point across DOWNLOADED areas only (never non-downloaded catalog areas).
 * Near-other and outside-active decisions use area coverage (bounds) only.
 */
export function evaluateFarFromBanner(input: EvaluateFarFromBannerInput): FarFromBannerEvaluation {
  const { fix, activeAreaId, downloadedAreas } = input;
  if (!fix || !Number.isFinite(fix.lat) || !Number.isFinite(fix.lon)) {
    return { show: false };
  }
  if (downloadedAreas.length === 0) {
    return { show: false };
  }
  if (isFarFromBannerDismissed(input.session)) {
    return { show: false };
  }

  const thresholdM = input.thresholdM ?? FAR_FROM_ASSEMBLY_AREA_M;
  const units = input.units ?? resolveUnits(readUnitsPreference());
  const online = input.online ?? (typeof navigator === "undefined" ? true : navigator.onLine !== false);
  const point: LngLat = [fix.lon, fix.lat];

  let nearestOverallM = Number.POSITIVE_INFINITY;
  let activeDownloaded: DownloadedAreaLocationInfo | undefined;

  const otherMatches: Array<{ area: DownloadedAreaLocationInfo; distanceM: number }> = [];

  for (const area of downloadedAreas) {
    const distM = minDistanceToAssemblyPoints(point, area.assemblyPoints);
    if (distM < nearestOverallM) {
      nearestOverallM = distM;
    }
    const inBounds = area.bounds ? !isOutsidePackBounds(fix.lat, fix.lon, area.bounds) : false;
    if (activeAreaId && area.areaId === activeAreaId) {
      activeDownloaded = area;
    } else if (inBounds) {
      otherMatches.push({ area, distanceM: distM });
    }
  }

  const activeBounds = activeDownloaded?.bounds ?? input.activeAreaBounds;
  const inActiveCoverage = Boolean(activeBounds && !isOutsidePackBounds(fix.lat, fix.lon, activeBounds));
  const outsideActive = Boolean(activeAreaId && activeBounds && !inActiveCoverage);
  if (outsideActive && otherMatches.length > 0) {
    otherMatches.sort(
      (a, b) =>
        a.distanceM - b.distanceM ||
        (a.area.areaId < b.area.areaId ? -1 : a.area.areaId > b.area.areaId ? 1 : 0),
    );
    const bestOther = otherMatches[0]!;
    const distForDisplay = Number.isFinite(bestOther.distanceM) ? bestOther.distanceM : nearestOverallM;
    return {
      show: true,
      variant: "near-other",
      nearAreaId: bestOther.area.areaId,
      nearAreaName: bestOther.area.name,
      distanceM: distForDisplay,
      formattedDistance: Number.isFinite(distForDisplay) ? formatDistance(Math.max(distForDisplay, 1), units) : "",
    };
  }

  if (!activeDownloaded && inActiveCoverage) {
    return { show: false };
  }

  if (Number.isFinite(nearestOverallM) && nearestOverallM > thresholdM) {
    return {
      show: true,
      variant: online ? "default" : "offline",
      distanceM: nearestOverallM,
      formattedDistance: formatDistance(Math.max(nearestOverallM, 1), units),
    };
  }

  return { show: false };
}

/**
 * Render the non-blocking far-from-assembly-areas banner.
 * - Never `role="alertdialog"` or `role="dialog"`, never a modal, never blocks GO NOW or directions.
 * - Always includes the privacy line and the official-instructions line in every variant.
 */
export function farFromBannerHtml(state: FarFromBannerEvaluation): string {
  if (!state.show) return "";

  const privacyLine = t("area.farFromAssemblyPoint.privacy");
  const officialLine = t("area.farFromAssemblyPoint.official");
  const notNowLabel = t("area.farFromAssemblyPoint.notNow");

  if (state.variant === "near-other") {
    const nearLine = t("area.farFromAssemblyPoint.nearOther", { areaName: state.nearAreaName });
    const switchLabel = t("area.farFromAssemblyPoint.switchTo", { areaName: state.nearAreaName });
    return `<section class="area-far-banner" data-far-from-banner data-far-variant="near-other" aria-label="${esc(
      nearLine,
    )}"><p class="area-far-title" data-far-title><strong>${esc(
      nearLine,
    )}</strong></p><p class="area-far-privacy" data-far-privacy>${esc(
      privacyLine,
    )}</p><p class="area-far-official" data-far-official>${esc(
      officialLine,
    )}</p><div class="area-far-actions"><button type="button" class="area-button area-primary" data-far-action="switch" data-far-area-id="${esc(
      state.nearAreaId,
    )}">${esc(switchLabel)}</button><button type="button" class="area-button" data-far-action="dismiss">${esc(
      notNowLabel,
    )}</button></div></section>`;
  }

  const title = t("area.farFromAssemblyPoint.title");
  const body =
    state.variant === "offline"
      ? t("area.farFromAssemblyPoint.bodyOffline", { d: state.formattedDistance })
      : t("area.farFromAssemblyPoint.body", { d: state.formattedDistance });
  const downloadBtn =
    state.variant === "offline"
      ? ""
      : `<a class="area-button area-primary" href="#/areas?from=home" data-far-action="download">${esc(
          t("area.farFromAssemblyPoint.downloadArea"),
        )}</a>`;

  return `<section class="area-far-banner" data-far-from-banner data-far-variant="${esc(
    state.variant,
  )}" aria-label="${esc(title)}"><p class="area-far-title" data-far-title><strong>${esc(
    title,
  )}</strong></p><p class="area-far-body" data-far-body>${esc(
    body,
  )}</p><p class="area-far-privacy" data-far-privacy>${esc(
    privacyLine,
  )}</p><p class="area-far-official" data-far-official>${esc(
    officialLine,
  )}</p><div class="area-far-actions">${downloadBtn}<button type="button" class="area-button" data-far-action="dismiss">${esc(
    notNowLabel,
  )}</button></div></section>`;
}

/**
 * Load assembly-point coordinates for every currently downloaded area from A3 Cache Storage
 * through `createPackReader(..., { verifySignature, allowUnsigned: false })`.
 * Runs completely on device with zero network requests.
 */
export async function loadDownloadedAssemblyPoints(
  downloads: Pick<AreaDownloads, "list" | "packSource">,
  verifySignature: PackSignatureVerifier,
  boundsByAreaId?: ReadonlyMap<string, Bounds>,
  verifyHybrid?: (payload: Uint8Array, manifest: PackManifest) => Promise<boolean>,
): Promise<DownloadedAreaLocationInfo[]> {
  const entries = await downloads.list();
  const out: DownloadedAreaLocationInfo[] = [];

  for (const entry of entries) {
    const source = downloads.packSource(entry.areaId);
    if (!source) continue;
    try {
      const reader = createPackReader(source, { verifySignature, verifyHybrid, allowUnsigned: false });
      const manifest = await reader.readManifest();
      // Same official-point rule as the map and routing: a point deep inside the tsunami hazard
      // is not auto-added, so it must not count as a nearby assembly area here either.
      const zones = await reader.loadZones();
      const safePoints = autoAddedOfficialPoints(await reader.loadSafePoints(), zones.zones);
      const assemblyPoints = safePoints
        .filter((p) => p.kind !== "ves")
        .map((p) => p.coordinates);
      out.push({
        areaId: entry.areaId,
        name: entry.name,
        bounds: boundsByAreaId?.get(entry.areaId) ?? manifest.bounds,
        assemblyPoints,
      });
    } catch {
      // Skip any unreadable or unverified cache entry; never trust unverified pack data.
    }
  }
  return out;
}
