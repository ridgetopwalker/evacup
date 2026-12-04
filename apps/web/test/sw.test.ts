import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { cacheNameFor, digestAssets, injectCsp, injectPrecache, CSP, toShell } from "../scripts/evacup-sw";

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
