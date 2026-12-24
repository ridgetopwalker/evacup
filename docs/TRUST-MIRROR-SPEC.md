# EvacUp trust and mirror specification (specVersion 1)

This document is the wire format for signed EvacUp metadata. Hosting a mirror does not grant trust. Clients verify every signed object locally and fail closed.

## Canonical signed payloads

Every new signed object uses a fixed, explicitly listed field order, UTF-8, and no insignificant whitespace. The payload is `JSON.stringify` of that object. Signature **values** are excluded. Each signature contributes only `{alg, keyId}`.

Every new signed object carries `_type` and `specVersion` so a signature for one document type cannot be replayed as another. The schemaVersion 3 pack manifest is the exception: it keeps the existing pack field order and does not add `_type` or `specVersion`. Its signed payload is identified by `schemaVersion` 3.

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

1. `schemaVersion`, `packId`, `region`, `builtAt`
2. `publisherId`, `sequence`, `publishedAt`, `expires`
3. `sources`, `files` (same encoding as v2)
4. `safetyInventory`, `areaNames`
5. `packVersion`, `bounds`, `distribution`, `license`, `attribution`
6. `buildProvenance` (`builderVersion`, `reproducible`, optional `transparencyLogIndex`)
7. `signatures` as `{alg, keyId}` pairs

`sequence` is a positive safe integer from 1 through 9007199254740991, strictly increasing per `packId`. TypeScript, Kotlin, and Swift reject values outside that range. Clients persist the highest accepted sequence per pack and raise that floor only after the signature and every file hash pass. The existing `builtAt` floor remains a second check. A schemaVersion 3 pack is accepted only by a hybrid verifier that checks every algorithm listed for the signing key. An Ed25519-only verifier rejects schemaVersion 3. The pack builder signs schemaVersion 3 only with both Ed25519 and ML-DSA-65.

`expires` does not brick an offline pack. Readers keep the pack usable and report `stale` to the caller.

## Root metadata

`root/<n>.json`, `_type` `evacup-root`. Payload order: `_type`, `specVersion`, `version`, `publishedAt`, `expires`, `steward` (`name`, `contact`), `roles` (`root`, `directory`, `snapshot`, `timestamp`, each `keyIds` then `threshold`), `keys` (object keys sorted by `keyId`), `policy`, `signatures`.

Rotation from version `n` to `n+1`:

- `version` must be exactly `n+1` (no skipping, no downgrade).
- The new root must meet the threshold of root `n` **and** the threshold of root `n+1`.

Root 1 is the pinned trust anchor. Once a valid successor exists, root 1 may be expired. Only the current root's expiry is enforced. Clients persist the highest accepted root version and refuse a shorter chain.

Policy fields:

- `minClientSignaturePolicy` is `ed25519` or `hybrid`. Any other value fails closed.
- `hybrid` requires every signing key to list both Ed25519 and ML-DSA-65.
- `hybridRequiredAfter`, when set, applies that same hybrid requirement once the current time is at or after that timestamp.
- `witnessRequired: true` fails closed in Phase 1. Witness co-signatures are not accepted yet.

## Trust directory, revocations, catalog, mirrors

| Object | `_type` | Signed by |
| --- | --- | --- |
| Trust directory | `evacup-trust-directory` | directory role |
| Revocations | `evacup-revocations` | directory role |
| Catalog | `evacup-catalog` | snapshot role |
| Mirrors report | `evacup-mirrors` | timestamp role |
| Overlay | `evacup-overlay` | publisher key |

Directory payload order: `_type`, `specVersion`, `version`, `publishedAt`, `expires`, `publishers`, `witnesses`, `mirrors`, `signatures`. Each publisher is `publisherId`, `displayName`, `kind`, `domains`, `status`, `keys`, `scopes`, `capabilities`, `witnessRequired`. Each publisher key is `keyId`, `keys`, `notBefore`, `notAfter`, and optional `delegatedBy`. Each mirror is `url`, `operator`.

Revocations payload order: `_type`, `specVersion`, `version`, `publishedAt`, `revoked`, `signatures`. Each revoked entry is `keyId`, `revokedAt`, `reason`, and optional `invalidatesSignedAfter`.

Catalog payload order: `_type`, `specVersion`, `version`, `publishedAt`, `expires`, `directory`, `revocations`, `areas`, `mirrors`, `signatures`. `directory` and `revocations` are `version`, `sha256`, `bytes`. Each area is `areaId`, `packId`, `publisherId`, `sequence`, `manifest`, `overlays`. `manifest` and `mirrors` are `sha256`, `bytes`. Each overlay reference is `overlayId`, `sequence`, `sha256`, `bytes`.

Mirrors payload order: `_type`, `specVersion`, `version`, `publishedAt`, `expires`, `mirrors`, `signatures`. Each mirror entry is `url`, `status`, optional `reason`, optional `latencyMs`, optional `catalogVersion`, `checkedAt`.

Catalog `version` is monotonic. An expired catalog is rejected. Packs listed in the catalog are bound by SHA-256 and byte size. `areaId`, `packId`, and `overlayId` must match `^[a-z0-9][a-z0-9._-]*$` and must not contain `..`.

Publisher keys have `notBefore` / `notAfter`. Revocations may set `invalidatesSignedAfter`. Capabilities are `pack`, `overlay:points`, and `overlay:zones`. A FIPS code is an identity check only and never authorizes coordinates. Every pack bound, zone vertex, and point must fall inside one publisher bounding box, and the whole geometry must fit in that same box.

## Overlays

Overlay payload order: `_type`, `specVersion`, `overlayId`, `packId`, `baseSequenceMin`, `publisherId`, `sequence`, `publishedAt`, `expires`, `operations`, `signatures`.

An `upsert-point` operation is `op`, then `point` (`id`, optional `name`, `coordinates`, `kind`, optional `sourceId`). A `retire-point` operation is `op`, `id`. A `replace-zone` operation is `op`, `zoneId`, `file` (`path`, `bytes`, `sha256`).

An overlay applies only to the named `packId` and only on top of a base pack with `sequence >= baseSequenceMin`. Overlay `sequence` is monotonic. Retirement requires the point to exist, and the retired point's location must be inside the publisher scope. Replacement zone files are checked against the signed byte length and SHA-256, the replacement geometry must fit the publisher scope, and a missing replacement does not silently remove the base zone. After merge, the 10 m official-point border rule runs again. An official point more than 10 m inside the hazard zone is rejected.

## JSON Schemas

See `docs/schemas/`.

## Test root

Phase 1 bundles only test keys in fixtures. Production root keys wait for an offline ceremony. See [STEWARDSHIP-HANDOFF.md](STEWARDSHIP-HANDOFF.md).
