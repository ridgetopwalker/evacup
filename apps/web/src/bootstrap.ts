import {
  createEd25519Verifier,
  loadTrustedPackKeys,
  type DisclaimerSet,
  type PackManifest,
  type PackSignatureVerifier,
  type PackSource,
  type ZoneSemantics,
} from "@evacup/core";
import {
  AreaNotDownloadedError,
  createAreaPackAdapter,
  createBrowserCoreAdapter,
  fetchPackCatalog,
  loadAlertFixtures,
  type AlertFixtureTexts,
} from "./adapter/browserPack";
import { createNoAreaAdapter } from "./adapter/noAreaAdapter";
import { bundledDirFromEnv, type PackCatalog } from "./adapter/packAssets";
import { loadDownloadedAreasCredits } from "./adapter/packCredits";
import { browserStore, type KeyValueStore } from "./adapter/storage";
import type { EvacCoreAdapter } from "./adapter/types";
import { createApp, type AppHandle } from "./app";
import { AREA_V2_STORAGE_KEY, clearStoredAreaChoiceV2, readOrMigrateAreaChoice } from "./area/areaRegistry";
import { loadDownloadedAssemblyPoints } from "./area/farFromBanner";
import type { Bounds } from "./nav/navNotices";
import { createAreaDownloads, type AreaDownloads } from "./offline/areaDownloads";
import {
  authorizeDownloadedV3Refreshing,
  createTrustSessionCache,
  PRODUCTION_ROOT_PIN,
  verifyHybridOnline,
  verifyHybridWithTrustFallback,
} from "./offline/trustSession";
import { endNavSession } from "./tabs/navSession";

export interface BootstrapAppDeps {
  fetch?: typeof fetch;
  caches?: CacheStorage | null;
  store?: KeyValueStore;
  storage?: Pick<Storage, "getItem" | "setItem" | "removeItem">;
  baseUrl?: string;
  expectedOrigin?: string;
  verifySignature?: PackSignatureVerifier;
  /** Independently configured SHA-256 of root/1.json. Production uses PRODUCTION_ROOT_PIN. */
  rootPin?: string;
  env?: Record<string, string | undefined>;
  alerts?: AlertFixtureTexts;
  fetchCatalog?: () => Promise<PackCatalog>;
  desktopMinWidth?: number;
  isOnline?: () => boolean;
}

function defaultStorage(): Pick<Storage, "getItem" | "setItem" | "removeItem"> | undefined {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}

