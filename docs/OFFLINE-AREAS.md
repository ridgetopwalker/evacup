# Offline Multi-Area Downloads (A3 Data Layer)

This document describes the on-device data layer for multi-area offline pack downloads (`apps/web/src/offline/`), implementing Amendment A3 of `area-rules-v3.md`.

UI, download-manager copy (pending Lawyer clearance), multi-pack registry/picker wiring, and size formatting (`formatPackSize`) belong to **C1**. This layer contains no UI and emits typed error codes only.

---

## 1. Storage Layout

All downloaded area state is stored strictly on-device in browser storage:

- **Per-version area Cache Storage:** `evacup-area-<areaId>__<version>` (where `<version>` is a fresh 16-character lowercase hex token per download commit; legacy unversioned `evacup-area-<areaId>` entries remain readable if present).
  - Double-underscore (`__`) cannot appear in a valid `areaId`, and `areaId` values equal to `staging` or starting with `staging-` are rejected (`invalid-area`), eliminating any live/staging cache name collision.
  - Keys are the exact absolute same-origin URLs the app fetches: `new URL(dir + path, baseUrl).href` (HTTP 200 responses with only `content-type` preserved when present).
  - Because keys match the app's fetch URLs, the service worker (`apps/web/public/sw.js`) serves verified live area caches offline.
- **Staging cache (transient, never served):** `evacup-area-staging__<areaId>__<nonce>`
  - Unique per download attempt so separate tabs cannot overwrite or wipe each other's in-progress staging.
  - Deleted on completion, failure, or abort. If a tab is killed or crashes mid-download, the browser releases its Web Lock and the next `cleanup()` or `list()` call deletes the leftover staging cache.
  - `sw.js` explicitly excludes all staging caches (`evacup-area-staging__*` and legacy `evacup-area-staging-*`) from cache lookups so unverified bytes are never served.
- **Registry:** stored via the injected `KeyValueStore` under key `evacup.downloads.v1` as a JSON array sorted by `name` (`en`, A–Z) then `areaId`.
  - Each persisted record holds the six `DownloadedArea` fields (`areaId`, `name`, `packId`, `builtAt`, `bytes`, `files`) plus `cacheName` (the active versioned cache name for atomic switching, e.g. `"evacup-area-or-1a2b3c__a1b2c3d4e5f60718"`). No `dir`, coordinates, or user identifiers are persisted.
  - `list()` and `download()` return public `DownloadedArea` objects containing only the six public fields (`areaId`, `name`, `packId`, `builtAt`, `bytes`, `files`).
  - `packSource(areaId)` resolves the area's active versioned `cacheName` from the registry and resolves `dir` from an in-memory map keyed by `cacheName`, falling back across reloads to inspecting `cache.keys()` for the area's unique root `manifest.json` URL.
- **Service worker (`apps/web/public/sw.js`):**
  - `activate` preserves the current shell cache and any cache whose name starts with `evacup-area-`, and purges from the current shell cache only `/packs/` entries whose absolute URL is not in the build-time `SHELL` precache list (keeping precached bundled files such as `packs/index.json`, the bundled pack, alert XMLs, and hillshade intact).
  - `fetch` treats `cache: "no-store"` and `cache: "reload"` requests as network-only (no cache lookup, no cache write, no fallback to a cached copy on network error).
  - `fetch` never saves non-`SHELL` `/packs/` responses, `206` partial responses, or `Range` requests into the shell cache, and never serves from staging caches.

---

## 2. Verification, Atomicity, Concurrency, and Rollback Guard

Every `download(area, opts)` executes a strict verify-then-commit pipeline:

