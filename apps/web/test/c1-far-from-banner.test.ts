import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMockAdapter } from "../src/adapter/mockAdapter";
import { memoryStore } from "../src/adapter/storage";
import { createApp } from "../src/app";
import {
  dismissFarFromBanner,
  evaluateFarFromBanner,
  FAR_FROM_ASSEMBLY_AREA_M,
  FAR_FROM_DISMISSED_KEY,
  farFromBannerHtml,
  isFarFromBannerDismissed,
  type DownloadedAreaLocationInfo,
} from "../src/area/farFromBanner";
import { writeUnitsPreference } from "../src/nav/units";
import { geoStub } from "./area-geo-stub";
import { seedStoredArea } from "./area-setup";

const SEASIDE_AREA: DownloadedAreaLocationInfo = {
  areaId: "or-111111111111",
  name: "Seaside",
  bounds: [-123.97, 45.96, -123.86, 46.06],
  assemblyPoints: [[-123.9226, 45.9932]],
};

const CANNON_BEACH_AREA: DownloadedAreaLocationInfo = {
  areaId: "or-222222222222",
  name: "Cannon Beach – Arch Cape",
  bounds: [-124.0, 45.79, -123.92, 45.92],
  assemblyPoints: [[-123.9615, 45.8918]],
};

const OFFICIAL_INSTRUCTION_LINE =
  "If you feel strong or long shaking or get an official warning, go to high ground or inland now. Follow official instructions.";
const PRIVACY_LINE = "EvacUp checks this on your device. Your location isn't sent anywhere.";

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  document.body.innerHTML = "";
});

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
  sessionStorage.clear();
  document.body.innerHTML = "";
});

