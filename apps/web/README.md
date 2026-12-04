# apps/web — EvacUp PWA (UI stream, M0)

UI stream lives here; codes against `@evacup/core` types.

Vite + TypeScript + MapLibre PWA shell and screens implementing the approved mockups
and DESIGN-SPEC.md, including Sean's 13:19 button sizes:
"GO to high ground" 128px (same as the upper rows) and the white "GO NOW" button 150px.

## Run

```bash
npm ci                                   # at the repo root (workspaces)
npm run dev -w @evacup/web
npm run typecheck -w @evacup/web
npm test -w @evacup/web
npm run build -w @evacup/web
```

## Screenshots and visual checks

`scripts/offline-check.mjs`, `scripts/measure-buttons.mjs`, and `scripts/screenshots.mjs`
use the `playwright` devDependency (system Chrome via `channel: "chrome"`). Point them
at a running preview, for example:

```bash
npx vite preview --host 127.0.0.1 --port 4179 --strictPort
node scripts/offline-check.mjs http://127.0.0.1:4179/
node scripts/measure-buttons.mjs http://127.0.0.1:4179/
```

Screenshot output and mockup comparison are not hardcoded to a machine. Set:

- `EVACUP_SCREENSHOT_DIR` — output directory. Defaults to `./screenshots` relative
  to the current working directory, or pass it as the second argument.
- `EVACUP_MOCKUP_DIR` — directory of approved mockup HTML files. If unset, the
  script still captures app screenshots and skips mockup shots and side-by-side
  comparison.

```bash
EVACUP_SCREENSHOT_DIR=./screenshots EVACUP_MOCKUP_DIR=/path/to/mockups \
  node scripts/screenshots.mjs http://127.0.0.1:4179/
```

Screens (hash routes): `#/home`, `#/go`, `#/go-now`, `#/nav`, `#/stay`, `#/alert`,
`#/practice`, `#/points`, `#/maps`, `#/no-data`.
Flags: `?frame=1` draws the mockup phone frame (status bar + home indicator) and the
"Mockup" pill for visual comparison; `#/nav?desktop=1` forces the desktop navigation
layout (it is also used automatically at >= 900px wide); `?practice=1` shows the
persistent PRACTICE banner.

## Core boundary

- `src/adapter/types.ts` defines `EvacCoreAdapter`, the only surface the UI uses.
  It re-uses the core public types `Decision`, `DecisionAction`, `LngLat`,
  `RouteResult`, `SafePoint` from `@evacup/core`.
- `src/adapter/mockAdapter.ts` + `mockData.ts` are STUBs with example data for
  the first test case (a Seaside, OR fixture). The wired adapter
  (`createCoreAdapter`) reads packId, region, bounds, file names and size from
  the loaded pack's manifest.
- No rules, CAP parsing, geometry, pack reading, routing or Worker code lives here.

## Privacy and map data

- Nothing about users is sent to or stored on a server. Custom points and the
  auto-download setting stay in this browser's `localStorage`.
- The map uses a bundled offline PMTiles basemap derived from OpenStreetMap (no
  key, no paid service) and shows a small "© OpenStreetMap" mark on the map that
  links to the About screen. Full ODbL, USGS/NOAA, DOGAMI, and non-affiliation
  credits live on About, not on the main, route, or alert screens. Tiles are not
  cached by the service worker.
- The service worker (`public/sw.js`) caches the same-origin app shell for offline
  opening only. A Vite plugin writes a build-time precache list of hashed JS/CSS
  (including the lazy MapLibre chunk). Navigation is network-first with a short
  timeout, then the cached shell. Non-OK responses and OSM tiles are never cached.
- Asset and service-worker URLs are base-relative (`base: "./"`).

## Copy / i18n

English UI strings are still inline in the screen modules and mock data. A string
table for translation (Spanish later) is deferred; not part of this fix round.
