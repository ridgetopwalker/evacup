import {
  createEd25519Verifier,
  loadTrustedPackKeys,
  type DisclaimerSet,
  type PackSignatureVerifier,
  type ZoneSemantics,
} from "@evacup/core";
import {
  createAreaPackAdapter,
  createBrowserCoreAdapter,
  fetchPackCatalog,
  loadAlertFixtures,
  type AlertFixtureTexts,
} from "./adapter/browserPack";
import { createMockAdapter } from "./adapter/mockAdapter";
import type { PackCatalog } from "./adapter/packAssets";
import { loadDownloadedAreasCredits } from "./adapter/packCredits";
import { browserStore, type KeyValueStore } from "./adapter/storage";
import type { EvacCoreAdapter } from "./adapter/types";
import { createApp, type AppHandle } from "./app";
import { AREA_V2_STORAGE_KEY, clearStoredAreaChoiceV2, readOrMigrateAreaChoice } from "./area/areaRegistry";
import { loadDownloadedAssemblyPoints } from "./area/farFromBanner";
import type { Bounds } from "./nav/navNotices";
import { createAreaDownloads, type AreaDownloads } from "./offline/areaDownloads";

export interface BootstrapAppDeps {
  fetch?: typeof fetch;
  caches?: CacheStorage | null;
  store?: KeyValueStore;
  storage?: Pick<Storage, "getItem" | "setItem" | "removeItem">;
  baseUrl?: string;
  expectedOrigin?: string;
  verifySignature?: PackSignatureVerifier;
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

  try {
    const verifySignature =
      deps?.verifySignature ?? createEd25519Verifier(await loadTrustedPackKeys());

    if (cachesImpl) {
      areaDownloads = createAreaDownloads({
        fetch: fetchImpl,
        caches: cachesImpl,
        store,
        baseUrl,
        ...(deps?.expectedOrigin ? { expectedOrigin: deps.expectedOrigin } : {}),
        verifySignature,
        activeAreaId: () => resolveActiveAreaId(),
        onActiveRemoved: () => {
          clearStoredAreaChoiceV2(storage);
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
    if (initialAreaId) {
      try {
        core = await createBrowserCoreAdapter({
          downloads: areaDownloads,
          areaId: initialAreaId,
          catalog,
          alerts,
          verifySignature,
          fetch: fetchImpl,
          baseUrl,
          store,
          env: deps?.env,
        });
      } catch {
        clearStoredAreaChoiceV2(storage);
        core = await createBrowserCoreAdapter({
          downloads: areaDownloads,
          catalog,
          alerts,
          verifySignature,
          fetch: fetchImpl,
          baseUrl,
          store,
          env: deps?.env,
        });
      }
    } else {
      try {
        core = await createBrowserCoreAdapter({
          downloads: areaDownloads,
          catalog,
          alerts,
          verifySignature,
          fetch: fetchImpl,
          baseUrl,
          store,
          env: deps?.env,
        });
      } catch (err) {
        const downloaded = areaDownloads ? await areaDownloads.list().catch(() => []) : [];
        if (areaDownloads && downloaded.length > 0) {
          const first = downloaded[0]!;
          core = await createAreaPackAdapter({
            areaId: first.areaId,
            dir: `packs/${first.areaId}/`,
            downloads: areaDownloads,
            verifySignature,
            alerts,
            baseUrl,
            store,
            fetch: fetchImpl,
          });
        } else {
          throw err;
        }
      }
    }

    const loadAreaAdapter =
      areaCatalog && areaCatalog.length > 0
        ? async (areaId: string): Promise<EvacCoreAdapter> => {
            const entry = areaCatalog.find((a) => a.areaId === areaId);
            if (!entry) throw new Error(`Unknown areaId: ${areaId}`);
            return createAreaPackAdapter({
              areaId: entry.areaId,
              dir: entry.dir,
              downloads: areaDownloads,
              verifySignature,
              alerts,
              baseUrl,
              store,
              fetch: fetchImpl,
            });
          }
        : undefined;

    const loadFallbackAdapter = async (): Promise<EvacCoreAdapter> => {
      try {
        return await createBrowserCoreAdapter({
          catalog,
          alerts,
          verifySignature,
          fetch: fetchImpl,
          baseUrl,
          store,
          env: deps?.env,
        });
      } catch {
        return createMockAdapter(store);
      }
    };

    const app = createApp(root, core, {
      ...(deps?.desktopMinWidth !== undefined ? { desktopMinWidth: deps.desktopMinWidth } : {}),
      ...(deps?.isOnline ? { isOnline: deps.isOnline } : {}),
      ...(areaDownloads ? { areaDownloads } : {}),
      ...(areaCatalog ? { areaCatalog } : {}),
      registerActiveAreaGetter: (getter) => {
        resolveActiveAreaId = getter;
      },
      ...(loadAreaAdapter ? { loadAreaAdapter } : {}),
      loadFallbackAdapter,
      onSelectArea: () => {},
      ...(areaDownloads
        ? {
            getDownloadedAssemblyPoints: () =>
              loadDownloadedAssemblyPoints(areaDownloads!, verifySignature, boundsByAreaId),
            getDownloadedAreaCredits: () =>
              loadDownloadedAreasCredits(areaDownloads!, verifySignature, metaByAreaId),
          }
        : {}),
    });
    await app.render();
    return app;
  } catch {
    location.hash = "#/no-data";
    const app = createApp(root, createMockAdapter(store), {
      ...(deps?.desktopMinWidth !== undefined ? { desktopMinWidth: deps.desktopMinWidth } : {}),
      ...(areaDownloads ? { areaDownloads } : {}),
    });
    await app.render();
    return app;
  }
}
