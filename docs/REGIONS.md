# Regions and Agency Profiles

EvacUp has no area-specific application code. Region identity, bounding boxes, alert codes, and NTWC coastal text matchers live in JSON data (`packages/core/regions/registry.json`, pack manifests, `sources.json`, and Worker bindings). Unknown regions, states, or agency profiles always fail closed (reject or show no-data with follow-official-instructions guidance) and never fall back to Seaside or DOGAMI.

## Core Region Registry

`@evacup/core` defines the shared region configuration schema and parser in [`packages/core/src/regions.ts`](../packages/core/src/regions.ts):

- `RegionConfig`: route-safe `packId` (`PACK_ID_PATTERN`: `/^[a-z0-9][a-z0-9._-]*$/i`), display `region`, WGS84 `bounds`, two-letter `nwsAreas`, UGC or 6-digit SAME `alertZones`, optional `ntwcSegments` (string pattern groups; core does not compile `RegExp`), and optional official `tsunami.gov` CAP XML `ntwcUrl`.
- `parseRegionRegistry(raw)`: validates `{ version: 1, regions: [...] }` (or a `RegionConfig[]` array), rejecting malformed bounds, invalid codes, untrusted URLs, or duplicate `packId`s.
- `regionFromArea(area)`: maps a validated schema-v3 `AreaIndexEntry` to a `RegionConfig` (`packId = areaId`).
- `bundledRegions`: parsed from [`packages/core/regions/registry.json`](../packages/core/regions/registry.json) (exported via `@evacup/core/regions/registry.json`).

Adding a new region requires only JSON data — demonstrated by [`fixtures/regions/synthetic-harbor-ca.json`](../fixtures/regions/synthetic-harbor-ca.json) and `apps/web/test/fixtures/bay-sample/`.

## SPECIAL CASE: Agency Legal Profiles (`SOURCE_PROFILES`)

The single allowed agency-specific table in core is [`packages/core/regions/source-profiles.json`](../packages/core/regions/source-profiles.json), loaded by [`packages/core/src/source-profiles.ts`](../packages/core/src/source-profiles.ts) and marked `SPECIAL CASE: agency legal profiles (Lawyer-approved text per agency)`:

- Agency disclaimers, zone semantics, and point source lines require Lawyer sign-off and therefore cannot be synthesized from unsigned data.
- Adding a new **agency** profile is a code + Lawyer change. Adding a new **area** under an existing agency profile is data-only.
- Current agency profiles in `SOURCE_PROFILES`:
  - `dogami-or`: state `OR`, origin `dogami`, zone semantics `evacuation-zone`, outside-hazard green tint on, credit heading `"Tsunami evacuation data"`.
  - `wadnr-wa`: state `WA`, origin `wadnr`, zone semantics `modeled-inundation`, outside-hazard green tint off, credit heading `"Tsunami hazard data"`.
- `parseAreasIndex` validates any two-letter `state` (`^[A-Z]{2}$`) and matching `areaId` (`^[a-z]{2}-[\da-f]{12}$`), and requires `disclaimerSet` to name a known profile in `SOURCE_PROFILES` whose `state` and `zoneSemantics` match the entry. Unknown states or profiles are rejected.
- The Python prep mirrors only the published-local brochure subset of the agency table, in `SOURCE_PROFILES_BY_STATE` (`packages/pack-builder/prep/evacup_prep/published_local.py`): today that is `WA` -> `wadnr-wa` only. Oregon is left out on purpose because DOGAMI does not publish brochure points, so tagging an Oregon brochure with `dogami-or` would misattribute it. Unit tests check each entry against `packages/core/regions/source-profiles.json`, assert that `"OR"` is not in `SOURCE_PROFILES_BY_STATE`, and assert that a WA published-local `sources.json` carries `disclaimerSet: "wadnr-wa"` and `zoneSemantics: "modeled-inundation"`. The agency format adapters (`oregon.py`, `washington.py`) carry `SPECIAL CASE: DOGAMI / WA DNR source adapter` headers.

## Source-ID Keyed Point Source Lines (Lawyer Ruling 2026-12-07)

Official evacuation-point source and agency lines in `POINT_SOURCE_PROFILES` (`packages/core/regions/source-profiles.json` and `packages/core/src/source-profiles.ts`, mapped to `apps/web/src/i18n/en.ts`) are keyed strictly by each point's **source ID** — never by state — with **no fallback to DOGAMI**:

| Profile ID | Matched by | Cleared strings (verbatim) |
| --- | --- | --- |
| `dogami-or` | Prefix `o1319-asm-` / `dogami-`, exact `dogami`, or manifest source `disclaimerSet: "dogami-or"` | Source line: `"From DOGAMI tsunami evacuation maps."` |
| `wadnr-ds22-l26` | Prefix `wadnr-l26-` | Source line: `"From Washington Geological Survey tsunami hazard data (Washington DNR)."`<br>Agency line: `"Washington DNR did not make EvacUp and does not endorse it."` |
| `wadnr-brochure-oceanpark-2014` | Exact 4 IDs (`wadnr-brochure-oceanpark-2014-surfside-inn-golf`, `wadnr-brochure-oceanpark-2014-douglas-dr`, `wadnr-brochure-oceanpark-2014-oysterville-stackpole`, `wadnr-brochure-oceanpark-2014-u-st-bay-ave`) | Source line: `"From Washington DNR's tsunami evacuation map for Ocean Park and Vicinity (2014)."`<br>Always paired with: `"Approximate location. Published 2014. Check with local officials for changes."`<br>Agency line: `"Washington DNR did not make EvacUp and does not endorse it."` |
| Unknown / unprofiled source | No match | No source line, no agency line, never falls back to DOGAMI. |

## Shared US States Table and Web Fallbacks

- U.S. state and territory FIPS/USPS/name mappings live in [`packages/core/src/us-states.ts`](../packages/core/src/us-states.ts) and are shared by `@evacup/pack-builder` (Census Gazetteer / county boundaries) and `apps/web` (area picker display names).
- When pack loading fails in production (`bootstrapApp` in `apps/web/src/bootstrap.ts`, called from `main.ts`), the web app routes to `#/no-data` with `createNoAreaAdapter()` (`apps/web/src/adapter/noAreaAdapter.ts`), showing only the no-data / follow-official-instructions view with no mock region, alerts, or official points. `createNoDataAdapter()` (`apps/web/src/adapter/noDataAdapter.ts`) is the equivalent stand-alone no-data adapter (no custom points either).
- Preview builds (`apps/web/scripts/build-preview.mjs`) require `VITE_PACK_DIR` or `bundledDir` in `apps/web/public/packs/index.json`, with no hard-coded default pack path.

## What Intentionally Stays as Data or Test Fixtures

- `packages/core/regions/seaside-or.json` and its `package.json` export: kept through WWD-34a so `@evacup/worker` remains untouched until WWD-34b migrates the Worker to `registry.json`.
- `apps/web/public/packs/index.json` and `apps/web/public/packs/seaside-sample/`: bundled synthetic sample pack data.
- `apps/web/src/adapter/mockData.ts` and `apps/web/src/adapter/mockAdapter.ts`: test and local-development fixtures only (not imported by `main.ts` or `coreAdapter.ts`).
- Seaside data under `fixtures/**` and `**/test/**`: synthetic test fixtures.
- `packages/pack-builder/src/licenses.ts` DOGAMI disclaimer and `apps/web/src/i18n/en.ts` DOGAMI credit strings: agency legal text shown only for the `dogami-or` profile.
- `packages/pack-builder/src/calibration.ts`: dataset-specific notice keyed on `reference.source === "dogami-o-15-02"`.
