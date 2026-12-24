// @vitest-environment-options { "url": "https://evacup.test/" }
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchPackCatalog } from "../src/adapter/browserPack";
import { createCoreAdapter } from "../src/adapter/coreAdapter";
import { createMockAdapter } from "../src/adapter/mockAdapter";
import { memoryPackSource } from "../src/adapter/packSource";
import { memoryStore } from "../src/adapter/storage";
import { aboutScreen } from "../src/screens/credits";
import { createApp } from "../src/app";
import { AREA_V2_STORAGE_KEY, matchAreaForFix, writeStoredAreaChoiceV2 } from "../src/area/areaRegistry";
import {
  dismissFarFromBanner,
  evaluateFarFromBanner,
  FAR_FROM_DISMISSED_KEY,
} from "../src/area/farFromBanner";
import { en } from "../src/i18n/en";
import { TEST_BUILD_BANNER_TEXT } from "../src/ui/testBanner";
import { parsePackCatalog } from "../src/adapter/packAssets";
import { seedStoredArea } from "./area-setup";
import { alertFixtures } from "./area-test-pack";

const here = path.dirname(fileURLToPath(import.meta.url));
const srcRoot = path.resolve(here, "../src");
const mockIndexJson = JSON.parse(
  readFileSync(path.join(here, "fixtures/c1/mock-areas-index.json"), "utf8"),
);

const NEW_C1_KEYS = Object.keys(en).filter(
  (k) =>
    k.startsWith("area.downloads.") ||
    k.startsWith("area.delete.") ||
    k.startsWith("area.farFromAssemblyPoint."),
) as Array<keyof typeof en>;

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
  sessionStorage.clear();
  document.body.innerHTML = "";
});