1. **Input & origin validation:** `areaId` must match `^[a-z0-9][a-z0-9-]{0,63}$` and must not equal `staging` or start with `staging-`; `name` must be non-empty; `baseUrl` must be `http:` or `https:` and same-origin with `expectedOrigin` (when provided) or `globalThis.location.origin` (when available); `dir` must be a relative same-origin path starting with `packs/`, ending with `/`, with no `..`, `?`, `#`, `:`, `%`, or scheme (`invalid-area`).
2. **Pre-flight checks:** Abort signal (`aborted`) and `navigator.onLine === false` (`offline`).
3. **Manifest signature & area binding:** Fetches `dir + "manifest.json"` with `{ cache: "no-store", credentials: "omit", referrerPolicy: "no-referrer" }` and validates it through `@evacup/core`'s `createPackReader(source, { verifySignature, allowUnsigned: false }).readManifest()`. Unsigned manifests reject with `unsigned`; bad signatures reject with `signature`; malformed manifests, duplicate `manifest.files` paths, or `manifest.packId !== area.areaId` reject with `verification`.
4. **Rollback guard:** Rejects (`rollback`) a manifest whose `builtAt` is older than the currently downloaded version for `areaId` (checked both before staging and again inside the registry lock on commit). Equal or newer `builtAt` values are accepted. Stored registry entries with malformed `builtAt` timestamps are dropped by the registry parser on read, so no prior `builtAt` is available for comparison and the rollback check is skipped for that entry.
5. **Streaming staging & progress:** Holds a per-staging cache lock (`navigator.locks` when available, plus in-process tracking) while downloading `manifest.json`, optional unlisted `attribution.json` (kept only when it parses as a non-HTML JSON object/array), and streaming every file in `manifest.files` into `evacup-area-staging__<areaId>__<nonce>`. `onProgress(doneBytes, totalBytes)` reports monotonic progress (updating per streamed chunk) and ends at `totalBytes`. Throwing `onProgress` callbacks are isolated so they never fail a download or leak raw exceptions.
6. **Whole-pack verification:** Runs `createPackReader` (`readManifest()` + `verifyFiles()`) against a cache-backed source over the staging cache, checking `manifest.packId === area.areaId`, manifest signature, and every listed file's exact byte length and SHA-256 digest (`verification` on any mismatch).
7. **Atomic versioned commit:** Copies verified responses from staging into a brand-new versioned cache `evacup-area-<areaId>__<version>` (while holding a per-cache lock), then acquires the shared registry lock (`navigator.locks.request("evacup-downloads-registry", ...)` when available, falling back to an in-process mutex), re-reads the fresh registry, re-checks the rollback guard, and atomically flips the registry entry to the new `cacheName`. Only after the registry write succeeds are the staging cache and the previous version's cache deleted.
   - A failure, abort, quota error, or tab crash **before** the registry write leaves the previous versioned cache untouched and listed (never a v1/v2 mix); any leftover staging or uncommitted version cache is deleted on error or by the next `cleanup()` / `list()` after the dead tab's lock releases.
   - A crash **after** the registry write leaves the new version complete, verified, and listed; the superseded old cache is removed by the next `cleanup()` / `list()`.
   - Existing `packSource(areaId)` readers remain pinned to their `cacheName` while an update is downloading and never see mixed versions; once the update commits, the superseded cache is deleted, so callers holding an open reader for an updated active area must obtain a fresh `packSource(areaId)` / reload the adapter after `download()` resolves.
8. **Concurrency & abort-on-remove:** Registry read-modify-write operations (`download` commit, `remove`, `cleanup`) are serialized globally via the shared registry lock so concurrent downloads across different areas or tabs cannot overwrite each other and `remove(X)` during `download(Y)` never resurrects `X`. Calling `remove(areaId)` while a download for that area is in-flight in the same tab immediately aborts that download (`aborted`) rather than waiting behind the transfer.
9. **Orphan cleanup & truthful totals:** `cleanup()` (also run lazily by `list()` and therefore `totalBytes()`) runs under the registry lock to drop registry entries whose cache is missing (e.g. after browser cache clearing) and delete unheld leftover staging caches and unreferenced `evacup-area-*` caches matching the current naming format (never touching non-`evacup-area-` caches, caches held by a live download in this or another tab, or live caches when the registry cannot be read or parsed).
10. **Signature on every load:** `packSource(areaId)` returns a cache-backed `PackSource` (`getBytes` + `Blob.slice`-backed `getRange`) for `createPackReader(..., { verifySignature, allowUnsigned: false })`, so both manifest signature and per-file hashes are re-verified on every offline load.

