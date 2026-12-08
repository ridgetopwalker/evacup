# Published Local Assembly Areas & Candidate Review (Chunk A3)

> **PROPOSAL STATUS:** Every published-local entry currently ships with `lawyerCleared: false` and `proposal: true`. Nothing produced by this pipeline is cleared for public release. Builds using `--distribution public` fail with a non-zero exit code before writing any file.

This document describes the deterministic offline geocoding and candidate-review pipeline for tier-2 published local assembly areas (`kind: "published-local-assembly-area"`, `tier: 2`), specified by `area-rules-v3.md` §4.2, §4.3, §9, and Amendments A1 and A2.

## Ground Rules

- **Never invent points or hand-place coordinates.** Source documents contain agency metadata, verbatim brochure labels, and OSM name/tag queries only. The source validator rejects any `coordinates`, `lat`, `lon`, `lng`, `latitude`, `longitude`, `bbox`, or `bounds` key anywhere in a source document.
- **Keyless local pinned inputs only.** No network calls, no third-party geocoding APIs, and no API keys. Real runs read local SHA-256-pinned Geofabrik `.osm.pbf`, WA DNR DS-22 GeoJSON (`L29`, optional `L28`), and DEM GeoTIFF inputs.
- **Stdlib-only at import time.** `osmium` (pyosmium) and `rasterio` (plus `pyproj` if a DEM is non-WGS84) are imported lazily inside real-data I/O functions only.
- **Deterministic outputs.** Sorted JSON keys, features sorted by `sourceId`, WGS84 coordinates quantized to `1e-7` degrees, and no wall-clock timestamps in any output artifact.
- **Terminology and legal-text placeholders.** Washington modeled extents are always called `modeled flooding area` or `tsunami hazard area`. Attribution uses the B1 placeholder key family (`published-local.attribution.wadnr-oceanpark-2014`), never invented legal prose.

## Source Document Format

Source documents live under `pack-inputs/published-local-points/<state>/<docId>.json`. The first document is [`wadnr-brochure-oceanpark-2014.json`](../pack-inputs/published-local-points/wa/wadnr-brochure-oceanpark-2014.json) for Washington DNR *Tsunami Evacuation, Ocean Park and Vicinity* (July 2014, PDF SHA-256 `2fb3ad967e3fd1b283eb631b942a718e804ff5dfe2a8de4a6248260ee3bcf00b`):

1. `wadnr-brochure-oceanpark-2014-surfside-inn-golf` — `"Surfside Inn and Golf Course parking areas"` (`osm-feature-centroid`)
2. `wadnr-brochure-oceanpark-2014-douglas-dr` — `"Douglas Drive along both sides of the street"` (`osm-way-extent`)
3. `wadnr-brochure-oceanpark-2014-oysterville-stackpole` — `"the intersection of Oysterville and Stackpole Roads"` (`osm-intersection`)
4. `wadnr-brochure-oceanpark-2014-u-st-bay-ave` — `"U Street south of Bay Avenue along both sides of the street"` (`osm-way-extent`)

### Runtime Search Bounds (`searchBounds`)

Rather than storing coordinates in the source file, `searchBounds` names OSM `place=*` features (`Ocean Park`, `Oysterville`, and optional `Surfside` / `Surfside Estates`). At run time, `resolve_search_bounds()` locates the unique compact spatial cluster of those features in the pinned PBF, expands the bounding box by `searchBoundsBufferM` (proposed `2500 m`), and records the derived box and matched OSM place IDs in `candidate-review.json` and `candidate-review.md`.

### Score Passthrough Hook (v3 §4.3)

Each entry carries `score: null` (or a validated `{rubricId, rubricVersion, value, components}` object). Chunk A3 implements no scoring logic; scoring remains reserved for the separate rubric effort.

## OSM Geocoding Methods (`osm_geocode.py`)

Street-name matching is case-insensitive, whitespace-normalized, restricted to `highway=*` ways, and applies suffix equivalence (`Road`/`Rd`, `Drive`/`Dr`, `Street`/`St`, `Avenue`/`Ave`, `Place`/`Pl`, `Lane`/`Ln`) on `name` (`alt_name`/`old_name` off by default via `allowAltNameMatch`).

