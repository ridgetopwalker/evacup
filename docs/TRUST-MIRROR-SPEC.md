# EvacUp trust and mirror specification (specVersion 1)

This document is the wire format for signed EvacUp metadata. Hosting a mirror does not grant trust. Clients verify every signed object locally and fail closed.

## Canonical signed payloads

Every new signed object uses a fixed, explicitly listed field order, UTF-8, and no insignificant whitespace. The payload is `JSON.stringify` of that object. Signature **values** are excluded. Each signature contributes only `{alg, keyId}`.

Every new signed object carries `_type` and `specVersion` so a signature for one document type cannot be replayed as another.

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

`sequence` is a positive integer, strictly increasing per `packId`. Clients persist the highest accepted sequence per pack and raise that floor only after the signature and every file hash pass. The existing `builtAt` floor remains a second check.

`expires` does not brick an offline pack. Readers keep the pack usable and report `stale` to the caller.

## Root metadata

`root/<n>.json`, `_type` `evacup-root`. Payload order: `_type`, `specVersion`, `version`, `publishedAt`, `expires`, `steward` (`name`, `contact`), `roles` (`root`, `directory`, `snapshot`, `timestamp`, each `keyIds` then `threshold`), `keys` (object keys sorted by `keyId`), `policy`, `signatures`.

Rotation from version `n` to `n+1`:

- `version` must be exactly `n+1` (no skipping, no downgrade).
- The new root must meet the threshold of root `n` **and** the threshold of root `n+1`.

## Trust directory, revocations, catalog, mirrors

| Object | `_type` | Signed by |
| --- | --- | --- |
| Trust directory | `evacup-trust-directory` | directory role |
| Revocations | `evacup-revocations` | directory role |
| Catalog | `evacup-catalog` | snapshot role |
| Mirrors report | `evacup-mirrors` | timestamp role |
| Overlay | `evacup-overlay` | publisher key |

Catalog `version` is monotonic. An expired catalog is rejected. Packs listed in the catalog are bound by SHA-256 and byte size.

Publisher keys have `notBefore` / `notAfter`. Revocations may set `invalidatesSignedAfter`. Capabilities are `pack`, `overlay:points`, and `overlay:zones`. Every pack bounds, zone vertex, and point must fall inside at least one publisher scope (`bbox` or `fips`).

## Overlays

An overlay applies only on top of a base pack with `sequence >= baseSequenceMin`. After merge, the 10 m official-point border rule runs again. An official point more than 10 m inside the hazard zone is rejected.

## JSON Schemas

See `docs/schemas/`.

## Test root

Phase 1 bundles only test keys in fixtures. Production root keys wait for an offline ceremony. See [STEWARDSHIP-HANDOFF.md](STEWARDSHIP-HANDOFF.md).
