# EvacUp trust and mirror specification (specVersion 1)

This document is the wire format for signed EvacUp metadata. Hosting a mirror does not grant trust. Clients verify every signed object locally and fail closed.

## Canonical signed payloads

Every new signed object uses a fixed, explicitly listed field order, UTF-8, and no insignificant whitespace. The payload is `JSON.stringify` of that object. Signature **values** are excluded. Each signature contributes only `{alg, keyId}`.

Every new signed object carries `_type` and `specVersion` so a signature for one document type cannot be replayed as another. A schemaVersion 3 pack begins with `"_type":"evacup-pack-manifest"` and `"specVersion":1`. Legacy v1 and v2 payloads retain their original encoding.

Undefined optional fields are omitted, matching JavaScript `JSON.stringify`.

## Key and signature objects

```json
{
  "keyId": "root-a",
  "keys": [
    { "alg": "Ed25519", "publicKey": "<base64 SPKI>" },
    { "alg": "ML-DSA-65", "publicKey": "<base64 raw 1952-byte public key>" }
  ]
}
```

```json
{
  "signatures": [
    { "alg": "Ed25519", "keyId": "root-a", "value": "<base64 64 bytes>" },
    { "alg": "ML-DSA-65", "keyId": "root-a", "value": "<base64 3309 bytes>" }
  ]
}
```

Verification rules:

- Group signatures by `keyId`.
- A key is valid only if **every algorithm listed for that key** verifies. A hybrid key cannot be downgraded by dropping its ML-DSA-65 signature.
- Unknown `alg` values are ignored only when they are not listed for that key.
- Threshold counts distinct valid `keyId`s and requires at least `threshold`.
- If a required algorithm has no verifier, verification fails closed.

## Manifest schemaVersion 3

v1 and v2 manifests remain readable so the current Long Beach pack still verifies unchanged.

v3 signed payload field order:

1. `_type`, `specVersion`, `schemaVersion`, `packId`, `region`, `builtAt`
2. `publisherId`, `sequence`, `publishedAt`, `expires`
3. `sources`, `files` (same encoding as v2, including v2 license, disclaimer, zone-semantics, and input fields)
4. `safetyInventory`, `areaNames`
5. `packVersion`, `bounds`, `distribution`, `license`, `attribution`
6. `buildProvenance` (`builderVersion`, `reproducible`, optional `transparencyLogIndex`)
7. `signatures` as `{alg, keyId}` pairs

The v1/v2 `signature` object is omitted from the v3 payload. Readers derive that compatibility view from `signatures`. All listed top-level fields are required except `areaNames`, `license` and `attribution`. Both `sources` and `files` must be nonempty with unique IDs and paths respectively. The nonempty `safetyInventory` path must resolve to a listed class S file. When present, `areaNames` must resolve to the class H file `area-names.json`. A nonempty `packVersion`, valid west/south/east/north `bounds`, and `distribution` of `public` or `local-only` are mandatory. All timestamps must include a calendar date, time and explicit UTC offset or Z.

`sequence` is a positive safe integer from 1 through 9007199254740991, strictly increasing per `packId`. TypeScript, Kotlin, and Swift reject values outside that range. Clients persist the highest accepted sequence per pack and raise that floor only after the signature and every file hash pass. The `builtAt` and sequence floors are compared and advanced in one transaction. Failure or rejection leaves both unchanged. A configured or stored sequence floor rejects v1 and v2 replacements regardless of build time. Ignore any unsigned `sequence` on legacy manifests. Timestamp-only stores support legacy installations. A schemaVersion 3 pack is accepted only by a hybrid verifier that checks every algorithm listed for the signing key. An Ed25519-only verifier rejects schemaVersion 3. The pack builder signs schemaVersion 3 only with both Ed25519 and ML-DSA-65.

`expires` does not brick an offline pack. Readers keep the pack usable and report `stale` to the caller. Public sync and health probes reject expired incoming v3 packs and all packs marked `local-only`.

