// @vitest-environment-options { "url": "https://evacup.test/" }
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadDownloadedAreasCredits } from "../src/adapter/packCredits";
import { formatPackSize } from "../src/adapter/packSize";
import { memoryStore } from "../src/adapter/storage";
import { createMockAdapter } from "../src/adapter/mockAdapter";
import { createApp } from "../src/app";
import { AREA_STORAGE_KEY } from "../src/area/areaState";
import { AREA_V2_STORAGE_KEY } from "../src/area/areaRegistry";
import { downloadErrorText, DOWNLOAD_ERROR_KEY_MAP } from "../src/area/downloadErrors";
import {
  downloadedAreasScreen,
  ENABLE_SAVE_NEARBY_STUB,
  formatDataDate,
  mountDownloadManager,
  type CatalogDownloadItem,
} from "../src/area/downloadsUi";
import {
  AreaDownloadError,
  createAreaDownloads,
  type AreaDownloadErrorCode,
} from "../src/offline/areaDownloads";
import { aboutScreen } from "../src/screens/credits";
import { settingsScreen } from "../src/screens/settings";
import { endNavSession, startNavSession } from "../src/tabs/navSession";
import {
  buildSignedTestPack,
  createFakeFetch,
  FakeCacheStorage,
  generateTestSigningKey,
  mountPackRoutes,
} from "./offline-helpers";

const BASE_URL = "https://evacup.test/";
const PLAIN_FRAME = { frame: false, mockPill: false };
const originalOnLineDescriptor = Object.getOwnPropertyDescriptor(navigator, "onLine");

function setNavigatorOnline(online: boolean): void {
  Object.defineProperty(navigator, "onLine", {
    configurable: true,
    get: () => online,
  });
}

function restoreNavigatorOnline(): void {
  if (originalOnLineDescriptor) {
    Object.defineProperty(navigator, "onLine", originalOnLineDescriptor);
  } else {
    delete (navigator as unknown as Record<string, unknown>).onLine;
  }
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  document.body.innerHTML = "";
  endNavSession();
});

afterEach(() => {
  endNavSession();
  restoreNavigatorOnline();
  vi.restoreAllMocks();
  localStorage.clear();
  sessionStorage.clear();
  document.body.innerHTML = "";
});