describe("C1 far-from-assembly-areas banner (P0)", () => {
  it("exports named constant FAR_FROM_ASSEMBLY_AREA_M in metres and formats {d} in imperial and metric", () => {
    expect(FAR_FROM_ASSEMBLY_AREA_M).toBe(10_000);

    // Astoria (~22 km / ~14 mi north of Seaside assembly point)
    const farFix = { lat: 46.1879, lon: -123.8313 };

    const imperial = evaluateFarFromBanner({
      fix: farFix,
      activeAreaId: SEASIDE_AREA.areaId,
      downloadedAreas: [SEASIDE_AREA],
      online: true,
      units: "imperial",
    });
    expect(imperial.show).toBe(true);
    if (!imperial.show || imperial.variant !== "default") throw new Error("expected default variant");
    expect(imperial.formattedDistance).toBe("14 mi");

    const metric = evaluateFarFromBanner({
      fix: farFix,
      activeAreaId: SEASIDE_AREA.areaId,
      downloadedAreas: [SEASIDE_AREA],
      online: true,
      units: "metric",
    });
    expect(metric.show).toBe(true);
    if (!metric.show || metric.variant !== "default") throw new Error("expected default variant");
    expect(metric.formattedDistance).toBe("23 km");

    const html = farFromBannerHtml(imperial);
    const el = document.createElement("div");
    el.innerHTML = html;
    const banner = el.querySelector("[data-far-from-banner]")!;
    expect(banner.getAttribute("role")).not.toBe("dialog");
    expect(banner.getAttribute("role")).not.toBe("alertdialog");
    expect(banner.querySelector("[data-far-title]")?.textContent).toBe(
      "You may be outside your downloaded areas",
    );
    expect(banner.querySelector("[data-far-body]")?.textContent).toBe(
      "The closest assembly area in your downloaded areas is 14 mi away, straight line. If you're somewhere else now, download the area you're in.",
    );
    expect(banner.querySelector("[data-far-privacy]")?.textContent).toBe(PRIVACY_LINE);
    expect(banner.querySelector("[data-far-official]")?.textContent).toBe(OFFICIAL_INSTRUCTION_LINE);
    expect(banner.querySelector('[data-far-action="download"]')?.textContent).toBe("Download an area");
    expect(banner.querySelector('[data-far-action="dismiss"]')?.textContent).toBe("Not now");
  });

  it("measures against DOWNLOADED areas only (ignores non-downloaded areas)", () => {
    // User is in Cannon Beach, but only Seaside is downloaded (distance ~11.7 km > 10 km)
    const cannonFix = { lat: 45.8918, lon: -123.9615 };
    const result = evaluateFarFromBanner({
      fix: cannonFix,
      activeAreaId: SEASIDE_AREA.areaId,
      downloadedAreas: [SEASIDE_AREA],
      online: true,
      units: "imperial",
    });
    expect(result.show).toBe(true);
    if (!result.show) throw new Error("expected banner");
    expect(result.variant).toBe("default");
    expect(result.formattedDistance).toBe("7.3 mi");
  });

  it("shows the 'seem to be near' variant with Switch button when a DIFFERENT downloaded area matches", () => {
    const cannonFix = { lat: 45.8918, lon: -123.9615 };
    const result = evaluateFarFromBanner({
      fix: cannonFix,
      activeAreaId: SEASIDE_AREA.areaId,
      downloadedAreas: [SEASIDE_AREA, CANNON_BEACH_AREA],
      online: true,
      units: "imperial",
    });
    expect(result.show).toBe(true);
    if (!result.show || result.variant !== "near-other") throw new Error("expected near-other variant");
    expect(result.nearAreaId).toBe(CANNON_BEACH_AREA.areaId);
    expect(result.nearAreaName).toBe("Cannon Beach – Arch Cape");

    const html = farFromBannerHtml(result);
    const el = document.createElement("div");
    el.innerHTML = html;
    const banner = el.querySelector("[data-far-from-banner]")!;
    expect(banner.querySelector("[data-far-title]")?.textContent).toBe(
      "You seem to be near Cannon Beach – Arch Cape, which is downloaded.",
    );
    expect(banner.querySelector('[data-far-action="switch"]')?.textContent).toBe(
      "Switch to Cannon Beach – Arch Cape",
    );
    expect(banner.querySelector('[data-far-action="dismiss"]')?.textContent).toBe("Not now");
    expect(banner.querySelector('[data-far-action="download"]')).toBeNull();
    expect(banner.querySelector("[data-far-privacy]")?.textContent).toBe(PRIVACY_LINE);
    expect(banner.querySelector("[data-far-official]")?.textContent).toBe(OFFICIAL_INSTRUCTION_LINE);
  });

  it("offline variant replaces the second body sentence, hides 'Download an area', and keeps official instruction line", () => {
    const farFix = { lat: 46.1879, lon: -123.8313 };
    const result = evaluateFarFromBanner({
      fix: farFix,
      activeAreaId: SEASIDE_AREA.areaId,
      downloadedAreas: [SEASIDE_AREA],
      online: false,
      units: "imperial",
    });
    expect(result.show).toBe(true);
    if (!result.show || result.variant !== "offline") throw new Error("expected offline variant");

    const html = farFromBannerHtml(result);
    const el = document.createElement("div");
    el.innerHTML = html;
    const banner = el.querySelector("[data-far-from-banner]")!;
    expect(banner.querySelector("[data-far-body]")?.textContent).toBe(
      "The closest assembly area in your downloaded areas is 14 mi away, straight line. You're offline, so you can't download an area right now.",
    );
    expect(banner.querySelector('[data-far-action="download"]')).toBeNull();
    expect(banner.querySelector('[data-far-action="dismiss"]')?.textContent).toBe("Not now");
    expect(banner.querySelector("[data-far-privacy]")?.textContent).toBe(PRIVACY_LINE);
    expect(banner.querySelector("[data-far-official]")?.textContent).toBe(OFFICIAL_INSTRUCTION_LINE);
  });

  it("'Not now' hides the banner for this session only (sessionStorage, never localStorage) and reappears in a fresh session", () => {
    const farFix = { lat: 46.1879, lon: -123.8313 };
    expect(isFarFromBannerDismissed()).toBe(false);

    dismissFarFromBanner();
    expect(sessionStorage.getItem(FAR_FROM_DISMISSED_KEY)).toBe("1");
    expect(localStorage.getItem(FAR_FROM_DISMISSED_KEY)).toBeNull();

    const suppressed = evaluateFarFromBanner({
      fix: farFix,
      activeAreaId: SEASIDE_AREA.areaId,
      downloadedAreas: [SEASIDE_AREA],
      online: true,
    });
    expect(suppressed.show).toBe(false);

    // Fresh session (empty sessionStorage) -> banner reappears
    sessionStorage.clear();
    const fresh = evaluateFarFromBanner({
      fix: farFix,
      activeAreaId: SEASIDE_AREA.areaId,
      downloadedAreas: [SEASIDE_AREA],
      online: true,
    });
    expect(fresh.show).toBe(true);
  });

  it("never blocks GO NOW or directions clicks on Home (Warning and standby) and handles Switch / Not now", async () => {
    writeUnitsPreference("imperial");
    seedStoredArea("or-111111111111", "Seaside, Oregon");
    // GPS fix in Cannon Beach (~7.2 mi from Seaside, inside Cannon Beach)
    const geo = geoStub("granted", [-123.9615, 45.8918]);

    const onSelectArea = vi.fn();
    const adapter = createMockAdapter(memoryStore());
    const root = document.createElement("div");
    document.body.appendChild(root);
    const app = createApp(root, {
      ...adapter,
      getAreaPack: async () => ({ packId: "or-111111111111", region: "Seaside, Oregon" }),
    }, {
      desktopMinWidth: 10_000,
      onSelectArea,
      getDownloadedAssemblyPoints: () => [SEASIDE_AREA, CANNON_BEACH_AREA],
      isOnline: () => true,
    });

    history.replaceState(null, "", "#/home?scenario=go-now");
    await app.render();
    await vi.waitFor(() => expect(geo.read).toHaveBeenCalled());
    // Re-render once fix is recorded in locationSource
    await app.render();

    const banner = root.querySelector<HTMLElement>("[data-far-from-banner]");
    expect(banner).toBeTruthy();
    expect(banner?.getAttribute("role")).not.toBe("dialog");
    expect(banner?.getAttribute("role")).not.toBe("alertdialog");
    expect(banner?.textContent).toContain(OFFICIAL_INSTRUCTION_LINE);

    // GO NOW button is present, enabled, and receives clicks cleanly without interception
    const goNowBtn = root.querySelector<HTMLAnchorElement>(".btn.go[data-start-nav]")!;
    expect(goNowBtn).toBeTruthy();
    const goNowClicked = vi.fn((e: Event) => e.preventDefault());
    goNowBtn.addEventListener("click", goNowClicked);
    goNowBtn.click();
    expect(goNowClicked).toHaveBeenCalledTimes(1);

    // Switch button invokes onSelectArea
    root.querySelector<HTMLButtonElement>('[data-far-action="switch"]')!.click();
    expect(onSelectArea).toHaveBeenCalledWith(CANNON_BEACH_AREA.areaId);

    // Not now removes banner and sets sessionStorage only
    await app.render();
    root.querySelector<HTMLButtonElement>('[data-far-action="dismiss"]')!.click();
    expect(root.querySelector("[data-far-from-banner]")).toBeNull();
    expect(sessionStorage.getItem(FAR_FROM_DISMISSED_KEY)).toBe("1");
    expect(localStorage.getItem(FAR_FROM_DISMISSED_KEY)).toBeNull();

    app.destroy();
  });

  it("M1: rejecting or slow getDownloadedAssemblyPoints still renders Home with GO NOW, and About/#areas handle errors locally", async () => {
    seedStoredArea("or-111111111111", "Seaside, Oregon");
    const adapter = createMockAdapter(memoryStore());
    const root = document.createElement("div");
    document.body.appendChild(root);

    const app = createApp(root, {
      ...adapter,
      getAreaPack: async () => ({ packId: "or-111111111111", region: "Seaside, Oregon" }),
    }, {
      desktopMinWidth: 10_000,
      getDownloadedAssemblyPoints: async () => {
        throw new Error("storage read failed");
      },
      getDownloadedAreaCredits: async () => {
        throw new Error("credits read failed");
      },
      areaDownloads: {
        list: async () => {
          throw new Error("downloads list failed");
        },
        totalBytes: async () => {
          throw new Error("downloads total failed");
        },
        isDownloaded: async () => false,
        download: vi.fn(),
        remove: vi.fn(),
        cleanup: async () => ({ removedEntries: 0, deletedOrphanCaches: 0, deletedStagingCaches: 0 }),
        packSource: () => undefined,
        storageEstimate: async () => ({}),
      },
    });

    history.replaceState(null, "", "#/home?scenario=go-now");
    await app.render();
    await Promise.resolve();

    expect(root.querySelector('[data-route-state="maps-check-failed"]')).toBeNull();
    expect(root.querySelector(".btn.go[data-start-nav]")).toBeTruthy();
    expect(root.querySelector("[data-far-from-banner]")).toBeNull();

    history.replaceState(null, "", "#/about");
    await app.render();
    expect(root.querySelector('[data-route-state="maps-check-failed"]')).toBeNull();
    expect(root.querySelector(".credits-body")).toBeTruthy();

    history.replaceState(null, "", "#/areas");
    await app.render();
    expect(root.querySelector('[data-route-state="maps-check-failed"]')).toBeNull();
    expect(root.querySelector("[data-downloads-screen]")).toBeTruthy();
    expect(root.querySelector("[data-download-error] p")?.textContent).toBe(
      "Download didn't finish. Nothing was saved.",
    );

    app.destroy();
  });

  it("M2: near-other and outside-active use coverage (bounds) only, never distance threshold, and bundled active pack is not auto-outside", () => {
    expect(FAR_FROM_ASSEMBLY_AREA_M).toBe(10_000);

    // 1. In-coverage of active area (even when overlapping another downloaded area): never shows near-other.
    const overlappingOther: DownloadedAreaLocationInfo = {
      ...CANNON_BEACH_AREA,
      bounds: [-124.0, 45.79, -123.86, 46.06],
    };
    const inActiveRes = evaluateFarFromBanner({
      fix: { lat: 45.9932, lon: -123.9226 },
      activeAreaId: SEASIDE_AREA.areaId,
      downloadedAreas: [SEASIDE_AREA, overlappingOther],
      online: true,
    });
    expect(inActiveRes.show).toBe(false);

    // 2. Out-of-coverage of active area and in-coverage of other (even though < 10 km from Seaside assembly point):
    //    Seaside south bound is 45.96; fix at 45.915 is ~8.8 km from Seaside point (<= 10 km) and inside Cannon Beach bounds (north 45.92).
    const outOfActiveButNearRes = evaluateFarFromBanner({
      fix: { lat: 45.915, lon: -123.95 },
      activeAreaId: SEASIDE_AREA.areaId,
      downloadedAreas: [SEASIDE_AREA, CANNON_BEACH_AREA],
      online: true,
    });
    expect(outOfActiveButNearRes.show).toBe(true);
    if (!outOfActiveButNearRes.show || outOfActiveButNearRes.variant !== "near-other") {
      throw new Error("expected near-other");
    }
    expect(outOfActiveButNearRes.nearAreaId).toBe(CANNON_BEACH_AREA.areaId);

    // 3. Near-but-outside-coverage of another downloaded area:
    //    Fix at 45.935, -123.95 is ~4.9 km from Cannon Beach point (<= 10 km) and outside BOTH bounds (45.92 < 45.935 < 45.96).
    const nearButOutsideRes = evaluateFarFromBanner({
      fix: { lat: 45.935, lon: -123.95 },
      activeAreaId: SEASIDE_AREA.areaId,
      downloadedAreas: [SEASIDE_AREA, CANNON_BEACH_AREA],
      online: true,
    });
    expect(nearButOutsideRes.show).toBe(false);

    // 4. Bundled active pack NOT in downloadedAreas must NOT automatically count as outside.
    const bundledNoBoundsRes = evaluateFarFromBanner({
      fix: { lat: 45.8918, lon: -123.9615 },
      activeAreaId: "bundled-seaside",
      downloadedAreas: [CANNON_BEACH_AREA],
      online: true,
    });
    expect(bundledNoBoundsRes.show).toBe(false);

    // 5. Bundled active pack with activeAreaBounds: inside active bounds -> never shows banner even if downloaded area is far.
    const bundledInsideRes = evaluateFarFromBanner({
      fix: { lat: 45.9932, lon: -123.9226 },
      activeAreaId: "bundled-seaside",
      activeAreaBounds: SEASIDE_AREA.bounds,
      downloadedAreas: [CANNON_BEACH_AREA],
      online: true,
    });
    expect(bundledInsideRes.show).toBe(false);

    // 6. Bundled active pack with activeAreaBounds: outside active bounds and inside downloaded area -> shows near-other.
    const bundledOutsideRes = evaluateFarFromBanner({
      fix: { lat: 45.8918, lon: -123.9615 },
      activeAreaId: "bundled-seaside",
      activeAreaBounds: SEASIDE_AREA.bounds,
      downloadedAreas: [CANNON_BEACH_AREA],
      online: true,
    });
    expect(bundledOutsideRes.show).toBe(true);
    if (!bundledOutsideRes.show || bundledOutsideRes.variant !== "near-other") {
      throw new Error("expected near-other");
    }
    expect(bundledOutsideRes.nearAreaId).toBe(CANNON_BEACH_AREA.areaId);
  });
});