---

## 3. Privacy & Storage Persistence

- No server-side record, beacon, telemetry, analytics, or `console.*` logging of which areas are downloaded or deleted.
- Requests are strictly same-origin static paths under `dir` with `cache: "no-store"`, `credentials: "omit"`, `referrerPolicy: "no-referrer"`, no query strings, no fragments, no custom headers, and cross-origin redirects rejected.
- Registry JSON stores only `{ areaId, name, packId, builtAt, bytes, files, cacheName }` — no coordinates, pack paths, or user identifiers.
- `remove(areaId)` deletes all unheld `evacup-area-*` live and staging caches belonging to `areaId` (even when `areaId` is not in the registry, such as a crashed staging-only area) and never touches shell or third-party caches. If deleting a live cache fails or leaves the cache on disk, `remove()` throws `AreaDownloadError("storage")` instead of reporting `removed: true`. When `activeAreaId() === areaId` for a registered area, it removes `AREA_STORAGE_KEY` (`evacup.area.v1`) from `localStorage` and invokes `onActiveRemoved()` once (isolating any callback exception so deletion still resolves). Deleting an area does not leave a separate rollback history record for that `areaId` on the device.
- `navigator.storage.persist()` is **not** called (marked `// TODO(C1/Sean)` in `areaDownloads.ts`) because it may trigger a browser permission prompt. `storageEstimate()` reads `navigator.storage.estimate()` when present and otherwise returns `{}`.

---

## 4. API for C1 (`apps/web/src/offline/areaDownloads.ts`)

```ts
export interface DownloadableArea {
  areaId: string;
  name: string;
  dir: string;
}
export interface DownloadedArea {
  areaId: string;
  name: string;
  packId: string;
  builtAt: string;
  bytes: number;
  files: number;
}
export interface AreaCleanupResult {
  removedEntries: number;
  deletedOrphanCaches: number;
  deletedStagingCaches: number;
}
export type AreaDownloadErrorCode =
  | "offline"
  | "network"
  | "quota"
  | "storage"
  | "unsigned"
  | "signature"
  | "verification"
  | "rollback"
  | "aborted"
  | "invalid-area";

export class AreaDownloadError extends Error {
  readonly code: AreaDownloadErrorCode;
}

export interface AreaDownloads {
  list(): Promise<DownloadedArea[]>;
  totalBytes(): Promise<number>;
  isDownloaded(areaId: string): Promise<boolean>;
  download(
    area: DownloadableArea,
    opts?: {
      signal?: AbortSignal;
      onProgress?: (doneBytes: number, totalBytes: number) => void;
    },
  ): Promise<DownloadedArea>;
  remove(areaId: string): Promise<{ removed: boolean; wasActive: boolean }>;
  cleanup(): Promise<AreaCleanupResult>;
  packSource(areaId: string): PackSource | undefined;
  storageEstimate(): Promise<{ usage?: number; quota?: number }>;
}

export function createAreaDownloads(deps: {
  fetch: typeof fetch;
  caches: CacheStorage;
  store: KeyValueStore;
  baseUrl: string;
  expectedOrigin?: string;
  verifySignature: PackSignatureVerifier;
  activeAreaId: () => string | undefined;
  onActiveRemoved: () => void;
}): AreaDownloads;
```

### Notes for C1 integration

