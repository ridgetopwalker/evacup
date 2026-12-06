import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { cacheNameFor, digestAssets, injectCsp, injectPrecache, CSP, toShell } from "../scripts/evacup-sw";
import { FakeCacheStorage } from "./offline-helpers";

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
    location: { origin },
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
});