## Root metadata

`root/<n>.json`, `_type` `evacup-root`. Payload order: `_type`, `specVersion`, `version`, `publishedAt`, `expires`, `steward` (`name`, `contact`), `roles` (`root`, `directory`, `snapshot`, `timestamp`, each `keyIds` then `threshold`), `keys` (object keys sorted by `keyId`), `policy`, `signatures`.

All role key IDs must resolve to enumerable entries in the signed key map. Every entry, including `__proto__`, is signed. JSON object member order follows ECMAScript stringification after sorting the IDs by UTF-16 code units. Array-index IDs appear first in ascending numeric order. Each value has a `keys` array of `alg`, `publicKey` records.

Rotation from version `n` to `n+1`:

- `version` must be exactly `n+1` (no skipping, no downgrade).
- The new root must meet the threshold of root `n` **and** the threshold of root `n+1`.

Root 1 is the pinned trust anchor. Historical roots may be expired. Only the final root must be current. Discovery requires a 404 for the next version. This mirror checks through root 99 and fails explicitly if root 100 exists. Clients persist the highest accepted root version and refuse a shorter chain.

Policy fields:

- `minClientSignaturePolicy` is `ed25519` or `hybrid`. Any other value fails closed.
- `hybrid` requires every signing key to list both Ed25519 and ML-DSA-65.
- `hybridRequiredAfter`, when set, applies that same hybrid requirement once the current time is at or after that timestamp.
- `witnessRequired: true` fails closed in Phase 1. Witness co-signatures are not accepted yet. The directory authenticates witness records for future use.
- Root policy is required input to pack and overlay authorization. A verifier must not skip `minClientSignaturePolicy` by omitting the current root.

## Trust directory, revocations, catalog, mirrors

| Object | `_type` | Signed by |
| --- | --- | --- |
| Trust directory | `evacup-trust-directory` | directory role |
| Revocations | `evacup-revocations` | directory role |
| Catalog | `evacup-catalog` | snapshot role |
| Mirrors report | `evacup-mirrors` | timestamp role |
| Overlay | `evacup-overlay` | publisher key |

Directory payload order: `_type`, `specVersion`, `version`, `publishedAt`, `expires`, `publishers`, `witnesses`, `mirrors`, `signatures`. Each publisher is `publisherId`, `displayName`, `kind`, `domains`, `status`, `keys`, `scopes`, `capabilities`, `witnessRequired`. Each publisher key is `keyId`, `keys`, `notBefore`, `notAfter`, and optional `delegatedBy`. Each mirror is `url`, `operator`.

Each witness record is `witnessId`, `displayName`, `keys` in that order. The ID and name are nonempty strings, and witness IDs are unique. The nonempty `keys` array uses the same field order and timestamp rules as publisher keys. The nested algorithm records use `alg`, `publicKey`. Preserve array order and omit absent `delegatedBy`. The directory role signs these records as part of the directory payload.

Revocations payload order: `_type`, `specVersion`, `version`, `publishedAt`, `revoked`, `signatures`. Each revoked entry is `keyId`, `revokedAt`, `reason`, and optional `invalidatesSignedAfter`.

Catalog payload order: `_type`, `specVersion`, `version`, `publishedAt`, `expires`, `directory`, `revocations`, optional `areasIndex`, `areas`, `mirrors`, `signatures`. `directory` and `revocations` are `version`, `sha256`, `bytes`. Each area is `areaId`, `packId`, `publisherId`, `sequence`, `manifest`, `overlays`. `areasIndex`, `manifest` and `mirrors` are `sha256`, `bytes`. Each overlay reference is `overlayId`, `sequence`, `sha256`, `bytes`.