describe("C1 Lawyer verbatim copy guard (2026-12-06)", () => {
  it("matches every Lawyer-cleared string character for character", () => {
    // 1) Download manager
    expect(en["area.downloads.title"]).toBe("Downloaded areas");
    expect(en["area.downloads.row"]).toBe("{areaName} · {size}");
    expect(en["area.downloads.dataFrom"]).toBe("Data from {date}");
    expect(en["area.downloads.inUse"]).toBe("In use");
    expect(en["area.downloads.totalOne"]).toBe("1 area · {total} on this device");
    expect(en["area.downloads.totalMany"]).toBe("{n} areas · {total} on this device");
    expect(en["area.downloads.downloadAnother"]).toBe("Download another area");
    expect(en["area.downloads.progress"]).toBe("Downloading {areaName}… {percent}%");
    expect(en["area.downloads.keepOpen"]).toBe("Keep EvacUp open until this finishes.");
    expect(en["area.downloads.done"]).toBe(
      "{areaName} is downloaded. Maps, points and directions for this area now work without internet. Official alerts still need a connection.",
    );
    expect(en["area.downloads.failed"]).toBe("Download didn't finish. Nothing was saved.");
    expect(en["area.downloads.tryAgain"]).toBe("Try again");
    expect(en["area.downloads.signatureFailed"]).toBe(
      "EvacUp couldn't verify this download, so it didn't use it. Nothing was saved. Try again, or try on a different network.",
    );
    expect(en["area.downloads.notEnoughSpace"]).toBe(
      "Not enough space on this device. {areaName} needs about {size}. Free up space or delete an area you don't need, then try again.",
    );
    expect(en["area.downloads.offline"]).toBe(
      "You're offline. Connect to the internet to download {areaName}.",
    );
    expect(en["area.downloads.connectionLost"]).toBe(
      "Connection lost. Nothing was saved. Try again when you're back online.",
    );

    // 2) Delete
    expect(en["area.delete.action"]).toBe("Delete");
    expect(en["area.delete.confirmTitle"]).toBe("Delete {areaName}?");
    expect(en["area.delete.confirmBody"]).toBe(
      "EvacUp won't have maps, points or directions for this area until you download it again. You'll need internet to do that.",
    );
    expect(en["area.delete.confirmActive"]).toBe("You're using this area now.");
    expect(en["area.delete.confirmOnly"]).toBe("This is your only downloaded area.");
    expect(en["area.delete.cancel"]).toBe("Cancel");
    expect(en["area.delete.directionsActive"]).toBe("Stop directions before deleting this area.");
    expect(en["area.delete.deletedActiveNotice"]).toBe(
      "{areaName} was deleted. Choose an area to keep using EvacUp.",
    );
    expect(en["area.delete.deletedLastNotice"]).toBe(
      "{areaName} was deleted. Download an area to see maps, points and directions.",
    );

    // 3) Far from assembly areas
    expect(en["area.farFromAssemblyPoint.title"]).toBe(
      "You may be outside your downloaded areas",
    );
    expect(en["area.farFromAssemblyPoint.body"]).toBe(
      "The closest assembly area in your downloaded areas is {d} away, straight line. If you're somewhere else now, download the area you're in.",
    );
    expect(en["area.farFromAssemblyPoint.bodyOffline"]).toBe(
      "The closest assembly area in your downloaded areas is {d} away, straight line. You're offline, so you can't download an area right now.",
    );
    expect(en["area.farFromAssemblyPoint.privacy"]).toBe(
      "EvacUp checks this on your device. Your location isn't sent anywhere.",
    );
    expect(en["area.farFromAssemblyPoint.official"]).toBe(
      "If you feel strong or long shaking or get an official warning, go to high ground or inland now. Follow official instructions.",
    );
    expect(en["area.farFromAssemblyPoint.downloadArea"]).toBe("Download an area");
    expect(en["area.farFromAssemblyPoint.notNow"]).toBe("Not now");
    expect(en["area.farFromAssemblyPoint.nearOther"]).toBe(
      "You seem to be near {areaName}, which is downloaded.",
    );
    expect(en["area.farFromAssemblyPoint.switchTo"]).toBe("Switch to {areaName}");
  });

  it("wording guard: no new C1 string uses forbidden terms", () => {
    expect(NEW_C1_KEYS.length).toBeGreaterThanOrEqual(34);
    const violations: string[] = [];
    for (const key of NEW_C1_KEYS) {
      const val = en[key];
      if (/safe/i.test(val)) violations.push(`${key} (safe): ${val}`);
      if (/time to safety/i.test(val)) violations.push(`${key} (time to safety): ${val}`);
      if (/evacuation zone/i.test(val)) violations.push(`${key} (evacuation zone): ${val}`);
    }
    expect(violations).toEqual([]);
  });

  it("wording guard: rendered sample-pack copy (About/credits) never says safe, safely or time to safety", async () => {
    const sampleDir = path.resolve(here, "../public/packs/seaside-sample");
    const files: Record<string, Uint8Array> = {};
    for (const name of ["manifest.json", "attribution.json", "zones.json", "safe-points.json", "graph.json"]) {
      files[name] = new Uint8Array(readFileSync(path.join(sampleDir, name)));
    }
    const core = createCoreAdapter({
      pack: memoryPackSource(files),
      alerts: alertFixtures,
      pmtilesUrl: "packs/seaside-sample/basemap.pmtiles",
      store: memoryStore(),
      allowUnsigned: true,
    });
    const pack = await core.getMapPack();
    // The sample note must actually render in About for this guard to mean anything.
    expect(pack.syntheticNote).toBeTruthy();
    const host = document.createElement("div");
    host.innerHTML = aboutScreen({ frame: false, mockPill: false }, "#/more", pack);
    expect(host.querySelector("[data-synthetic-note]")?.textContent).toBe(pack.syntheticNote);
    // Rendered pack copy only: the About text plus every pack-provided string.
    const rendered = [
      host.textContent ?? "",
      pack.syntheticNote ?? "",
      pack.nonAffiliation ?? "",
      pack.contact ?? "",
      ...pack.credits.flatMap((s) => [s.heading ?? "", ...s.paragraphs, s.fineprint ?? ""]),
    ].join("\n");
    const violations: string[] = [];
    // "safety" inside DOGAMI's verbatim disclaimer ("no guarantee of safety") is agency text, not a "safe" label.
    if (/\bsafe\b/i.test(rendered)) violations.push(`safe: ${rendered.match(/.{0,40}\bsafe\b.{0,40}/i)?.[0]}`);
    if (/\bsafely\b/i.test(rendered)) violations.push(`safely: ${rendered.match(/.{0,40}\bsafely\b.{0,40}/i)?.[0]}`);
    if (/time to safety/i.test(rendered)) violations.push("time to safety");
    expect(violations).toEqual([]);
  });
});

