import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Plugin } from "vite";
import { testToolsEnabled } from "../src/testing/testBuild";

export const PRECACHE_START = "/* __EVACUP_PRECACHE__ */";
export const PRECACHE_END = "/* __EVACUP_PRECACHE_END__ */";

export function listDistAssets(outDir: string): string[] {
  const out: string[] = [];
  function walk(dir: string) {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(p);
      else out.push(p);
    }
  }
  walk(outDir);
  return out;
}

/** Relative shell URLs for same-origin assets. Skips sw.js and source maps. Same-origin only. */
export function toShell(outDir: string, files: string[]): string[] {
  const rel = files
    .filter((f) => {
      const r = path.relative(outDir, f).split(path.sep).join("/");
      if (r === "sw.js" || r.endsWith(".map")) return false;
      return true;
    })
    .map((f) => "./" + path.relative(outDir, f).split(path.sep).join("/"))
    .sort();
  return [...new Set(["./", "./index.html", ...rel.filter((x) => x !== "./index.html")])];
}

export function renderPrecacheBlock(cacheName: string, shell: string[]): string {
  return `${PRECACHE_START}\nconst CACHE = ${JSON.stringify(cacheName)};\nconst SHELL = ${JSON.stringify(shell, null, 2)};\n${PRECACHE_END}`;
}

export function injectPrecache(swSource: string, cacheName: string, shell: string[]): string {
  const start = swSource.indexOf(PRECACHE_START);
  const end = swSource.indexOf(PRECACHE_END);
  if (start < 0 || end < 0) throw new Error("sw.js missing precache markers");
  return swSource.slice(0, start) + renderPrecacheBlock(cacheName, shell) + swSource.slice(end + PRECACHE_END.length);
}

/** SHA-256 of relative paths plus file bytes, so a static public/ change busts the cache name. */
export function digestAssets(outDir: string, files: string[]): string {
  const hash = createHash("sha256");
  const usable = files
    .filter((f) => {
      const r = path.relative(outDir, f).split(path.sep).join("/");
      return r !== "sw.js" && !r.endsWith(".map");
    })
    .sort((a, b) =>
      path.relative(outDir, a).split(path.sep).join("/").localeCompare(path.relative(outDir, b).split(path.sep).join("/")),
    );
  for (const f of usable) {
    hash.update(path.relative(outDir, f).split(path.sep).join("/"));
    hash.update("\0");
    hash.update(fs.readFileSync(f));
    hash.update("\0");
  }
  return hash.digest("hex");
}

/** Cache name from the SHELL list plus a content digest of the precached files. */
export function cacheNameFor(shell: string[], contentDigest = ""): string {
  const h = createHash("sha256")
    .update(shell.join("\n"))
    .update("\n")
    .update(contentDigest)
    .digest("hex")
    .slice(0, 10);
  return `evacup-shell-${h}`;
}

/**
 * Production CSP. `style-src` includes 'unsafe-inline' because MapLibre sets inline styles
 * on the map canvas and controls. Tightened at build time only so Vite's dev server is unaffected.
 */
export const CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; worker-src 'self' blob:; manifest-src 'self'; base-uri 'self'; form-action 'self'; object-src 'none'";

export function injectCsp(html: string): string {
  if (html.includes("Content-Security-Policy")) return html;
  const needle = '<meta charset="UTF-8" />';
  if (!html.includes(needle)) {
    throw new Error('injectCsp: index.html is missing <meta charset="UTF-8" />; cannot insert CSP');
  }
  const out = html.replace(
    needle,
    `${needle}\n    <meta http-equiv="Content-Security-Policy" content="${CSP}" />`,
  );
  if (!out.includes("Content-Security-Policy")) {
    throw new Error("injectCsp: failed to insert Content-Security-Policy meta");
  }
  return out;
}

export function evacupSwPlugin(): Plugin {
  let outDir = "dist";
  let includeAlertFixtures = false;
  return {
    name: "evacup-sw-precache",
    apply: "build",
    configResolved(c) {
      outDir = path.resolve(c.root, c.build.outDir);
      includeAlertFixtures = testToolsEnabled(c.env);
    },
    closeBundle() {
      // The Seaside sample pack is a development fixture, not a published area: drop it from the
      // deployed output so only the Long Beach, WA area ships (and nothing unused is precached).
      fs.rmSync(path.join(outDir, "packs", "seaside-sample"), { recursive: true, force: true });
      const files = listDistAssets(outDir).filter((file) =>
        includeAlertFixtures || !path.relative(outDir, file).startsWith(`packs${path.sep}alerts${path.sep}`),
      );
      const shell = toShell(outDir, files);
      const name = cacheNameFor(shell, digestAssets(outDir, files));
      const swPath = path.join(outDir, "sw.js");
      if (!fs.existsSync(swPath)) throw new Error("dist/sw.js missing");
      fs.writeFileSync(swPath, injectPrecache(fs.readFileSync(swPath, "utf8"), name, shell));
      const indexPath = path.join(outDir, "index.html");
      fs.writeFileSync(indexPath, injectCsp(fs.readFileSync(indexPath, "utf8")));
    },
  };
}