Mirrors payload order: `_type`, `specVersion`, `version`, `publishedAt`, `expires`, optional `newestCatalogVersion`, `mirrors`, `signatures`. Each mirror entry is `url`, `status`, optional `reason`, optional `latencyMs`, optional `catalogVersion`, `checkedAt`.

The monitor authenticates the previous report under the configured timestamp role, increments the report version and retains the highest authenticated catalog version across all runs in `newestCatalogVersion`. Omit it until the first authenticated observation. Expired reports can establish historical floors only. The monitor checks the completed report against the distinct-key threshold before atomic replacement.

Catalog `version` is monotonic. An expired catalog is rejected. Packs listed in the catalog are bound by SHA-256 and byte size. `areaId`, `packId`, and `overlayId` must match `^[a-z0-9][a-z0-9._-]*$` and must contain neither consecutive dots nor a trailing dot. Area IDs and pack IDs are unique within a catalog. Overlay IDs are unique within a pack. The pack ID `index.json` is reserved for discovery.

Publisher keys have `notBefore` / `notAfter`. Revocations may set `invalidatesSignedAfter`. Capabilities are `pack`, `overlay:points`, and `overlay:zones`. A FIPS code is an identity check only and never authorizes coordinates. Pack FIPS identity is the set of 5-digit Census county GEOIDs in `area-names.json`. When a publisher lists FIPS scopes, authorization fails closed unless at least one pack FIPS code matches. Every pack bound, zone vertex, flood-zone vertex, and point must fall inside one publisher bounding box, and the whole geometry must fit in that same box. Authorization includes `flood-zones.json` and every other pack zone geometry, not only `zones.json`.

## Overlays

Overlay payload order: `_type`, `specVersion`, `overlayId`, `packId`, `baseSequenceMin`, `publisherId`, `sequence`, `publishedAt`, `expires`, `operations`, `signatures`.

An `upsert-point` operation is `op`, then `point` (`id`, optional `name`, `coordinates`, `kind`, optional `sourceId`). A `retire-point` operation is `op`, `id`. A `replace-zone` operation is `op`, `zoneId`, `file` (`path`, `bytes`, `sha256`).

An overlay applies only to the named `packId` and only on top of a base pack with `sequence >= baseSequenceMin`. Overlay `sequence` is monotonic. The signed `overlayId` must match the catalog overlay reference. Point operations require the base pack points. Retirement requires the point to exist, and the retired point's location must be inside the publisher scope. An upsert checks publisher scope at the new coordinates and, when a point with that ID already exists, at the previous coordinates as well. Replacement zone files are resolved relative to the overlay's own directory: the path must be relative, must not contain `..` or a leading `/`, and must not collide with root, catalog, pack, or other snapshot files. Replacement bytes are checked against the signed byte length and SHA-256. Merge consumes only the replacement zones parsed from those hash-verified bytes. A zone ID can be replaced only once per overlay. There must be exactly one matching base zone. Both geometries must fit the publisher scope. Each replacement file contains one valid zone with the target ID, a declared source, valid metadata and polygon geometry, and the same hazard and outside-hazard classification. Only the authenticated result for the checked base can be merged. After merge, the 10 m official-point border rule runs again. An official point more than 10 m inside the hazard zone is rejected.

## Pack builder sequences

A signed schemaVersion 3 release requires an explicit `--sequence` or a previous schemaVersion 3 manifest. The builder does not default a signed release to sequence 1. The previous manifest must pass the pack reader’s structural validation and match the target pack ID. When a previous sequence is known, the new sequence must be strictly greater.

## Mirror publication

From a source checkout, run `npm ci` and `npm run build` at the repository root. Use `node packages/mirror/dist/cli.js` wherever an example uses the installed `evacup-mirror` command.

```sh
node packages/mirror/dist/cli.js sync --upstream https://app.evacup.app/ --out ./public --root-pin "$ROOT_PIN"
node packages/mirror/dist/cli.js export --out ./public --to ./upload
```

