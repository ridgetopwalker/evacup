import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { cacheNameFor, digestAssets, injectCsp, injectPrecache, CSP, toShell } from "../scripts/evacup-sw";
import { memoryStore } from "../src/adapter/storage";
import { createAreaDownloads } from "../src/offline/areaDownloads";
import {
  buildSignedTestPack,
  createFakeFetch,
  FakeCacheStorage,
  generateTestSigningKey,
  mountPackRoutes,
} from "./offline-helpers";

const swPath = join(dirname(fileURLToPath(import.meta.url)), "../public/sw.js");

describe("service worker source", () => {
  const sw = readFileSync(swPath, "utf8");

  it("navigates network-first with a timeout and falls back to the cached shell", () => {
    expect(sw).toContain("NAV_TIMEOUT_MS");
    expect(sw).toContain("fetchWithTimeout");
    expect(sw).toContain('req.mode === "navigate"');
    expect(sw).toContain('caches.match("./index.html")');
    expect(sw).toContain('event.waitUntil(caches.open(CACHE).then((c) => c.put("./index.html", copy)))');
  });

  it("never caches non-OK responses", () => {
    expect(sw).toMatch(/if \(res\.ok\)/);
    const withoutOkBlocks = sw.replace(/if \(res\.ok\) \{[\s\S]*?return res;/g, "");
    expect(withoutOkBlocks).not.toContain("c.put");
  });

  it("leaves cross-origin requests (OSM tiles) uncached", () => {
    expect(sw).toContain("url.origin !== self.location.origin");
    expect(sw).toContain("ignoreVary");
    expect(sw).not.toContain("tile.openstreetmap.org");
  });
});

describe("precache manifest helpers", () => {
  it("covers hashed JS and CSS including a lazy MapLibre-style chunk, and skips sw.js", () => {
    const shell = toShell("/out", [
      "/out/index.html",
      "/out/assets/index-abc123.js",
      "/out/assets/index-abc123.css",
      "/out/assets/maplibre-gl-def456.js",
      "/out/sw.js",
      "/out/fonts/Inter-Variable.ttf",
    ]);
    expect(shell).toContain("./");
    expect(shell).toContain("./index.html");
    expect(shell).toContain("./assets/index-abc123.js");
    expect(shell).toContain("./assets/index-abc123.css");
    expect(shell).toContain("./assets/maplibre-gl-def456.js");
    expect(shell).not.toContain("./sw.js");
    expect(shell.some((s) => s.includes("openstreetmap"))).toBe(false);
    const injected = injectPrecache(
      "/* __EVACUP_PRECACHE__ */\nconst CACHE = \"x\";\nconst SHELL = [];\n/* __EVACUP_PRECACHE_END__ */",
      cacheNameFor(shell),
      shell,
    );
    expect(injected).toContain("./assets/maplibre-gl-def456.js");
    expect(injected).toMatch(/evacup-shell-[0-9a-f]+/);
  });
});

describe("cacheNameFor content digest", () => {
  it("changes the cache name when file contents change, even if the SHELL list is the same", () => {
    const dir = mkdtempSync(join(tmpdir(), "evacup-digest-"));
    try {
      const a = join(dir, "icon.png");
      writeFileSync(a, "one");
      const shell = toShell(dir, [a]);
      const first = cacheNameFor(shell, digestAssets(dir, [a]));
      writeFileSync(a, "two");
      const second = cacheNameFor(shell, digestAssets(dir, [a]));
      expect(first).toMatch(/^evacup-shell-[0-9a-f]{10}$/);
      expect(second).toMatch(/^evacup-shell-[0-9a-f]{10}$/);
      expect(first).not.toBe(second);
      expect(cacheNameFor(shell, "aaa")).not.toBe(cacheNameFor(shell, "bbb"));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("injectCsp", () => {
  it("inserts a CSP meta with blob: in img-src", () => {
    const html = `<!doctype html><html><head><meta charset="UTF-8" /><title>EvacUp</title></head></html>`;
    const out = injectCsp(html);
    expect(out).toContain("Content-Security-Policy");
    expect(out).toContain("img-src 'self' data: blob:;");
    expect(out).not.toContain("tile.openstreetmap.org");
    expect(CSP).toContain("blob:");
    expect(injectCsp(out)).toBe(out);
  });
  it("throws if the charset meta is missing so the build fails loudly", () => {
    expect(() => injectCsp("<html><head></head></html>")).toThrow(/missing <meta charset="UTF-8"/);
  });
});

interface SwEventHarness {
  install: () => Promise<void>;
  activate: () => Promise<void>;
  dispatchFetch: (request: Request) => Promise<Response | undefined>;
  claimed: () => boolean;
}

function loadServiceWorker(
  swSource: string,
  caches: CacheStorage,
  fetchFn: typeof fetch,
  origin = "https://evacup.test",
): SwEventHarness {
  const listeners = new Map<string, ((event: unknown) => void)[]>();
  let claimed = false;
  const fakeSelf = {
    location: { origin, href: `${origin}/sw.js` },
    skipWaiting: async () => {},
    clients: {
      claim: async () => {
        claimed = true;
      },
    },
    addEventListener(type: string, fn: (event: unknown) => void) {
      const list = listeners.get(type) ?? [];
      list.push(fn);
      listeners.set(type, list);
    },
  };
  const runner = new Function("self", "caches", "fetch", swSource);
  runner(fakeSelf, caches, fetchFn);

  return {
    claimed: () => claimed,
    async install() {
      const waits: Promise<unknown>[] = [];
      for (const fn of listeners.get("install") ?? []) {
        fn({ waitUntil: (p: Promise<unknown>) => waits.push(p) });
      }
      await Promise.all(waits);
    },
    async activate() {
      const waits: Promise<unknown>[] = [];
      for (const fn of listeners.get("activate") ?? []) {
        fn({ waitUntil: (p: Promise<unknown>) => waits.push(p) });
      }
      await Promise.all(waits);
    },
    async dispatchFetch(request: Request) {
      let responsePromise: Promise<Response> | undefined;
      const waits: Promise<unknown>[] = [];
      for (const fn of listeners.get("fetch") ?? []) {
        fn({
          request,
          respondWith: (p: Promise<Response> | Response) => {
            responsePromise = Promise.resolve(p);
          },
          waitUntil: (p: Promise<unknown>) => waits.push(p),
        });
      }
      const res = responsePromise ? await responsePromise : undefined;
      await Promise.all(waits);
      return res;
    },
  };
}

describe("service worker A3 offline-area preservation and 206 handling", () => {
  const sw = readFileSync(swPath, "utf8");

  it("keeps evacup-area- caches and current shell cache on activate while pruning stale caches", async () => {
    const fakeCaches = new FakeCacheStorage();
    await fakeCaches.open("evacup-shell-dev");
    await fakeCaches.open("evacup-shell-0000000000");
    await fakeCaches.open("evacup-area-or-1a2b3c");
    await fakeCaches.open("evacup-area-wa-9f8e7d");
    await fakeCaches.open("stale-other-cache");

    const harness = loadServiceWorker(sw, fakeCaches, async () => new Response("ok"));
    await harness.activate();

    expect(harness.claimed()).toBe(true);
    expect((await fakeCaches.keys()).sort()).toEqual([
      "evacup-area-or-1a2b3c",
      "evacup-area-wa-9f8e7d",
      "evacup-shell-dev",
    ]);
  });

  it("never caches 206 partial responses or Range requests", async () => {
    const fakeCaches = new FakeCacheStorage();
    const partialUrl = "https://evacup.test/packs/or-1a2b3c/basemap.pmtiles";
    const range200Url = "https://evacup.test/packs/or-1a2b3c/topo.pmtiles";
    const fullUrl = "https://evacup.test/assets/app.js";

    const fakeFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url === partialUrl) {
        return new Response(new Uint8Array([1, 2, 3, 4]), {
          status: 206,
          headers: { "content-range": "bytes 0-3/100" },
        });
      }
      if (url === range200Url) {
        return new Response(new Uint8Array([5, 6, 7, 8]), { status: 200 });
      }
      return new Response("console.log('ok');", { status: 200 });
    };

    const harness = loadServiceWorker(sw, fakeCaches, fakeFetch);

    const partialRes = await harness.dispatchFetch(
      new Request(partialUrl, { headers: { Range: "bytes=0-3" } }),
    );
    expect(partialRes?.status).toBe(206);

    const rangeRes = await harness.dispatchFetch(
      new Request(range200Url, { headers: { Range: "bytes=0-3" } }),
    );
    expect(rangeRes?.status).toBe(200);

    expect(fakeCaches.peek("evacup-shell-dev")).toBeUndefined();

    const fullRes = await harness.dispatchFetch(new Request(fullUrl));
    expect(fullRes?.status).toBe(200);
    expect(fakeCaches.peek("evacup-shell-dev")?.storedUrls()).toEqual([fullUrl]);
  });

  it("treats no-store requests as network-only: bypasses area/shell caches, writes nothing, and never falls back on error (B1)", async () => {
    const fakeCaches = new FakeCacheStorage();
    const manifestUrl = "https://evacup.test/packs/or-seaside/manifest.json";

    const areaCache = await fakeCaches.open("evacup-area-or-seaside__0000000000000001");
    await areaCache.put(manifestUrl, new Response("v1-area", { status: 200 }));
    const shellCache = await fakeCaches.open("evacup-shell-dev");
    await shellCache.put(manifestUrl, new Response("v1-shell", { status: 200 }));

    let shouldFail = false;
    const fakeFetch: typeof fetch = async () => {
      if (shouldFail) throw new TypeError("Network offline");
      return new Response("v2-network", { status: 200 });
    };

    const harness = loadServiceWorker(sw, fakeCaches, fakeFetch);

    // Online no-store fetch returns v2 from network and does not mutate any cache.
    const res = await harness.dispatchFetch(new Request(manifestUrl, { cache: "no-store" }));
    expect(res?.status).toBe(200);
    expect(await res?.text()).toBe("v2-network");
    expect(await (await areaCache.match(manifestUrl))?.text()).toBe("v1-area");
    expect(await (await shellCache.match(manifestUrl))?.text()).toBe("v1-shell");
    expect((await fakeCaches.keys()).sort()).toEqual([
      "evacup-area-or-seaside__0000000000000001",
      "evacup-shell-dev",
    ]);

    // Network failure on no-store rejects without falling back to cached v1.
    shouldFail = true;
    await expect(
      harness.dispatchFetch(new Request(manifestUrl, { cache: "no-store" })),
    ).rejects.toThrow("Network offline");
  });

  it("never saves /packs/ into the shell cache and purges pre-existing /packs/ shell entries on activate (M1)", async () => {
    const fakeCaches = new FakeCacheStorage();
    const shellCache = await fakeCaches.open("evacup-shell-dev");
    await shellCache.put("https://evacup.test/index.html", new Response("<html></html>"));
    await shellCache.put(
      "https://evacup.test/packs/or-seaside/graph.json",
      new Response('{"old":true}'),
    );
    const areaCache = await fakeCaches.open("evacup-area-or-other__1111111111111111");
    await areaCache.put(
      "https://evacup.test/packs/or-other/graph.json",
      new Response('{"keep":true}'),
    );

    const fakeFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      return new Response(`net:${url}`, { status: 200 });
    };

    const harness = loadServiceWorker(sw, fakeCaches, fakeFetch);
    await harness.activate();

    // Activate purged /packs/ from shell cache while keeping index.html and area caches intact.
    expect(shellCache.storedUrls()).toEqual(["https://evacup.test/index.html"]);
    expect(areaCache.storedUrls()).toEqual(["https://evacup.test/packs/or-other/graph.json"]);

    // Subsequent online fetch of a /packs/ URL must not be saved into the shell cache.
    const packRes = await harness.dispatchFetch(
      new Request("https://evacup.test/packs/or-seaside/zones.json"),
    );
    expect(await packRes?.text()).toBe("net:https://evacup.test/packs/or-seaside/zones.json");
    expect(shellCache.storedUrls()).toEqual(["https://evacup.test/index.html"]);

    // Non-pack asset still caches into shell cache as expected.
    await harness.dispatchFetch(new Request("https://evacup.test/assets/chunk.js"));
    expect(shellCache.storedUrls()).toEqual([
      "https://evacup.test/assets/chunk.js",
      "https://evacup.test/index.html",
    ]);
  });

  it("never serves unverified staging caches via caches.match (M4)", async () => {
    const fakeCaches = new FakeCacheStorage();
    const targetUrl = "https://evacup.test/packs/or-seaside/basemap.pmtiles";

    const newStaging = await fakeCaches.open("evacup-area-staging__or-seaside__abcd1234abcd1234");
    await newStaging.put(targetUrl, new Response("unverified-new", { status: 200 }));
    const legacyStaging = await fakeCaches.open("evacup-area-staging-or-seaside");
    await legacyStaging.put(targetUrl, new Response("unverified-legacy", { status: 200 }));

    let online = true;
    const harness = loadServiceWorker(sw, fakeCaches, async () => {
      if (!online) throw new TypeError("Offline");
      return new Response("verified-network", { status: 200 });
    });

    // Online: ignores staging caches and fetches from network.
    const onlineRes = await harness.dispatchFetch(new Request(targetUrl));
    expect(await onlineRes?.text()).toBe("verified-network");

    // Offline: does not fall back to staging caches.
    online = false;
    await expect(harness.dispatchFetch(new Request(targetUrl))).rejects.toThrow("Offline");
  });

  it("runs download -> update (v1 to v2) -> remove through the SW harness with zero leftover pack entries (B1, M1)", async () => {
    const key = await generateTestSigningKey("k-sw-e2e");
    const v1 = await buildSignedTestPack({
      packId: "or-seaside",
      region: "Seaside, Oregon",
      builtAt: "2026-06-01T00:00:00Z",
      townName: "Seaside V1",
      state: "OR",
      countyName: "Clatsop County",
      signingKey: key,
      basemapSize: 32,
    });
    const v2 = await buildSignedTestPack({
      packId: "or-seaside",
      region: "Seaside, Oregon",
      builtAt: "2026-07-01T00:00:00Z",
      townName: "Seaside V2",
      state: "OR",
      countyName: "Clatsop County",
      signingKey: key,
      basemapSize: 64,
    });

    const routes = new Map<string, Uint8Array>();
    mountPackRoutes(routes, "https://evacup.test/", "packs/or-seaside/", v1);

    let networkOnline = true;
    const { fetch: rawNetworkFetch } = createFakeFetch(routes, {
      onRequest() {
        if (!networkOnline) throw new TypeError("Offline");
        return undefined;
      },
    });

    const fakeCaches = new FakeCacheStorage();
    const shellCache = await fakeCaches.open("evacup-shell-dev");
    await shellCache.put("https://evacup.test/index.html", new Response("<html></html>"));
    // Pre-populate stale pack file in shell cache from earlier online use.
    await shellCache.put(
      "https://evacup.test/packs/or-seaside/manifest.json",
      new Response(new Uint8Array(v1.files["manifest.json"]), { status: 200 }),
    );

    const harness = loadServiceWorker(sw, fakeCaches, rawNetworkFetch, "https://evacup.test");
    await harness.activate();

    const swFetch: typeof fetch = async (input, init) => {
      const req =
        input instanceof Request
          ? new Request(input, init)
          : new Request(input instanceof URL ? input.href : input, init);
      const res = await harness.dispatchFetch(req);
      if (res) return res;
      return rawNetworkFetch(req);
    };

    const downloads = createAreaDownloads({
      fetch: swFetch,
      caches: fakeCaches,
      store: memoryStore(),
      baseUrl: "https://evacup.test/",
      expectedOrigin: "https://evacup.test",
      verifySignature: key.verifySignature,
      activeAreaId: () => undefined,
      onActiveRemoved: () => {},
    });

    // 1. Download v1 through SW.
    const savedV1 = await downloads.download({
      areaId: "or-seaside",
      name: "Seaside",
      dir: "packs/or-seaside/",
    });
    expect(savedV1.builtAt).toBe("2026-06-01T00:00:00Z");
    expect(shellCache.storedUrls()).toEqual(["https://evacup.test/index.html"]);

    // 2. Server updates to v2; re-download through SW MUST receive v2 (not cached v1).
    routes.clear();
    mountPackRoutes(routes, "https://evacup.test/", "packs/or-seaside/", v2);
    const savedV2 = await downloads.download({
      areaId: "or-seaside",
      name: "Seaside",
      dir: "packs/or-seaside/",
    });
    expect(savedV2.builtAt).toBe("2026-07-01T00:00:00Z");
    expect(savedV2.bytes).not.toBe(savedV1.bytes);
    expect(shellCache.storedUrls()).toEqual(["https://evacup.test/index.html"]);

    // 3. Offline request through SW serves v2 basemap from the area cache.
    networkOnline = false;
    const offlineBasemap = await harness.dispatchFetch(
      new Request("https://evacup.test/packs/or-seaside/basemap.pmtiles"),
    );
    expect(offlineBasemap?.status).toBe(200);
    expect((await offlineBasemap?.arrayBuffer())?.byteLength).toBe(64);

    // 4. Remove area -> zero packs/or-seaside entries in ANY cache, and offline SW fetch fails.
    const removed = await downloads.remove("or-seaside");
    expect(removed).toEqual({ removed: true, wasActive: false });

    for (const cacheName of await fakeCaches.keys()) {
      const urls = fakeCaches.peek(cacheName)?.storedUrls() ?? [];
      expect(urls.filter((u) => u.includes("packs/or-seaside/"))).toEqual([]);
    }
    await expect(
      harness.dispatchFetch(new Request("https://evacup.test/packs/or-seaside/basemap.pmtiles")),
    ).rejects.toThrow("Offline");
    await expect(
      harness.dispatchFetch(new Request("https://evacup.test/packs/or-seaside/manifest.json")),
    ).rejects.toThrow("Offline");
  });

  it("preserves precached SHELL /packs/ bundled files across install and activate while purging non-SHELL /packs/ entries (N1)", async () => {
    const shell = [
      "./",
      "./index.html",
      "./packs/index.json",
      "./packs/seaside-sample/manifest.json",
      "./packs/seaside-sample/zones.json",
      "./packs/alerts/warning.xml",
      "./packs/hillshade-synthetic.png",
    ];
    const builtSw = injectPrecache(sw, "evacup-shell-bundled01", shell);
    const fakeCaches = new FakeCacheStorage();
    const shellCache = await fakeCaches.open("evacup-shell-bundled01");
    await shellCache.put(
      "https://evacup.test/packs/or-non-bundled/graph.json",
      new Response('{"stale":true}', { status: 200 }),
    );

    let online = true;
    const fakeFetch: typeof fetch = async (input) => {
      if (!online) throw new TypeError("Offline");
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      return new Response(`body:${url}`, { status: 200 });
    };

    const harness = loadServiceWorker(builtSw, fakeCaches, fakeFetch, "https://evacup.test");
    await harness.install();
    await harness.activate();

    expect(shellCache.storedUrls()).toContain("https://evacup.test/packs/index.json");
    expect(shellCache.storedUrls()).toContain("https://evacup.test/packs/seaside-sample/manifest.json");
    expect(shellCache.storedUrls()).toContain("https://evacup.test/packs/alerts/warning.xml");
    expect(shellCache.storedUrls()).toContain("https://evacup.test/packs/hillshade-synthetic.png");
    expect(shellCache.storedUrls()).not.toContain("https://evacup.test/packs/or-non-bundled/graph.json");

    const nonShellRes = await harness.dispatchFetch(
      new Request("https://evacup.test/packs/or-non-bundled/zones.json"),
    );
    expect(await nonShellRes?.text()).toBe("body:https://evacup.test/packs/or-non-bundled/zones.json");
    expect(shellCache.storedUrls()).not.toContain("https://evacup.test/packs/or-non-bundled/zones.json");

    online = false;
    for (const rel of [
      "packs/index.json",
      "packs/seaside-sample/manifest.json",
      "packs/seaside-sample/zones.json",
      "packs/alerts/warning.xml",
      "packs/hillshade-synthetic.png",
    ]) {
      const url = `https://evacup.test/${rel}`;
      const res = await harness.dispatchFetch(new Request(url));
      expect(res?.status).toBe(200);
      expect(await res?.text()).toBe(`body:${url}`);
    }
    await expect(
      harness.dispatchFetch(new Request("https://evacup.test/packs/or-non-bundled/graph.json")),
    ).rejects.toThrow("Offline");
  });
});