- Supply `verifySignature: createEd25519Verifier(await loadTrustedPackKeys())`, `fetch: globalThis.fetch.bind(globalThis)`, `caches: globalThis.caches`, `store: browserStore()`, and `baseUrl: document.baseURI` (same-origin checked automatically against `globalThis.location.origin`; pass `expectedOrigin` only in non-window environments).
- Pass `packSource(areaId)` into `createPackReader(source, { verifySignature, allowUnsigned: false })` so every offline load re-verifies the Ed25519 signature and file digests.
- Format `DownloadedArea.bytes` and `await downloads.totalBytes()` with the existing `formatPackSize` helper (`apps/web/src/adapter/packSize.ts`).
- When C1 migrates the active area key from `evacup.area.v1` to `evacup.area.v2`, coordinate clearing `evacup.area.v2` in `onActiveRemoved` (or update `AREA_STORAGE_KEY`).
- Map `AreaDownloadError.code` (including `"storage"`) to Lawyer-approved UI copy; never display `error.message` directly as prose.
- Every pack directory's signed `manifest.packId` must equal the `area.areaId` passed to `download()`, matching `area-rules-v3.md` §10.5 (`packId = areaId`).

---

## 5. Changes in A3 fix round 1

1. **Service worker bypass & `/packs/` isolation (`apps/web/public/sw.js`, `areaDownloads.ts`):**
   - Downloader requests now send `{ cache: "no-store", credentials: "omit", referrerPolicy: "no-referrer" }`.
   - `sw.js` treats `no-store`/`reload` requests as strictly network-only (no cache lookup, no cache write, no cached fallback on network failure), so updating an already-downloaded area always fetches fresh network bytes.
   - `sw.js` no longer caches `/packs/` responses in the shell cache, purges any pre-existing `/packs/` entries from the current shell cache on `activate`, and never serves from staging caches (`evacup-area-staging__*` / `evacup-area-staging-*`).
2. **Per-version atomic caches (`cachePackSource.ts`, `downloadRegistry.ts`, `areaDownloads.ts`):**
   - Live caches now use versioned names `evacup-area-<areaId>__<16hex>` and staging caches use `evacup-area-staging__<areaId>__<16hex>`.
   - The persisted registry record in `evacup.downloads.v1` adds `cacheName` (while public `DownloadedArea` stays unchanged with 6 fields). Readers resolve the cache name from the registry; replacing an existing download never mutates the previous version's cache in place.
   - `areaId` values starting with `staging-` are rejected with `invalid-area`.
3. **Shared cross-tab locking & abort-on-remove (`areaDownloads.ts`):**
   - All registry mutations (`download` commit, `remove`, `cleanup`) serialize under a single shared lock (`navigator.locks` when available, with an in-process mutex fallback) and re-read the registry fresh inside the lock before writing.
   - Per-cache Web Locks (`evacup-cache-hold:<cacheName>`) plus in-process tracking prevent `cleanup()` in another tab from deleting an active download's staging or uncommitted live cache, while automatically releasing if a tab crashes.
   - Calling `remove(areaId)` while that area is downloading in the same tab immediately aborts the in-flight download (`aborted`).
4. **Signed `packId` binding (`areaDownloads.ts`):**
   - `download()` now rejects with `AreaDownloadError("verification")` if `manifest.packId !== area.areaId` (or if `manifest.files` contains duplicate paths).
5. **Orphan cleanup, truthful `remove()`, and `"storage"` error code (`areaDownloads.ts`):**
   - Added `cleanup(): Promise<AreaCleanupResult>` (also run lazily by `list()` and `totalBytes()`).
   - `remove(areaId)` now cleans up staging/orphan caches even when `areaId` is not in the registry, and throws `AreaDownloadError("storage")` if cache deletion fails instead of reporting `removed: true`.
   - Added `"storage"` to `AreaDownloadErrorCode` so non-quota Cache Storage and registry write failures always reach C1 as typed `AreaDownloadError` instances; throwing `onProgress` / `onActiveRemoved` callbacks are isolated.
6. **Origin check, `attribution.json` validation, and streaming (`cachePackSource.ts`, `areaDownloads.ts`):**
   - `baseUrl` is now checked against `expectedOrigin` (new optional field on `AreaDownloadsDeps`) or `globalThis.location.origin` when present.
   - Unlisted `attribution.json` is stored and counted only if it parses as a non-HTML JSON object/array.
   - Payload files stream directly into the staging cache with chunk-level `onProgress` reporting, and `CachePackSource.getRange` uses `Blob.slice` when available.