Use a dedicated path on a filesystem supporting atomic renames, symlinks and advisory locks. Sync and monitor use the `flock` utility with a persistent sibling `.lock` file. The operating system releases the lock on process exit. For filesystem hosting, follow the live `--out` symlink and deny HTTP access to `/mirror-state.json`. Keep the working parent private.

### Publication and recovery

Sync checks paths in a case-insensitive namespace for duplicates, file/directory conflicts and replacements that shadow pack files or overlay documents. It writes a sibling snapshot, rechecks root, catalog, pack and overlay floors, and commits by renaming a relative symlink over the live pointer. During migration of a real directory, the predecessor moves to `.previous` until the symlink commits.

For `--out ./public`, preserve `public.lock`, `.public.publication`, the live link and its snapshot together. The journal records the committed floors independently of the snapshot. Before a swap it also records the new floors, snapshot name and filesystem identities of the staged link and predecessor. The lock marks installations that require this journal. Removing the marker or journal can prevent recovery.

Sync and export check the live target and rollback floors before cleanup. A live link must point directly to its sibling snapshot directory. A basename, a `./` prefix and an absolute path to that directory are supported. Only a matching interrupted first publication can finish a staged rename. Only a matching interrupted migration can restore `.previous`. For pre-journal directory swaps, a single `.previous-<pid>` with valid floors can be recovered only in the absence of any competing snapshot, backup, staged link or managed publication history.

If the link is lost, the snapshot is missing, or the evidence conflicts, recovery stops. Preserve all siblings and restore the last committed snapshot and matching state from a trusted backup. If only the pointer was lost, restore the direct link to the verified committed snapshot. An empty replacement directory cannot reset the floors.

`mirror-state.json` contains positive safe integer `rootVersion` and `catalogVersion`, a `packs` map of pack IDs to `schemaVersion` and `builtAt` with a required positive `sequence` for v3 only, and an `overlays` map from `packId/overlayId` to positive sequences. Only schemas 1, 2 and 3 are valid. Pack and overlay floors survive catalog omissions.

### Export and deployment

For Amazon S3, Cloudflare R2 and GitHub Pages, run `evacup-mirror export --out DIR --to STAGING`. Choose a new directory outside the working tree and its reserved sibling names, with an existing parent. Export holds the lock, copies regular files and directories under the resolved root, excludes the root `mirror-state.json` and rejects nested links and special files. It stages beside the destination. Final installation requires Linux with no-replace rename support and GNU `mv` supporting `--no-copy -nT` so a concurrently created destination is preserved.

Prefer export. A manual `cp -RL DIR/. STAGING/` **copies** `mirror-state.json`. Remove `STAGING/mirror-state.json` before upload. With rsync, exclude the root file using `rsync -aL --exclude=/mirror-state.json DIR/ STAGING/`. Both manual commands follow nested symlinks. Use them only on an inspected, link-free snapshot with sync stopped.

Upload only the completed export to a new versioned prefix or branch. Upload root and directory metadata near the end and `catalog.json` last. Switch traffic using a configured serving or deployment mechanism such as a CloudFront origin path or a Pages deployment of the finished commit. Verify the published `catalog.json` hash after the switch. Never sync-delete the live prefix while clients may be reading it.

The discovery path is `packs/index.json`. For a full v3 area index, the catalog binds its exact bytes with `areasIndex`. Sync validates the index with `parseAreasIndex` and requires one matching area per catalog entry. Each `dir` must resolve to `packs/<packId>/` and defaults to `packs/<areaId>/`. Multi-pack publication requires this binding. Without it, a single-pack catalog produces the existing `bundledDir` format and an empty catalog produces an empty v3 index.

## JSON Schemas

See `docs/schemas/`.

## Test root

Phase 1 bundles only test keys in fixtures. Production root keys wait for an offline ceremony. See [STEWARDSHIP-HANDOFF.md](STEWARDSHIP-HANDOFF.md).