- **`osm-intersection`**: Finds nodes shared by matched ways for both street names inside the derived search bounds. One shared node yields that node; multiple shared nodes all within `intersectionClusterM` (proposed `25 m`) select the smallest OSM node ID and record the cluster; zero matches or wider spread raise `GeocodeError`.
- **`osm-way-extent`**: Chains all matched `highway=*` segments inside the bounds into one simple open `LineString` starting from the degree-1 end node with the smaller OSM node ID. Disconnected chains (two separate same-named streets), branches, or loops raise `GeocodeError`. Stretch limits select either `full-way` (Douglas Drive) or `from-intersection-direction` (U Street south of Bay Avenue, choosing the side with lower end latitude). The routing point is the geodesic midpoint of the stretch; the stretch itself is stored in `extent`. A separate **proposal-only** report (`highestOutOfExtentNodeProposal`, `proposalOnly: true`, `needsV3Amendment: true`) records the highest out-of-extent stretch node per `evac-point-rubric.md` §5.3 without altering the routing point.
- **`osm-feature-centroid`**: Locates named anchor features (`Surfside Golf Course` with `leisure=golf_course`, and `Surfside Inn` if mapped in OSM), then matches closed ways or multipolygon relations tagged `amenity=parking` that intersect or lie within `parkingNearM` (proposed `60 m`) of any matched anchor. The routing point is the area centroid of the largest matched parking lot (ties broken by smallest numeric OSM ID), snapped to the nearest `highway=*` way node within `snapMaxM` (proposed `30 m`) that is not `access=private|no` and lies inside or on the boundary of a matched `amenity=parking` lot (otherwise retaining the lot centroid so the point always sits on a matched parking feature). `extent` holds all matched parking lots as a canonical `MultiPolygon`, and `uncertaintyM` is the maximum distance from the routing point to the chosen lot's boundary. Zero parking matches raise `GeocodeError` with **no fallback** to the golf-course centroid.

## Candidate Review Checks (`candidate_review.py`, v3 §9 + A1/A2)

Thresholds live in [`packages/pack-builder/prep/params/candidate-checks.v1.json`](../packages/pack-builder/prep/params/candidate-checks.v1.json); every parameter carries `"status": "proposed"` and its v3/rubric citation.

