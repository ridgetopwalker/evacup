# Offline Multi-Area Downloads (A3 Data Layer)

This document describes the on-device data layer for multi-area offline pack downloads (`apps/web/src/offline/`), implementing Amendment A3 of `area-rules-v3.md`.

UI, download-manager copy (pending Lawyer clearance), multi-pack registry/picker wiring, and size formatting (`formatPackSize`) belong to **C1**. This layer contains no UI and emits typed error codes only.

---

## 1. Storage Layout

All downloaded area state is stored strictly on-device in browser storage:

- **Per-area Cache Storage:** `evacup-area-<areaId>`
  - Keys are the exact absolute same-origin URLs the app fetches: `new URL(dir + path, baseUrl).href` (HTTP 200 responses with only `content-type` preserved when present).
  - Because keys match the app's fetch URLs, the existing service worker (`apps/web/public/sw.js`) serves cached pack files offline via `caches.match`.
- **Staging cache (transient):** `evacup-area-staging-<areaId>`
  - Used only during `download()` and always deleted on completion, failure, or abort.
  - Note for C1/generator: avoid `areaId` values starting with `staging-`, as `evacup-area-staging-<id>` shares the `evacup-area-` prefix.
- **Registry:** stored via the injected `KeyValueStore` under key `evacup.downloads.v1` as a JSON array of `DownloadedArea` entries sorted by `name` (`en`, A–Z) then `areaId`:
  ```json
  [{ "areaId": "or-1a2b3c", "name": "Seaside", "packId": "or-1a2b3c", "builtAt": "2026-06-01T00:00:00Z", "bytes": 2087, "files": 6 }]
  ```
  - Only those six fields are persisted (no `dir`, no coordinates, no extra metadata).
  - `packSource(areaId)` resolves `dir` from an in-memory map during the current session and falls back to inspecting `cache.keys()` for the area's unique root `manifest.json` URL across reloads.
- **Service worker (`apps/web/public/sw.js`):**
  - `activate` preserves the current shell cache and any cache whose name starts with `evacup-area-`, preventing app updates from wiping downloaded areas.
  - `fetch` never caches `206` partial responses or requests with a `Range` header.

---

## 2. Verification, Atomicity, and Rollback Guard

Every `download(area, opts)` executes a strict verify-then-commit pipeline:

1. **Input validation:** `areaId` must match `^[a-z0-9][a-z0-9-]{0,63}$`, `name` must be non-empty, `baseUrl` must be `http:` or `https:`, and `dir` must be a relative same-origin path starting with `packs/`, ending with `/`, with no `..`, `?`, `#`, `:`, `%`, or scheme (`invalid-area`).
2. **Pre-flight checks:** Abort signal (`aborted`) and `navigator.onLine === false` (`offline`).
3. **Manifest signature check:** Fetches `dir + "manifest.json"` and validates it through `@evacup/core`'s `createPackReader(source, { verifySignature, allowUnsigned: false }).readManifest()`. Unsigned manifests reject with `unsigned`; bad signatures reject with `signature`; malformed manifests reject with `verification`.
4. **Rollback guard:** If `areaId` is already downloaded and `Date.parse(manifest.builtAt) < Date.parse(existing.builtAt)`, download rejects with `rollback` before staging. Equal or newer `builtAt` values are accepted.
5. **Staging & progress:** Downloads `manifest.json`, optional unlisted `attribution.json` (matching `browserPack.ts` size logic when present and non-empty), and every file in `manifest.files` into `evacup-area-staging-<areaId>`. `onProgress(doneBytes, totalBytes)` reports monotonic progress from manifest + stored sizes and ends at `totalBytes`.
6. **Whole-pack verification:** Runs `createPackReader` (`readManifest()` + `verifyFiles()`) against a cache-backed source over the staging cache, checking every listed file's exact byte length and SHA-256 digest (`verification` on any mismatch).
7. **Atomic commit:** Replaces `evacup-area-<areaId>` from staging (snapshotting and restoring the prior live cache on re-download quota/storage errors, or deleting a fresh live cache if commit fails), deletes staging, and writes `evacup.downloads.v1` last. On any failure or abort, staging is deleted and any previously downloaded version remains intact and readable.
8. **Signature on every load:** `packSource(areaId)` returns a cache-backed `PackSource` (`getBytes` + in-memory slicing `getRange`) for `createPackReader(..., { verifySignature, allowUnsigned: false })`, so both manifest signature and per-file hashes are re-verified on every offline load.

---

## 3. Privacy & Storage Persistence

- No server-side record, beacon, telemetry, analytics, or `console.*` logging of which areas are downloaded or deleted.
- Requests are strictly same-origin static paths under `dir` with no query strings, no fragments, no custom headers, and cross-origin redirects rejected.
- Registry JSON stores only `{ areaId, name, packId, builtAt, bytes, files }` — no coordinates or user identifiers.
- `remove(areaId)` deletes only `evacup-area-<areaId>` and `evacup-area-staging-<areaId>` (never touches shell or third-party caches). When `activeAreaId() === areaId`, it removes `AREA_STORAGE_KEY` (`evacup.area.v1`) from `localStorage` and invokes `onActiveRemoved()` once. Removing an unknown area returns `{ removed: false, wasActive: false }` with no side effects.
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
export type AreaDownloadErrorCode =
  | "offline"
  | "network"
  | "quota"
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
  packSource(areaId: string): PackSource | undefined;
  storageEstimate(): Promise<{ usage?: number; quota?: number }>;
}

export function createAreaDownloads(deps: {
  fetch: typeof fetch;
  caches: CacheStorage;
  store: KeyValueStore;
  baseUrl: string;
  verifySignature: PackSignatureVerifier;
  activeAreaId: () => string | undefined;
  onActiveRemoved: () => void;
}): AreaDownloads;
```

### Notes for C1 integration

- Supply `verifySignature: createEd25519Verifier(await loadTrustedPackKeys())`, `fetch: globalThis.fetch.bind(globalThis)`, `caches: globalThis.caches`, `store: browserStore()`, and `baseUrl: document.baseURI`.
- Pass `packSource(areaId)` into `createPackReader(source, { verifySignature, allowUnsigned: false })` so every offline load re-verifies the Ed25519 signature and file digests.
- Format `DownloadedArea.bytes` and `await downloads.totalBytes()` with the existing `formatPackSize` helper (`apps/web/src/adapter/packSize.ts`).
- When C1 migrates the active area key from `evacup.area.v1` to `evacup.area.v2`, coordinate clearing `evacup.area.v2` in `onActiveRemoved` (or update `AREA_STORAGE_KEY`).
- Map `AreaDownloadError.code` to Lawyer-approved UI copy; never display `error.message` directly as prose.