export async function bootstrapApp(root: HTMLElement, deps?: BootstrapAppDeps): Promise<AppHandle> {
  const fetchImpl = deps?.fetch ?? globalThis.fetch.bind(globalThis);
  const cachesImpl =
    deps?.caches !== undefined
      ? (deps.caches ?? undefined)
      : typeof caches !== "undefined"
        ? caches
        : undefined;
  const store = deps?.store ?? browserStore();
  const storage = deps?.storage ?? defaultStorage();
  const baseUrl =
    deps?.baseUrl ??
    (typeof document !== "undefined" ? document.baseURI : globalThis.location?.href ?? "http://localhost/");

  let areaDownloads: AreaDownloads | undefined;
  let resolveActiveAreaId: () => string | undefined = () => undefined;
  let notifyActiveAreaRemoved: (() => void) | undefined;

  try {
    const verifySignature =
      deps?.verifySignature ?? createEd25519Verifier(await loadTrustedPackKeys());

    // Trust metadata is loaded only when a schemaVersion 3 pack is downloaded or opened.
    // Legacy v1/v2 packs, including Long Beach, keep the existing same-origin path
    // and do not fetch trust files during boot.
    const trustSession = createTrustSessionCache({
      fetch: fetchImpl,
      baseUrl,
      store,
      rootPin: deps?.rootPin ?? PRODUCTION_ROOT_PIN,
      ...(deps?.expectedOrigin ? { expectedOrigin: deps.expectedOrigin } : {}),
    });
    // Downloads stay online and must not accept a pack from stale persisted keys.
    const verifyHybridDownload = (payload: Uint8Array, manifest: PackManifest) =>
      verifyHybridOnline(store, trustSession, payload, manifest);
    // Opening an already-installed pack may use the last verified keys offline.
    const verifyHybrid = (payload: Uint8Array, manifest: PackManifest) =>
      verifyHybridWithTrustFallback(store, trustSession, payload, manifest);
    const authorizeV3 = (manifest: PackManifest, files: PackSource) =>
      authorizeDownloadedV3Refreshing(trustSession, store, manifest, files);

    if (cachesImpl) {
      areaDownloads = createAreaDownloads({
        fetch: fetchImpl,
        caches: cachesImpl,
        store,
        baseUrl,
        ...(deps?.expectedOrigin ? { expectedOrigin: deps.expectedOrigin } : {}),
        verifySignature,
        verifyHybrid: verifyHybridDownload,
        authorizeV3,
        activeAreaId: () => resolveActiveAreaId(),
        onActiveRemoved: () => {
          clearStoredAreaChoiceV2(storage);
          notifyActiveAreaRemoved?.();
        },
      });
    }

    let catalog: PackCatalog | undefined;
    try {
      catalog = deps?.fetchCatalog
        ? await deps.fetchCatalog()
        : await fetchPackCatalog(fetchImpl, baseUrl);
    } catch {
      catalog = undefined;
    }

    const alerts = deps?.alerts ?? (await loadAlertFixtures(fetchImpl, baseUrl));
    const areaCatalog = catalog?.version === 3 ? catalog.areas : undefined;
    const normalizeDir = (d: string) => (d.endsWith("/") ? d : `${d}/`);
    const envDir = bundledDirFromEnv(deps?.env ?? (import.meta.env as Record<string, string | undefined>));
    // When a v3 area catalog is loaded without an explicit bundledDir, require
    // areas to download into Cache Storage so auto-download verifies and caches
    // the pack (including evacuation zones) offline. Keep envDir as the fallback
    // when the catalog is v1 or unavailable.
    const bundledDir = catalog?.version === 3 ? catalog.bundledDir : (envDir ?? catalog?.bundledDir);
    const bundledAreaId =
      bundledDir && areaCatalog
        ? areaCatalog.find((a) => normalizeDir(a.dir) === normalizeDir(bundledDir))?.areaId
        : undefined;
    let bundledCore: EvacCoreAdapter | undefined;

    const boundsByAreaId = new Map<string, Bounds>();
    const metaByAreaId = new Map<string, { disclaimerSet?: DisclaimerSet; zoneSemantics?: ZoneSemantics }>();
    if (areaCatalog) {
      for (const entry of areaCatalog) {
        boundsByAreaId.set(entry.areaId, entry.bounds);
        metaByAreaId.set(entry.areaId, {
          disclaimerSet: entry.disclaimerSet,
          zoneSemantics: entry.zoneSemantics,
        });
      }
    }

    let initialAreaId: string | undefined;
    if (areaCatalog && areaCatalog.length > 0) {
      const stored = readOrMigrateAreaChoice(areaCatalog, storage);
      if (stored) {
        initialAreaId = stored.areaId;
      } else {
        try {
          if (storage?.getItem(AREA_V2_STORAGE_KEY)) {
            clearStoredAreaChoiceV2(storage);
          }
        } catch {
          /* storage optional */
        }
      }
    }

    let core: EvacCoreAdapter;
    let routeToAreasOnBoot = false;
    if (initialAreaId) {
      const isDownloaded = Boolean(areaDownloads?.packSource(initialAreaId));
      const isBundled = Boolean(bundledAreaId && bundledAreaId === initialAreaId);
      if (isDownloaded || isBundled) {
        try {
          core = await createBrowserCoreAdapter({
            downloads: areaDownloads,
            areaId: initialAreaId,
            catalog,
            alerts,
            verifySignature,
            verifyHybrid,
            fetch: fetchImpl,
            baseUrl,
            store,
            env: deps?.env,
          });
          if (!isDownloaded && isBundled) {
            bundledCore = core;
          }
        } catch {
          clearStoredAreaChoiceV2(storage);
          endNavSession();
          core = createNoAreaAdapter(store);
          routeToAreasOnBoot = !isBundled;
        }
      } else {
        clearStoredAreaChoiceV2(storage);
        endNavSession();
        core = createNoAreaAdapter(store);
        routeToAreasOnBoot = true;
      }
    } else if (bundledDir) {
      try {
        core = await createBrowserCoreAdapter({
          downloads: areaDownloads,
          catalog,
          alerts,
          verifySignature,
          verifyHybrid,
          fetch: fetchImpl,
          baseUrl,
          store,
          env: deps?.env,
        });
        if (!bundledAreaId || !areaDownloads?.packSource(bundledAreaId)) {
          bundledCore = core;
        }
      } catch (err) {
        const downloaded = areaDownloads ? await areaDownloads.list().catch(() => []) : [];
        if (areaDownloads && downloaded.length > 0) {
          const first = downloaded[0]!;
          core = await createAreaPackAdapter({
            areaId: first.areaId,
            dir: `packs/${first.areaId}/`,
            downloads: areaDownloads,
            verifySignature,
            verifyHybrid,
            alerts,
            baseUrl,
            store,
            fetch: fetchImpl,
          });
        } else {
          throw err;
        }
      }
    } else if (areaCatalog && areaCatalog.length > 0) {
      endNavSession();
      core = createNoAreaAdapter(store);
    } else {
      const downloaded = areaDownloads ? await areaDownloads.list().catch(() => []) : [];
      if (areaDownloads && downloaded.length > 0) {
        const first = downloaded[0]!;
        core = await createAreaPackAdapter({
          areaId: first.areaId,
          dir: `packs/${first.areaId}/`,
          downloads: areaDownloads,
          verifySignature,
          verifyHybrid,
          alerts,
          baseUrl,
          store,
          fetch: fetchImpl,
        });
      } else {
        throw new Error("No catalog, bundled pack, or downloaded areas available");
      }
    }

    const loadAreaAdapter =
      areaCatalog && areaCatalog.length > 0
        ? async (areaId: string): Promise<EvacCoreAdapter> => {
            const entry = areaCatalog.find((a) => a.areaId === areaId);
            if (!entry) throw new Error(`Unknown areaId: ${areaId}`);
            if (areaDownloads?.packSource(entry.areaId)) {
              return createAreaPackAdapter({
                areaId: entry.areaId,
                dir: entry.dir,
                downloads: areaDownloads,
                verifySignature,
                verifyHybrid,
                alerts,
                baseUrl,
                store,
                fetch: fetchImpl,
              });
            }
            if (bundledAreaId && entry.areaId === bundledAreaId) {
              if (bundledCore) return bundledCore;
              const loaded = await createBrowserCoreAdapter({
                downloads: areaDownloads,
                areaId: entry.areaId,
                catalog,
                alerts,
                verifySignature,
                verifyHybrid,
                fetch: fetchImpl,
                baseUrl,
                store,
                env: deps?.env,
              });
              bundledCore = loaded;
              return loaded;
            }
            throw new AreaNotDownloadedError(entry.areaId);
          }
        : undefined;

    if (routeToAreasOnBoot) {
      history.replaceState(null, "", "#/areas");
    }

    const app = createApp(root, core, {
      ...(deps?.desktopMinWidth !== undefined ? { desktopMinWidth: deps.desktopMinWidth } : {}),
      ...(deps?.isOnline ? { isOnline: deps.isOnline } : {}),
      ...(areaDownloads ? { areaDownloads } : {}),
      ...(areaCatalog ? { areaCatalog } : {}),
      ...(routeToAreasOnBoot ? { initialDownloadsCatalogOpen: true } : {}),
      registerActiveAreaGetter: (getter) => {
        resolveActiveAreaId = getter;
      },
      registerActiveRemovedHandler: (handler) => {
        notifyActiveAreaRemoved = handler;
      },
      ...(loadAreaAdapter ? { loadAreaAdapter } : {}),
      onSelectArea: () => {},
      ...(areaDownloads
        ? {
            getDownloadedAssemblyPoints: () =>
              loadDownloadedAssemblyPoints(areaDownloads!, verifySignature, boundsByAreaId, verifyHybrid),
            getDownloadedAreaCredits: () =>
              loadDownloadedAreasCredits(areaDownloads!, verifySignature, metaByAreaId, verifyHybrid),
          }
        : {}),
    });
    await app.render();
    return app;
  } catch {
    endNavSession();
    history.replaceState(null, "", "#/no-data");
    const app = createApp(root, createNoAreaAdapter(store), {
      ...(deps?.desktopMinWidth !== undefined ? { desktopMinWidth: deps.desktopMinWidth } : {}),
      ...(areaDownloads ? { areaDownloads } : {}),
    });
    await app.render();
    return app;
  }
}
