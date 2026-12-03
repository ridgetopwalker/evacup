import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Plugin } from "vite";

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

/** Relative shell URLs for same-origin assets. Skips sw.js and source maps. Never includes OSM tiles. */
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

export function cacheNameFor(shell: string[]): string {
  const h = createHash("sha256").update(shell.join("\n")).digest("hex").slice(0, 10);
  return `evacup-shell-${h}`;
}

/**
 * Production CSP. `style-src` includes 'unsafe-inline' because MapLibre sets inline styles
 * on the map canvas and controls. Tightened at build time only so Vite's dev server is unaffected.
 */
export const CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https://tile.openstreetmap.org; font-src 'self'; connect-src 'self' https://tile.openstreetmap.org; worker-src 'self' blob:; manifest-src 'self'; base-uri 'self'; form-action 'self'; object-src 'none'";

export function injectCsp(html: string): string {
  if (html.includes("Content-Security-Policy")) return html;
  return html.replace(
    '<meta charset="UTF-8" />',
    `<meta charset="UTF-8" />\n    <meta http-equiv="Content-Security-Policy" content="${CSP}" />`,
  );
}

export function evacupSwPlugin(): Plugin {
  let outDir = "dist";
  return {
    name: "evacup-sw-precache",
    apply: "build",
    configResolved(c) {
      outDir = path.resolve(c.root, c.build.outDir);
    },
    closeBundle() {
      const files = listDistAssets(outDir);
      const shell = toShell(outDir, files);
      const name = cacheNameFor(shell);
      const swPath = path.join(outDir, "sw.js");
      if (!fs.existsSync(swPath)) throw new Error("dist/sw.js missing");
      fs.writeFileSync(swPath, injectPrecache(fs.readFileSync(swPath, "utf8"), name, shell));
      const indexPath = path.join(outDir, "index.html");
      fs.writeFileSync(indexPath, injectCsp(fs.readFileSync(indexPath, "utf8")));
    },
  };
}