describe("C1 privacy, console, persist, and test-build banner guards", () => {
  it("contains no console.* or navigator.storage.persist() calls in C1 source files", () => {
    const files = [
      "area/areaRegistry.ts",
      "area/areaState.ts",
      "area/areaUi.ts",
      "area/downloadErrors.ts",
      "area/downloadsUi.ts",
      "area/farFromBanner.ts",
      "adapter/browserPack.ts",
      "adapter/packAssets.ts",
      "adapter/packCredits.ts",
      "adapter/packSource.ts",
      "screens/settings.ts",
      "screens/credits.ts",
    ];
    for (const rel of files) {
      const code = readFileSync(path.join(srcRoot, rel), "utf8");
      expect(code, `${rel} must not use console.*`).not.toMatch(/\bconsole\s*\./);
      expect(code, `${rel} must not call navigator.storage.persist`).not.toMatch(/storage\s*\.\s*persist\s*\(/);
    }
  });

  it("fetches catalog with plain GET, zero coordinates, zero query params, and zero downloaded area IDs", async () => {
    const fetchSpy = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => {
      return new Response(JSON.stringify(mockIndexJson), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });

    const catalog = await fetchPackCatalog(fetchSpy as unknown as typeof fetch, "https://evacup.test/");
    expect(catalog.version).toBe(3);
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    const [url, init] = fetchSpy.mock.calls[0]!;
    const parsed = new URL(String(url));
    expect(parsed.pathname).toBe("/packs/index.json");
    expect(parsed.search).toBe("");
    expect(parsed.hash).toBe("");
    expect(String(url)).not.toMatch(/lat|lon|lng|45\.|123\.|or-111111111111|wa-333333333333/i);
    expect(init?.credentials).toBe("same-origin");
    expect(init?.referrerPolicy).toBe("no-referrer");
    expect(init?.headers).toBeUndefined();

    // GPS matching and far-from evaluation make zero network calls.
    const parsedCatalog = parsePackCatalog(mockIndexJson);
    if (parsedCatalog.version !== 3) throw new Error("expected v3");
    matchAreaForFix({ lat: 45.808, lon: -123.964 }, parsedCatalog.areas);
    evaluateFarFromBanner({
      fix: { lat: 45.5, lon: -123.9 },
      activeAreaId: "or-111111111111",
      downloadedAreas: [
        {
          areaId: "or-111111111111",
          name: "Seaside",
          bounds: parsedCatalog.areas[0]!.bounds,
          assemblyPoints: [[-123.9226, 45.9932]],
        },
      ],
    });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it("stores v2 area choice without coordinates and never stores dismissed banner in localStorage", () => {
    writeStoredAreaChoiceV2({ areaId: "or-111111111111", placeId: "4165950", source: "chosen" });
    expect(JSON.parse(localStorage.getItem(AREA_V2_STORAGE_KEY)!)).toEqual({
      areaId: "or-111111111111",
      placeId: "4165950",
      source: "chosen",
    });

    dismissFarFromBanner();
    expect(sessionStorage.getItem(FAR_FROM_DISMISSED_KEY)).toBe("1");
    expect(localStorage.getItem(FAR_FROM_DISMISSED_KEY)).toBeNull();
  });

  it("keeps the test-build banner on #/areas, #/settings, and #/area", async () => {
    seedStoredArea();
    for (const hash of ["#/areas", "#/settings", "#/area"]) {
      const root = document.createElement("div");
      document.body.appendChild(root);
      const app = createApp(root, createMockAdapter(memoryStore()), { desktopMinWidth: 10_000 });
      history.replaceState(null, "", hash);
      await app.render();
      expect(root.querySelector(".test-build-banner")?.textContent, hash).toBe(TEST_BUILD_BANNER_TEXT);
      app.destroy();
      root.remove();
    }
  });
});
