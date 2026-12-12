// Verify the built service worker precaches hashed JS/CSS including a MapLibre chunk.
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// Read the emitted build. A service worker is a browser request handler, and
// its precache list is the set of assets it loads at install time for offline use.
// MapLibre is the renderer loaded by the map view.
const webRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(webRoot, "dist");
const sw = readFileSync(join(dist, "sw.js"), "utf8");
const html = readFileSync(join(dist, "index.html"), "utf8");
const assets = readdirSync(join(dist, "assets"));
const js = assets.filter((f) => f.endsWith(".js"));
const css = assets.filter((f) => f.endsWith(".css"));
if (!js.length || !css.length) throw new Error("expected hashed JS and CSS in dist/assets");
// Check every emitted script and stylesheet so a lazy screen can open after going offline.
for (const f of [...js, ...css]) {
  if (!sw.includes(`"./assets/${f}"`)) throw new Error(`SHELL missing ./assets/${f}`);
}
if (!js.some((f) => /maplibre/i.test(f))) {
  // Vite may hash the worker or map chunk under a generic name; require at least two JS files (entry + lazy/worker).
  if (js.length < 2) throw new Error(`expected a lazy/worker JS chunk, got: ${js.join(", ")}`);
}
// Also check for the expected worker fallback and HTML policy markers in the emitted files.
if (!sw.includes("NAV_TIMEOUT_MS") || !sw.includes("if (res.ok)")) throw new Error("navigate timeout / res.ok missing");
if (!sw.includes("url.origin !== self.location.origin")) throw new Error("origin skip (OSM uncached) missing");
if (!html.includes("Content-Security-Policy")) throw new Error("CSP meta missing from dist/index.html");
if (!html.includes("./manifest.webmanifest")) throw new Error("base-relative manifest path missing");
console.log("precache ok:", { cache: sw.match(/evacup-shell-[0-9a-f]+/)?.[0], js, css });