describe("C1 download manager UI (P0)", () => {
  it("lists two downloaded areas with literal sizes, total, 1 area vs N areas, In use badge, and Data from date", async () => {
    const key = await generateTestSigningKey("k-c1-1");
    const seasidePack = await buildSignedTestPack({
      packId: "or-seaside",
      region: "Seaside, Oregon",
      builtAt: "2026-06-01T00:00:00Z",
      townName: "Seaside",
      state: "OR",
      countyName: "Clatsop County",
      signingKey: key,
      basemapSize: 64,
    });
    const cannonPack = await buildSignedTestPack({
      packId: "or-cannon",
      region: "Cannon Beach, Oregon",
      builtAt: "2026-06-02T00:00:00Z",
      townName: "Cannon Beach",
      state: "OR",
      countyName: "Clatsop County",
      signingKey: key,
      basemapSize: 128,
    });

    const routes = new Map<string, Uint8Array>();
    mountPackRoutes(routes, BASE_URL, "packs/or-seaside/", seasidePack);
    mountPackRoutes(routes, BASE_URL, "packs/or-cannon/", cannonPack);

    const caches = new FakeCacheStorage();
    const store = memoryStore();
    const { fetch: fakeFetch } = createFakeFetch(routes);
    let activeId: string | undefined = "or-seaside";
    const downloads = createAreaDownloads({
      fetch: fakeFetch,
      caches,
      store,
      baseUrl: BASE_URL,
      expectedOrigin: "https://evacup.test",
      verifySignature: key.verifySignature,
      activeAreaId: () => activeId,
      onActiveRemoved: () => {
        activeId = undefined;
      },
    });

    const catalog: CatalogDownloadItem[] = [
      { areaId: "or-seaside", name: "Seaside", dir: "packs/or-seaside/", bytes: 2090 },
      { areaId: "or-cannon", name: "Cannon Beach", dir: "packs/or-cannon/", bytes: 2169 },
    ];

    const host = document.createElement("div");
    document.body.appendChild(host);
    const mgr = mountDownloadManager({
      host,
      frame: PLAIN_FRAME,
      backHref: "#/settings",
      downloads,
      catalog,
      activeAreaId: () => activeId,
      isDirectionsRunning: () => false,
    });

    // Download first area -> "1 area · {total} on this device"
    const d1 = await downloads.download({ areaId: "or-seaside", name: "Seaside", dir: "packs/or-seaside/" });
    await mgr.refresh();

    expect(d1.bytes).toBe(2090);
    expect(formatPackSize(2090)).toBe("2 KB");
    expect(formatDataDate("2026-06-01T00:00:00Z")).toBe("Jun 1, 2026");
    expect(host.querySelector("[data-downloads-total]")?.textContent).toBe("1 area · 2 KB on this device");
    expect(host.querySelector('[data-downloaded-row="or-seaside"] .download-row-title')?.textContent).toContain("Seaside · 2 KB");
    expect(host.querySelector('[data-downloaded-row="or-seaside"] [data-area-in-use]')?.textContent).toBe("In use");
    expect(host.querySelector('[data-downloaded-row="or-seaside"] [data-area-data-date]')?.textContent).toBe("Data from Jun 1, 2026");

    // Download second area via UI ("Download another area" -> click catalog row)
    host.querySelector<HTMLButtonElement>("[data-toggle-catalog]")!.click();
    const catalogItem = host.querySelector<HTMLButtonElement>('[data-start-download="or-cannon"]');
    expect(catalogItem).toBeTruthy();
    expect(catalogItem?.textContent).toBe("Cannon Beach · 2.1 KB");
    catalogItem!.click();

    await vi.waitFor(() => {
      expect(host.querySelector("[data-download-done]")?.textContent).toBe(
        "Cannon Beach is downloaded. Maps, points and directions for this area now work without internet. Official alerts still need a connection.",
      );
    });

    expect(await downloads.totalBytes()).toBe(2090 + 2169);
    expect(formatPackSize(2090 + 2169)).toBe("4.2 KB");
    expect(host.querySelector("[data-downloads-total]")?.textContent).toBe("2 areas · 4.2 KB on this device");
    expect(host.querySelector('[data-downloaded-row="or-cannon"] .download-row-title')?.textContent).toBe("Cannon Beach · 2.1 KB");
    expect(host.querySelector('[data-downloaded-row="or-cannon"] [data-area-in-use]')).toBeNull();
    expect(host.querySelector('[data-downloaded-row="or-cannon"] [data-area-data-date]')?.textContent).toBe("Data from Jun 2, 2026");
    expect(host.querySelector('[data-downloaded-row="or-seaside"] [data-area-in-use]')?.textContent).toBe("In use");

    mgr.destroy();
  });

  it("links to #/areas from Settings and from the Area picker, and calls cleanup() once on app start", async () => {
    const settingsHtml = settingsScreen(PLAIN_FRAME);
    expect(settingsHtml).toContain('href="#/areas?from=settings"');
    expect(settingsHtml).toContain("Downloaded areas");

    const cleanupSpy = vi.fn(async () => {
      throw new Error("cleanup failure must be swallowed");
    });
    const fakeDownloads = {
      list: async () => [],
      totalBytes: async () => 0,
      isDownloaded: async () => false,
      download: vi.fn(),
      remove: vi.fn(),
      cleanup: cleanupSpy,
      packSource: () => undefined,
      storageEstimate: async () => ({}),
    };

    const root = document.createElement("div");
    document.body.appendChild(root);
    const app = createApp(root, createMockAdapter(memoryStore()), {
      desktopMinWidth: 10_000,
      areaDownloads: fakeDownloads,
    });
    history.replaceState(null, "", "#/area");
    await app.render();

    expect(cleanupSpy).toHaveBeenCalledTimes(1);
    const pickerLink = root.querySelector<HTMLAnchorElement>('[data-areas-link]');
    expect(pickerLink?.getAttribute("href")).toBe("#/areas?from=area");
    expect(pickerLink?.textContent).toBe("Downloaded areas");

    app.destroy();
  });

  it("delete confirm dialog: role=alertdialog, Cancel focused by default, Tab trap, Escape cancels, active/only extra lines", async () => {
    const key = await generateTestSigningKey("k-c1-2");
    const seasidePack = await buildSignedTestPack({
      packId: "or-seaside",
      region: "Seaside, Oregon",
      builtAt: "2026-06-01T00:00:00Z",
      townName: "Seaside",
      state: "OR",
      countyName: "Clatsop County",
      signingKey: key,
      basemapSize: 64,
    });
    const cannonPack = await buildSignedTestPack({
      packId: "or-cannon",
      region: "Cannon Beach, Oregon",
      builtAt: "2026-06-02T00:00:00Z",
      townName: "Cannon Beach",
      state: "OR",
      countyName: "Clatsop County",
      signingKey: key,
      basemapSize: 128,
    });

    const routes = new Map<string, Uint8Array>();
    mountPackRoutes(routes, BASE_URL, "packs/or-seaside/", seasidePack);
    mountPackRoutes(routes, BASE_URL, "packs/or-cannon/", cannonPack);

    const caches = new FakeCacheStorage();
    const store = memoryStore();
    const { fetch: fakeFetch } = createFakeFetch(routes);
    let activeId: string | undefined = "or-seaside";
    const onActiveRemoved = vi.fn(() => {
      activeId = undefined;
      localStorage.removeItem(AREA_V2_STORAGE_KEY);
    });
    const downloads = createAreaDownloads({
      fetch: fakeFetch,
      caches,
      store,
      baseUrl: BASE_URL,
      expectedOrigin: "https://evacup.test",
      verifySignature: key.verifySignature,
      activeAreaId: () => activeId,
      onActiveRemoved,
    });

    await downloads.download({ areaId: "or-seaside", name: "Seaside", dir: "packs/or-seaside/" });
    await downloads.download({ areaId: "or-cannon", name: "Cannon Beach", dir: "packs/or-cannon/" });
    localStorage.setItem(AREA_STORAGE_KEY, JSON.stringify({ packId: "or-seaside", kind: "town", name: "Seaside", source: "chosen" }));
    localStorage.setItem(AREA_V2_STORAGE_KEY, JSON.stringify({ areaId: "or-seaside", placeId: "4165950", source: "chosen" }));

    history.replaceState(null, "", "#/areas");
    const host = document.createElement("div");
    document.body.appendChild(host);
    const activeDeletedSpy = vi.fn();
    const mgr = mountDownloadManager({
      host,
      frame: PLAIN_FRAME,
      backHref: "#/settings",
      downloads,
      catalog: [],
      activeAreaId: () => activeId,
      isDirectionsRunning: () => false,
      onActiveDeleted: activeDeletedSpy,
    });
    await mgr.refresh();

    // 1. Open delete dialog for NON-active area (neither active nor only line)
    host.querySelector<HTMLButtonElement>('[data-delete-area="or-cannon"]')!.click();
    const dialog = host.querySelector<HTMLElement>('[role="alertdialog"]');
    expect(dialog).toBeTruthy();
    expect(dialog?.getAttribute("aria-labelledby")).toBe("area-delete-title");
    expect(dialog?.querySelector("#area-delete-title")?.textContent).toBe("Delete Cannon Beach?");
    expect(dialog?.querySelector("[data-delete-active-line]")).toBeNull();
    expect(dialog?.querySelector("[data-delete-only-line]")).toBeNull();

    const cancelBtn = dialog!.querySelector<HTMLButtonElement>("[data-delete-cancel]")!;
    const confirmBtn = dialog!.querySelector<HTMLButtonElement>("[data-delete-confirm]")!;
    expect(document.activeElement).toBe(cancelBtn);
    expect(confirmBtn.classList.contains("area-destructive")).toBe(true);

    // Focus trap cycles Cancel -> Delete -> Cancel
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
    expect(document.activeElement).toBe(confirmBtn);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
    expect(document.activeElement).toBe(cancelBtn);

    // Escape cancels and deletes nothing
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(host.querySelector('[role="alertdialog"]')).toBeNull();
    expect(await downloads.list()).toHaveLength(2);

    // Click Cancel button deletes nothing
    host.querySelector<HTMLButtonElement>('[data-delete-area="or-cannon"]')!.click();
    host.querySelector<HTMLButtonElement>("[data-delete-cancel]")!.click();
    expect(host.querySelector('[role="alertdialog"]')).toBeNull();
    expect(await downloads.list()).toHaveLength(2);

    // Confirm deleting non-active -> updates list/total, no route change
    host.querySelector<HTMLButtonElement>('[data-delete-area="or-cannon"]')!.click();
    host.querySelector<HTMLButtonElement>("[data-delete-confirm]")!.click();
    await vi.waitFor(() => {
      expect(host.querySelector("[data-downloads-total]")?.textContent).toBe("1 area · 2 KB on this device");
    });
    expect(location.hash).toBe("#/areas");
    expect(activeDeletedSpy).not.toHaveBeenCalled();
    expect(onActiveRemoved).not.toHaveBeenCalled();

    // 2. Now Seaside is BOTH active AND the only downloaded area
    host.querySelector<HTMLButtonElement>('[data-delete-area="or-seaside"]')!.click();
    const lastDialog = host.querySelector<HTMLElement>('[role="alertdialog"]')!;
    expect(lastDialog.querySelector("[data-delete-active-line]")?.textContent).toBe("You're using this area now.");
    expect(lastDialog.querySelector("[data-delete-only-line]")?.textContent).toBe("This is your only downloaded area.");
    lastDialog.querySelector<HTMLButtonElement>("[data-delete-confirm]")!.click();

    await vi.waitFor(() => {
      expect(activeDeletedSpy).toHaveBeenCalledTimes(1);
    });
    expect(activeDeletedSpy).toHaveBeenCalledWith(
      "Seaside was deleted. Download an area to see maps, points and directions.",
      0,
    );
    expect(onActiveRemoved).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem(AREA_STORAGE_KEY)).toBeNull();
    expect(localStorage.getItem(AREA_V2_STORAGE_KEY)).toBeNull();

    mgr.destroy();
  });

  it("deleting active area when another remains routes to picker with 'Choose an area' notice", async () => {
    const key = await generateTestSigningKey("k-c1-3");
    const seasidePack = await buildSignedTestPack({
      packId: "or-seaside",
      region: "Seaside, Oregon",
      builtAt: "2026-06-01T00:00:00Z",
      townName: "Seaside",
      state: "OR",
      countyName: "Clatsop County",
      signingKey: key,
      basemapSize: 64,
    });
    const cannonPack = await buildSignedTestPack({
      packId: "or-cannon",
      region: "Cannon Beach, Oregon",
      builtAt: "2026-06-02T00:00:00Z",
      townName: "Cannon Beach",
      state: "OR",
      countyName: "Clatsop County",
      signingKey: key,
      basemapSize: 128,
    });

    const routes = new Map<string, Uint8Array>();
    mountPackRoutes(routes, BASE_URL, "packs/or-seaside/", seasidePack);
    mountPackRoutes(routes, BASE_URL, "packs/or-cannon/", cannonPack);

    const caches = new FakeCacheStorage();
    const store = memoryStore();
    const { fetch: fakeFetch } = createFakeFetch(routes);
    let activeId: string | undefined = "or-seaside";
    const onActiveRemoved = vi.fn(() => {
      activeId = undefined;
    });
    const downloads = createAreaDownloads({
      fetch: fakeFetch,
      caches,
      store,
      baseUrl: BASE_URL,
      expectedOrigin: "https://evacup.test",
      verifySignature: key.verifySignature,
      activeAreaId: () => activeId,
      onActiveRemoved,
    });

    await downloads.download({ areaId: "or-seaside", name: "Seaside", dir: "packs/or-seaside/" });
    await downloads.download({ areaId: "or-cannon", name: "Cannon Beach", dir: "packs/or-cannon/" });
    localStorage.setItem(AREA_STORAGE_KEY, JSON.stringify({ packId: "or-seaside", kind: "region", name: "Seaside, Oregon", source: "chosen" }));

    const adapter = createMockAdapter(memoryStore());
    const root = document.createElement("div");
    document.body.appendChild(root);
    const app = createApp(root, {
      ...adapter,
      getAreaPack: async () => ({ packId: "or-seaside", region: "Seaside, Oregon" }),
    }, {
      desktopMinWidth: 10_000,
      areaDownloads: downloads,
    });

    history.replaceState(null, "", "#/areas");
    await app.render();
    await vi.waitFor(() => expect(root.querySelector('[data-delete-area="or-seaside"]')).toBeTruthy());

    root.querySelector<HTMLButtonElement>('[data-delete-area="or-seaside"]')!.click();
    expect(root.querySelector("[data-delete-active-line]")?.textContent).toBe("You're using this area now.");
    expect(root.querySelector("[data-delete-only-line]")).toBeNull();
    root.querySelector<HTMLButtonElement>("[data-delete-confirm]")!.click();

    await vi.waitFor(() => expect(location.hash).toBe("#/area"));
    await app.render();
    expect(root.querySelector("[data-area-deleted-notice]")?.textContent).toBe(
      "Seaside was deleted. Choose an area to keep using EvacUp.",
    );
    expect(onActiveRemoved).toHaveBeenCalledTimes(1);

    app.destroy();
  });

  it("disables Delete for the area in use while directions are running, leaving non-active rows deletable", async () => {
    startNavSession();
    const html = downloadedAreasScreen(PLAIN_FRAME, {
      backHref: "#/settings",
      downloaded: [
        { areaId: "or-seaside", name: "Seaside", packId: "or-seaside", builtAt: "2026-06-01T00:00:00Z", bytes: 2087, files: 6 },
        { areaId: "or-cannon", name: "Cannon Beach", packId: "or-cannon", builtAt: "2026-06-02T00:00:00Z", bytes: 2170, files: 6 },
      ],
      totalBytes: 4257,
      activeAreaId: "or-seaside",
      directionsActive: true,
      catalog: [],
      catalogOpen: false,
      inProgress: [],
    });

    const container = document.createElement("div");
    container.innerHTML = html;

    const activeDelete = container.querySelector<HTMLButtonElement>('[data-delete-area="or-seaside"]')!;
    expect(activeDelete.disabled).toBe(true);
    expect(activeDelete.getAttribute("aria-disabled")).toBe("true");
    expect(container.querySelector('[data-delete-blocked="or-seaside"]')?.textContent).toBe(
      "Stop directions before deleting this area.",
    );

    const otherDelete = container.querySelector<HTMLButtonElement>('[data-delete-area="or-cannon"]')!;
    expect(otherDelete.disabled).toBe(false);
    expect(container.querySelector('[data-delete-blocked="or-cannon"]')).toBeNull();
  });

  it("maps every AreaDownloadErrorCode to its literal Lawyer string (and null for aborted)", () => {
    const allCodes: AreaDownloadErrorCode[] = [
      "offline",
      "network",
      "quota",
      "storage",
      "unsigned",
      "signature",
      "verification",
      "rollback",
      "aborted",
      "invalid-area",
    ];
    expect(Object.keys(DOWNLOAD_ERROR_KEY_MAP).sort()).toEqual([...allCodes].sort());

    const ctx = { areaName: "Seaside", bytes: 12 * 1024 * 1024 };
    expect(downloadErrorText("offline", ctx)).toBe(
      "You're offline. Connect to the internet to download Seaside.",
    );
    expect(downloadErrorText("network", ctx)).toBe(
      "Connection lost. Nothing was saved. Try again when you're back online.",
    );
    expect(downloadErrorText("quota", ctx)).toBe(
      "Not enough space on this device. Seaside needs about 12 MB. Free up space or delete an area you don't need, then try again.",
    );
    expect(downloadErrorText("storage", ctx)).toBe("Download didn't finish. Nothing was saved.");
    expect(downloadErrorText("invalid-area", ctx)).toBe("Download didn't finish. Nothing was saved.");
    for (const code of ["unsigned", "signature", "verification", "rollback"] as const) {
      expect(downloadErrorText(code, ctx), code).toBe(
        "EvacUp couldn't verify this download, so it didn't use it. Nothing was saved. Try again, or try on a different network.",
      );
    }
    expect(downloadErrorText("aborted", ctx)).toBeNull();
    expect(downloadErrorText("quota", { areaName: "Seaside" })).toBe(
      "Download didn't finish. Nothing was saved.",
    );
    expect(downloadErrorText("quota", { areaName: "Seaside", bytes: 0 })).toBe(
      "Download didn't finish. Nothing was saved.",
    );
  });

  it("cancel mid-download leaves nothing listed and no error; remove during download aborts cleanly", async () => {
    const key = await generateTestSigningKey("k-c1-4");
    const seasidePack = await buildSignedTestPack({
      packId: "or-seaside",
      region: "Seaside, Oregon",
      builtAt: "2026-06-01T00:00:00Z",
      townName: "Seaside",
      state: "OR",
      countyName: "Clatsop County",
      signingKey: key,
      basemapSize: 64,
    });

    const routes = new Map<string, Uint8Array>();
    mountPackRoutes(routes, BASE_URL, "packs/or-seaside/", seasidePack);

    let holdResolve!: () => void;
    const hold = new Promise<void>((resolve) => {
      holdResolve = resolve;
    });

    const baseFetch = createFakeFetch(routes).fetch;
    const delayedFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith("/basemap.pmtiles")) {
        await new Promise<void>((resolve, reject) => {
          const onAbort = () => reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
          if (init?.signal?.aborted) {
            onAbort();
            return;
          }
          init?.signal?.addEventListener("abort", onAbort, { once: true });
          void hold.then(() => resolve());
        });
      }
      return baseFetch(input, init);
    };

    const caches = new FakeCacheStorage();
    const store = memoryStore();
    const downloads = createAreaDownloads({
      fetch: delayedFetch,
      caches,
      store,
      baseUrl: BASE_URL,
      expectedOrigin: "https://evacup.test",
      verifySignature: key.verifySignature,
      activeAreaId: () => undefined,
      onActiveRemoved: () => {},
    });

    const host = document.createElement("div");
    document.body.appendChild(host);
    const mgr = mountDownloadManager({
      host,
      frame: PLAIN_FRAME,
      backHref: "#/settings",
      downloads,
      catalog: [{ areaId: "or-seaside", name: "Seaside", dir: "packs/or-seaside/", bytes: 2087 }],
      activeAreaId: () => undefined,
      isDirectionsRunning: () => false,
    });
    await mgr.refresh();

    const dlPromise = mgr.startDownload("or-seaside");
    await vi.waitFor(() => {
      expect(host.querySelector('[data-download-progress="or-seaside"]')).toBeTruthy();
    });
    expect(host.querySelector('[data-download-progress="or-seaside"]')?.textContent).toContain("Keep EvacUp open until this finishes.");
    // Never listed as downloaded before resolution
    expect(host.querySelector('[data-downloaded-row="or-seaside"]')).toBeNull();

    // Cancel via UI button
    host.querySelector<HTMLButtonElement>('[data-cancel-download="or-seaside"]')!.click();
    await dlPromise;

    expect(host.querySelector('[data-downloaded-row="or-seaside"]')).toBeNull();
    expect(host.querySelector("[data-download-error]")).toBeNull();
    expect(host.querySelector("[data-downloads-total]")?.textContent).toBe("0 areas · 0 B on this device");

    // Also verify remove() during in-flight download aborts with no error and nothing listed
    const dlPromise2 = mgr.startDownload("or-seaside");
    await vi.waitFor(() => expect(host.querySelector('[data-download-progress="or-seaside"]')).toBeTruthy());
    await downloads.remove("or-seaside");
    await dlPromise2;
    expect(host.querySelector('[data-downloaded-row="or-seaside"]')).toBeNull();
    expect(host.querySelector("[data-download-error]")).toBeNull();

    holdResolve();
    mgr.destroy();
  });

  it("bad signature, connection lost, and offline-before-start leave existing working pack and total unchanged", async () => {
    const key = await generateTestSigningKey("k-c1-5");
    const seasidePack = await buildSignedTestPack({
      packId: "or-seaside",
      region: "Seaside, Oregon",
      builtAt: "2026-06-01T00:00:00Z",
      townName: "Seaside",
      state: "OR",
      countyName: "Clatsop County",
      signingKey: key,
      basemapSize: 64,
    });
    const badCannonPack = await buildSignedTestPack({
      packId: "or-cannon",
      region: "Cannon Beach, Oregon",
      builtAt: "2026-06-02T00:00:00Z",
      townName: "Cannon Beach",
      state: "OR",
      countyName: "Clatsop County",
      signingKey: key,
      basemapSize: 128,
    });
    const tamperedZones = badCannonPack.files["zones.json"]!.slice();
    tamperedZones[0] = tamperedZones[0]! ^ 0xff;
    badCannonPack.files["zones.json"] = tamperedZones;

    const routes = new Map<string, Uint8Array>();
    mountPackRoutes(routes, BASE_URL, "packs/or-seaside/", seasidePack);
    mountPackRoutes(routes, BASE_URL, "packs/or-cannon/", badCannonPack);

    let failNetworkForAstoria = false;
    const baseFetch = createFakeFetch(routes).fetch;
    const controlledFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (failNetworkForAstoria && url.includes("or-astoria")) {
        throw new TypeError("network lost");
      }
      return baseFetch(input, init);
    };

    const caches = new FakeCacheStorage();
    const store = memoryStore();
    const downloads = createAreaDownloads({
      fetch: controlledFetch,
      caches,
      store,
      baseUrl: BASE_URL,
      expectedOrigin: "https://evacup.test",
      verifySignature: key.verifySignature,
      activeAreaId: () => "or-seaside",
      onActiveRemoved: () => {},
    });

    await downloads.download({ areaId: "or-seaside", name: "Seaside", dir: "packs/or-seaside/" });

    const host = document.createElement("div");
    document.body.appendChild(host);
    const mgr = mountDownloadManager({
      host,
      frame: PLAIN_FRAME,
      backHref: "#/settings",
      downloads,
      catalog: [
        { areaId: "or-seaside", name: "Seaside", dir: "packs/or-seaside/", bytes: 2087 },
        { areaId: "or-cannon", name: "Cannon Beach", dir: "packs/or-cannon/", bytes: 2170 },
        { areaId: "or-astoria", name: "Astoria", dir: "packs/or-astoria/", bytes: 5000 },
      ],
      activeAreaId: () => "or-seaside",
      isDirectionsRunning: () => false,
    });
    await mgr.refresh();

    // 1. Bad hash/verification on Cannon Beach
    await mgr.startDownload("or-cannon");
    expect(host.querySelector("[data-download-error] p")?.textContent).toBe(
      "EvacUp couldn't verify this download, so it didn't use it. Nothing was saved. Try again, or try on a different network.",
    );
    expect(host.querySelector('[data-retry-download="or-cannon"]')?.textContent).toBe("Try again");
    expect(host.querySelector("[data-downloads-total]")?.textContent).toBe("1 area · 2 KB on this device");
    expect(host.querySelector('[data-downloaded-row="or-seaside"]')).toBeTruthy();
    expect(host.querySelector('[data-downloaded-row="or-cannon"]')).toBeNull();

    // 2. Connection lost on Astoria
    failNetworkForAstoria = true;
    await mgr.startDownload("or-astoria");
    expect(host.querySelector("[data-download-error] p")?.textContent).toBe(
      "Connection lost. Nothing was saved. Try again when you're back online.",
    );
    expect(host.querySelector("[data-downloads-total]")?.textContent).toBe("1 area · 2 KB on this device");

    // 3. Offline before start
    setNavigatorOnline(false);
    await mgr.startDownload("or-astoria");
    expect(host.querySelector("[data-download-error] p")?.textContent).toBe(
      "You're offline. Connect to the internet to download Astoria.",
    );
    expect(host.querySelector("[data-downloads-total]")?.textContent).toBe("1 area · 2 KB on this device");

    // 4. Quota error via failing CacheStorage
    setNavigatorOnline(true);
    const quotaDownloads = {
      ...downloads,
      download: async () => {
        throw new AreaDownloadError("quota");
      },
    };
    const mgr2 = mountDownloadManager({
      host,
      frame: PLAIN_FRAME,
      backHref: "#/settings",
      downloads: quotaDownloads,
      catalog: [{ areaId: "or-astoria", name: "Astoria", dir: "packs/or-astoria/", bytes: 5 * 1024 * 1024 }],
      activeAreaId: () => "or-seaside",
      isDirectionsRunning: () => false,
    });
    await mgr2.refresh();
    await mgr2.startDownload("or-astoria");
    expect(host.querySelector("[data-download-error] p")?.textContent).toBe(
      "Not enough space on this device. Astoria needs about 5 MB. Free up space or delete an area you don't need, then try again.",
    );

    mgr.destroy();
    mgr2.destroy();
  });

  it("keeps each downloaded area's own credits/disclaimers isolated and removes deleted area credits only after remove() resolves", async () => {
    const key = await generateTestSigningKey("k-c1-credits");
    const orPack = await buildSignedTestPack({
      packId: "or-seaside",
      region: "Seaside, Oregon",
      builtAt: "2026-06-01T00:00:00Z",
      townName: "Seaside",
      state: "OR",
      countyName: "Clatsop County",
      signingKey: key,
      attributionJson: {
        displayName: "Seaside, OR",
        sources: [
          {
            id: "osm-basemap",
            attribution: "Map data © OpenStreetMap contributors, available under the Open Database License (ODbL) 1.0.",
          },
          {
            id: "dogami",
            attribution: "Oregon Department of Geology and Mineral Industries (DOGAMI).",
            note: "DOGAMI data is for informational purposes.",
          },
        ],
      },
    });
    const waPack = await buildSignedTestPack({
      packId: "wa-longbeach",
      region: "Long Beach, Washington",
      builtAt: "2026-06-02T00:00:00Z",
      townName: "Long Beach",
      state: "WA",
      countyName: "Pacific County",
      signingKey: key,
      attributionJson: {
        displayName: "Long Beach, WA",
        sources: [
          {
            id: "wadnr-ds22",
            attribution: "Washington Geological Survey DS-22 modeled tsunami hazard data.",
            note: "Approximate location. Modeled flooding area.",
          },
        ],
      },
    });

    const routes = new Map<string, Uint8Array>();
    mountPackRoutes(routes, BASE_URL, "packs/or-seaside/", orPack);
    mountPackRoutes(routes, BASE_URL, "packs/wa-longbeach/", waPack);

    const caches = new FakeCacheStorage();
    const store = memoryStore();
    const { fetch: fakeFetch } = createFakeFetch(routes);
    const downloads = createAreaDownloads({
      fetch: fakeFetch,
      caches,
      store,
      baseUrl: BASE_URL,
      expectedOrigin: "https://evacup.test",
      verifySignature: key.verifySignature,
      activeAreaId: () => "or-seaside",
      onActiveRemoved: () => {},
    });

    await downloads.download({ areaId: "or-seaside", name: "Seaside", dir: "packs/or-seaside/" });
    await downloads.download({ areaId: "wa-longbeach", name: "Long Beach", dir: "packs/wa-longbeach/" });

    const meta = new Map([
      ["or-seaside", { disclaimerSet: "dogami-or" as const, zoneSemantics: "evacuation-zone" as const }],
      ["wa-longbeach", { disclaimerSet: "wadnr-wa" as const, zoneSemantics: "modeled-inundation" as const }],
    ]);

    const creditsBefore = await loadDownloadedAreasCredits(downloads, key.verifySignature, meta);
    expect(creditsBefore).toHaveLength(2);

    const htmlBefore = aboutScreen(PLAIN_FRAME, "#/home", undefined, undefined, creditsBefore);
    const divBefore = document.createElement("div");
    divBefore.innerHTML = htmlBefore;

    const orBlock = divBefore.querySelector('[data-area-credits="or-seaside"]')!;
    const waBlock = divBefore.querySelector('[data-area-credits="wa-longbeach"]')!;
    expect(orBlock.textContent).toContain("DOGAMI");
    expect(orBlock.textContent).toContain("ODbL");
    expect(orBlock.textContent).not.toContain("DS-22");
    expect(waBlock.textContent).toContain("DS-22");
    expect(waBlock.textContent).toContain("Approximate location");
    expect(waBlock.textContent).not.toContain("DOGAMI");

    // Delete WA area: credits disappear only after remove() resolves
    await downloads.remove("wa-longbeach");
    const creditsAfter = await loadDownloadedAreasCredits(downloads, key.verifySignature, meta);
    expect(creditsAfter.map((c) => c.areaId)).toEqual(["or-seaside"]);

    const htmlAfter = aboutScreen(PLAIN_FRAME, "#/home", undefined, undefined, creditsAfter);
    expect(htmlAfter).toContain('data-area-credits="or-seaside"');
    expect(htmlAfter).not.toContain('data-area-credits="wa-longbeach"');
    expect(htmlAfter).not.toContain("DS-22");

    // m7: active bundled pack credits stay visible alongside downloaded area credits.
    const activePackStatus = {
      name: "seaside-bundled",
      regionName: "Seaside, OR",
      sizeLabel: "2 KB",
      statusText: "Signed pack verified",
      detail: "Bundled",
      autoDownloadOnAlert: false,
      mapAttribution: "© OpenStreetMap",
      credits: [
        {
          heading: "Tsunami evacuation data",
          paragraphs: ["Oregon Department of Geology and Mineral Industries (DOGAMI)."],
        },
      ],
    };
    const htmlCombined = aboutScreen(
      PLAIN_FRAME,
      "#/home",
      activePackStatus,
      undefined,
      creditsBefore.filter((c) => c.areaId === "wa-longbeach"),
    );
    expect(htmlCombined).toContain("DOGAMI");
    expect(htmlCombined).toContain('data-area-credits="wa-longbeach"');
    expect(htmlCombined).toContain("DS-22");
  });

  it("keeps 'save nearby areas' stub hidden by default and disabled behind its flag", () => {
    expect(ENABLE_SAVE_NEARBY_STUB).toBe(false);
    const defaultHtml = downloadedAreasScreen(PLAIN_FRAME, {
      backHref: "#/settings",
      downloaded: [],
      totalBytes: 0,
      directionsActive: false,
      catalog: [],
      catalogOpen: false,
      inProgress: [],
    });
    expect(defaultHtml).not.toContain("data-save-nearby-stub");

    const flaggedHtml = downloadedAreasScreen(PLAIN_FRAME, {
      backHref: "#/settings",
      downloaded: [],
      totalBytes: 0,
      directionsActive: false,
      catalog: [],
      catalogOpen: false,
      inProgress: [],
      showSaveNearbyStub: true,
    });
    const el = document.createElement("div");
    el.innerHTML = flaggedHtml;
    const input = el.querySelector<HTMLInputElement>("[data-save-nearby-stub] input");
    expect(input?.disabled).toBe(true);
    expect(input?.getAttribute("aria-disabled")).toBe("true");
  });

  it("M3: re-render, leaving #/areas, Back, and breakpoint resize keep an in-progress download alive; only explicit Cancel aborts", async () => {
    const key = await generateTestSigningKey("k-c1-m3");
    const seasidePack = await buildSignedTestPack({
      packId: "or-seaside",
      region: "Seaside, Oregon",
      builtAt: "2026-06-01T00:00:00Z",
      townName: "Seaside",
      state: "OR",
      countyName: "Clatsop County",
      signingKey: key,
      basemapSize: 64,
    });
    const cannonPack = await buildSignedTestPack({
      packId: "or-cannon",
      region: "Cannon Beach, Oregon",
      builtAt: "2026-06-02T00:00:00Z",
      townName: "Cannon Beach",
      state: "OR",
      countyName: "Clatsop County",
      signingKey: key,
      basemapSize: 64,
    });

    const routes = new Map<string, Uint8Array>();
    mountPackRoutes(routes, BASE_URL, "packs/or-seaside/", seasidePack);
    mountPackRoutes(routes, BASE_URL, "packs/or-cannon/", cannonPack);

    let releaseSeaside!: () => void;
    const holdSeaside = new Promise<void>((resolve) => {
      releaseSeaside = resolve;
    });
    let markSeasideHeld!: () => void;
    const seasideHeld = new Promise<void>((resolve) => {
      markSeasideHeld = resolve;
    });
    let markCannonHeld!: () => void;
    const cannonHeld = new Promise<void>((resolve) => {
      markCannonHeld = resolve;
    });
    let abortedCount = 0;

    const baseFetch = createFakeFetch(routes).fetch;
    const heldFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith("/or-seaside/basemap.pmtiles") || url.endsWith("/or-cannon/basemap.pmtiles")) {
        const isSeaside = url.includes("or-seaside");
        const gate = isSeaside ? holdSeaside : new Promise<void>(() => {});
        await new Promise<void>((resolve, reject) => {
          const onAbort = () => {
            abortedCount += 1;
            reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
          };
          if (init?.signal?.aborted) {
            onAbort();
            return;
          }
          init?.signal?.addEventListener("abort", onAbort, { once: true });
          if (isSeaside) markSeasideHeld();
          else markCannonHeld();
          void gate.then(() => {
            init?.signal?.removeEventListener("abort", onAbort);
            resolve();
          });
        });
      }
      return baseFetch(input, init);
    };

    const downloads = createAreaDownloads({
      fetch: heldFetch,
      caches: new FakeCacheStorage(),
      store: memoryStore(),
      baseUrl: BASE_URL,
      expectedOrigin: "https://evacup.test",
      verifySignature: key.verifySignature,
      activeAreaId: () => undefined,
      onActiveRemoved: () => {},
    });

    localStorage.setItem(
      AREA_STORAGE_KEY,
      JSON.stringify({ packId: "mock", kind: "region", name: "Seaside, OR", source: "chosen" }),
    );
    const root = document.createElement("div");
    document.body.appendChild(root);
    const app = createApp(root, createMockAdapter(memoryStore()), {
      desktopMinWidth: 900,
      areaDownloads: downloads,
      downloadCatalog: [
        { areaId: "or-seaside", name: "Seaside", dir: "packs/or-seaside/", bytes: 2090 },
        { areaId: "or-cannon", name: "Cannon Beach", dir: "packs/or-cannon/", bytes: 2100 },
      ],
    });

    history.replaceState(null, "", "#/areas");
    await app.render();

    root.querySelector<HTMLButtonElement>("[data-toggle-catalog]")!.click();
    root.querySelector<HTMLButtonElement>('[data-start-download="or-seaside"]')!.click();
    await seasideHeld;
    await vi.waitFor(() => {
      expect(root.querySelector('[data-download-progress="or-seaside"]')).toBeTruthy();
    });

    // 1. Explicit re-render does not cancel download
    await app.render();
    expect(abortedCount).toBe(0);
    expect(root.querySelector('[data-download-progress="or-seaside"]')).toBeTruthy();

    // 2. Breakpoint resize does not cancel download
    const origInnerWidth = Object.getOwnPropertyDescriptor(window, "innerWidth");
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1200 });
    window.dispatchEvent(new Event("resize"));
    await Promise.resolve();
    if (origInnerWidth) Object.defineProperty(window, "innerWidth", origInnerWidth);
    expect(abortedCount).toBe(0);

    // 3. Navigating away to #/home and coming back to #/areas does not cancel download
    history.replaceState(null, "", "#/home");
    await app.render();
    expect(abortedCount).toBe(0);

    history.replaceState(null, "", "#/areas");
    await app.render();
    expect(abortedCount).toBe(0);
    expect(root.querySelector('[data-download-progress="or-seaside"]')).toBeTruthy();

    // Release fetch -> download completes and appears in list
    releaseSeaside();
    await vi.waitFor(() => {
      expect(root.querySelector('[data-downloaded-row="or-seaside"]')).toBeTruthy();
    });
    expect(abortedCount).toBe(0);

    // 4. Explicit Cancel DOES abort an in-progress download
    root.querySelector<HTMLButtonElement>('[data-start-download="or-cannon"]')!.click();
    await cannonHeld;
    await vi.waitFor(() => {
      expect(root.querySelector('[data-download-progress="or-cannon"]')).toBeTruthy();
    });
    root.querySelector<HTMLButtonElement>('[data-cancel-download="or-cannon"]')!.click();
    await vi.waitFor(() => {
      expect(abortedCount).toBe(1);
      expect(root.querySelector('[data-download-progress="or-cannon"]')).toBeNull();
    });
    expect(root.querySelector('[data-downloaded-row="or-cannon"]')).toBeNull();

    app.destroy();
  });

  it("m1: handles remove() failure in delete confirm locally without unhandled rejection", async () => {
    const failingDownloads = {
      list: async () => [
        { areaId: "or-seaside", name: "Seaside", packId: "or-seaside", builtAt: "2026-06-01T00:00:00Z", bytes: 2090, files: 6 },
      ],
      totalBytes: async () => 2090,
      isDownloaded: async () => true,
      download: vi.fn(),
      remove: vi.fn(async () => {
        throw new AreaDownloadError("storage");
      }),
      cleanup: async () => ({ removedEntries: 0, deletedOrphanCaches: 0, deletedStagingCaches: 0 }),
      packSource: () => undefined,
      storageEstimate: async () => ({}),
    };

    const host = document.createElement("div");
    document.body.appendChild(host);
    const mgr = mountDownloadManager({
      host,
      frame: PLAIN_FRAME,
      backHref: "#/settings",
      downloads: failingDownloads,
      catalog: [],
      activeAreaId: () => undefined,
      isDirectionsRunning: () => false,
    });
    await mgr.refresh();

    host.querySelector<HTMLButtonElement>('[data-delete-area="or-seaside"]')!.click();
    host.querySelector<HTMLButtonElement>("[data-delete-confirm]")!.click();

    await vi.waitFor(() => {
      expect(host.querySelector("[data-download-error] p")?.textContent).toBe(
        "Download didn't finish. Nothing was saved.",
      );
    });
    expect(host.querySelector("[data-retry-download]")).toBeNull();
    expect(host.querySelector('[data-downloaded-row="or-seaside"]')).toBeTruthy();

    mgr.destroy();
  });
});