| Check | Evaluated Facts & Flags |
| --- | --- |
| `outsideHazard` | Inside/outside WA modeled flooding area (`L29`, plus optional `L28` or `"not-provided"`), signed distance to nearest edge in local equirectangular metres, fraction of `extent` outside hazard, and `edgeAmbiguous` when `|distance| < uncertaintyM`. Sets `insideModeledHazard`. Fails closed when no usable hazard polygons load: `insideModeledHazard` is `null` in review JSON (omitted from GeoJSON feature `properties`, matching `@evacup/core`'s `boolean \| undefined`), `status: "unknown"`, and the production CLI exits non-zero before writing any file. Per Amendments A1/A2, sitting inside the modeled flooding area **never** excludes a point. |
| `elevationMargin` | Bilinear NAVD88 metre DEM sample at the point, min/max along `extent` every `extentSampleM` (proposed `10 m`), DEM at the nearest hazard edge and difference, and `below15mASL` (`< 15 m`). Out-of-raster or nodata returns `null` (never `0`) and marks `status: "unknown"` (never qualifies on elevation per A2.1). |
| `walkAccess` | Reports `status: "pending-graph"` for walk reachability and `t` at `1.1` / `0.8 m/s` (deferred to B2), and evaluates foot (`foot`/`access` not `no`/`private`, not `highway=motorway`) and vehicle access on snapped ways. For `osm-feature-centroid` lots with no snapped road node inside the lot, inspects `highway=*` ways touching or within `parkingAccessSearchM` (`30 m`) of the lot extent; if no nearby highway way is mapped in OSM (and the lot itself does not explicitly forbid all access), marks access unknown (`snappedWayAllowsFoot: null`, `snappedWayAllowsVehicle: null`, verdict `doubtful`), never `reject`. |
| `groundHazards` | Max DEM slope within `50 m` (flag `> 30%`), OSM `natural=water|wetland` or `waterway=*` within `100 m`, and `power=line` within `15 m` of the point or extent. |
| `capacity` | Matched parking area (`m²`) or road stretch length (`m`); `perEvacueeFlag: "pending-cells"` (deferred to B2). |
| `accessRights` | Flags `access=private`, `access=no`, or `access=customers` (`permission may be needed`) on matched features or snapped ways, alongside the brochure private-property permission notice. |
| `emergencyAccess` | For `osm-way-extent`: reports `gatheringOnRoadway: true` and flags dead-end stretch endpoints not connected to another `highway=*` way. For `osm-feature-centroid`: counts distinct `highway=*` ways within `30 m` (flags `< 2`). |
| `ves` | Always `"not-applicable"`. |

### Verdict Rules

- **`reject`**: Only if the entry failed unique geocoding, or has **neither** a walking path **nor** vehicle access (Amendment A1).
- **`doubtful`**: Any check raised a flag or `"unknown"` status (excluding B2-deferred `"pending-graph"` / `"pending-cells"`).
- **`accept`**: All checks passed cleanly.

Owner-confirmed entries remain listed for Sean's review regardless of verdict (v3 §9.4); per-person target eligibility runs on-device via `packages/core/src/rules/in-extent-target.ts`.

## CLI Usage & Outputs

```sh
PYTHONPATH=packages/pack-builder/prep python -m evacup_prep published-local \
  --doc pack-inputs/published-local-points/wa/wadnr-brochure-oceanpark-2014.json \
  --pbf /path/to/washington-latest.osm.pbf \
  --hz /path/to/wa-ds22-l29.geojson \
  --dem /path/to/usgs-3dep-13-oceanpark.tif \
  --out /path/to/out/oceanpark-published-local \
  --distribution local \
  --pins /path/to/pins.json
```

Required flags include `--pins <pins.json>`, which must supply expected SHA-256 digests (and optional `bytes`, plus optional `source` / `extractTimestamp` metadata for OSM) for every production input (`pbf`, `hz`, `dem`, `doc`, and `hzL28` whenever `--hz-l28` is passed). Missing pins, pin mismatches, unreadable/empty hazard GeoJSON inputs, or `--distribution public` with any `lawyerCleared: false` entry all exit non-zero before writing any file.

Optional flags: `--hz-l28 <l28.geojson>` and `--params <candidate-checks.v1.json>`.

Outputs written to `--out`:
- `published-local-points.geojson`: One `Feature` per geocoded entry (`kind: "published-local-assembly-area"`, `tier: 2`, `lawyerCleared: false`, `proposal: true`, `score: null`, `attributionKey`, `insideModeledHazard` when known / omitted when unknown, `candidateReview`, `extent`, `osmIds`, `uncertaintyM`).
- `candidate-review.json`: Machine-readable audit of all entries (geocoded and not-geocoded), runtime-derived `searchBounds`, `osmProvenance`, and summary counts.
- `candidate-review.md`: Human-readable proposal review table for Sean including OSM ODbL attribution, extract source/timestamp, and PBF SHA-256.
- `sources.json`: SHA-256 digests and byte lengths for every input and output artifact, `pinsVerified` / `pinsSha256`, brochure `attributionKey`, and `osm` licence/provenance (`© OpenStreetMap contributors`, `ODbL 1.0`, `https://www.openstreetmap.org/copyright`, `extractSource`, `extractTimestamp` from PBF header or pins, `fileName`, `sha256`, `bytes`).

## Real-Data Opt-In Test

`test_real_data_ocean_park` in `packages/pack-builder/prep/tests/test_published_local.py` skips cleanly when `EVACUP_REAL_PUBLISHED_LOCAL_CONFIG` is unset. When pointed to a JSON file containing local paths (`pbf`, `hz`, optional `hzL28`, `dem`, and required `pins`), it runs the full CLI in `local` mode and asserts structural invariants only (never hard-coded coordinates), including verifying against the loaded OSM data that the Surfside point lies strictly on a matched `amenity=parking` feature and not on the golf course centroid.