---

## 6. C1 UI (Multi-Area Download Manager, Picker, and Far-From Banner)

C1 builds the browser UI on top of the A3 data layer (`apps/web/src/offline/`):

- **Download manager (`#/areas`):** Reachable from Settings (`apps/web/src/screens/settings.ts`) and the area picker (`apps/web/src/area/areaUi.ts`). Lists all verified downloaded areas with per-area formatted sizes (`formatPackSize`), `"Data from {date}"` (formatted in UTC from `DownloadedArea.builtAt`), an `"In use"` tag on the active area, total device storage (`totalBytes()`), `"Download another area"` catalog expansion, streaming progress with `AbortController` cancel, and verbatim Lawyer-cleared error copy for every `AreaDownloadErrorCode`. On app start, `downloads.cleanup()` runs once fire-and-forget (errors swallowed).
- **Delete flow (`apps/web/src/area/downloadsUi.ts`):** Uses `role="alertdialog"` with focus trap, `Escape = Cancel`, **Cancel** as default with initial focus, and destructive styling on **Delete**. While directions are running (`isNavActive()` in `apps/web/src/tabs/navSession.ts`), Delete is disabled for the area in use with `"Stop directions before deleting this area."`. Deleting the active area clears `evacup.area.v2` and `evacup.area.v1`, invokes `onActiveRemoved` once, and routes to `#/area` with the appropriate Lawyer notice.
- **Registry v3, picker, GPS -> area, and lineage migration (`apps/web/src/area/areaRegistry.ts`, `apps/web/src/adapter/browserPack.ts`):** `packs/index.json` is fetched with a plain GET carrying no coordinates, no query parameters, and no downloaded area IDs (legacy `{ bundledDir }` remains supported). Pickable places are listed A–Z once with `"Part of {areaName} map"` sub-line; label-only places are excluded from the picker. GPS -> area matching runs strictly on device across all catalog footprints with geodesic overlap tie-break. Stored selections migrate from `evacup.area.v1` to `evacup.area.v2` (`{ areaId, placeId, source }`) via `lineage`.
- **Per-area credits (`apps/web/src/adapter/packCredits.ts`, `apps/web/src/screens/credits.ts`):** Each downloaded area keeps its own attribution and disclaimers (DOGAMI/ODbL for OR; DS-22 and `"Approximate location"` for WA). Credits are never merged across areas, and a deleted area's credits disappear only after `downloads.remove()` resolves.
- **Keep active area offline / Save nearby stub:** Active areas load via `downloads.packSource(areaId)` through `createPackReader(..., { verifySignature, allowUnsigned: false })` on every load. The `"save nearby areas"` option is stubbed and disabled behind `ENABLE_SAVE_NEARBY_STUB = false`.

### Far-from threshold (for Lawyer)

- **Constant:** `FAR_FROM_ASSEMBLY_AREA_M`
- **Value:** `10_000` (10,000 **metres**, approximately 6.2 miles; marked `PROPOSED (product call for Sean; Lawyer will check before public release)`).
- **Where defined and used:** Defined and exported from one place, `apps/web/src/area/farFromBanner.ts`, and evaluated in `evaluateFarFromBanner()`. It compares the straight-line geodesic distance (`haversineDistance`) from the user's current fix to the nearest assembly point across **downloaded areas only**, computed strictly on device. Distance `{d}` is formatted with the user's existing `nav/units` preference (`formatDistance`).
- **Behavior:** Non-blocking inline banner (never `role="alertdialog"`, never a modal, never blocks GO NOW or directions). `"Not now"` dismisses it for the current session only (`sessionStorage` key `evacup.area.farFromDismissed.v1`; never `localStorage`).
- **How to change it:** Update the single exported constant `FAR_FROM_ASSEMBLY_AREA_M` (in metres) in `apps/web/src/area/farFromBanner.ts`. No other file duplicates this threshold.
