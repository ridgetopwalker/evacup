# Pack Input Preparation Scripts (`evacup_prep`)

`packages/pack-builder/prep/evacup_prep/` is the shared Python 3.12+ vector and DEM-resampling input-preparation package for Oregon (DOGAMI, chunk A1) and Washington (WA DNR / WGS Digital Data Series 22, chunk A2). It generalizes the legacy single-region Oregon DOGAMI vector prep (`prep_dogami.py`) and settings (`pack_settings.py`) into a region-neutral, deterministic pipeline and adds Washington DS-22 vector prep plus WA_South 3 m -> 5 m DEM resampling. (Other legacy scripts such as OSM `ways`, `wave-arrival`, and full `elevation.json` / hillshade / topo generation remain outside the scope of this module.)

All transformation, clipping, geometry validation, filtering, grid-math, and provenance functions use the **Python standard library only**, so the full unit-test suite runs on machines without GDAL, Fiona, Rasterio, or Shapely. Optional GIS packages are imported lazily inside the real-archive file-I/O and GEOS repair functions only.

## Running unit tests (stdlib only)

From the repository root:

```sh
python -m unittest discover -s packages/pack-builder/prep/tests -t packages/pack-builder/prep -v
```

Real-data end-to-end tests (`test_real_data_oregon_prep_end_to_end` and `test_real_data_washington_prep_end_to_end`) are automatically skipped unless `EVACUP_REAL_PREP_CONFIG` is set to a real pack config JSON file on a GDAL-equipped machine. When enabled, they load the file pointed to by `EVACUP_REAL_PREP_CONFIG` directly, require a pinned `realDataExpectations` block in that config, run `run_oregon_prep()` or `run_washington_prep()` into a temporary directory, assert the intended archive-input mode (`.shp` / `.gdb`), verify literal expected feature counts, IDs, and quantized-geometry/bounds checks plus `sources.json` digests, and (for WA when `wa_dem_3m` is configured) run `resample_wa_dem_3m_to_5m()` and reopen the output GeoTIFF via lazy `rasterio` to verify CRS, transform, dimensions, valid-data coverage, and independently established sample elevation values.

## CLI usage

Run the package from `packages/pack-builder/prep` (or with `PYTHONPATH=packages/pack-builder/prep`):

```sh
# Oregon (DOGAMI OTGC-1.0 L12, O-13-19, optional O-15-02 -> writes GeoJSON + sources.json)
PYTHONPATH=packages/pack-builder/prep python -m evacup_prep oregon --config /path/to/or-config.json --out /path/to/prepared

# Washington (WA DNR DS-22 L29, L28 from FileGDB, L26, optional L20 -> writes GeoJSON + sources.json)
PYTHONPATH=packages/pack-builder/prep python -m evacup_prep washington --config /path/to/wa-config.json --out /path/to/prepared

# Inspect WA 5 m bilinear resample grid metadata (stdlib only)
PYTHONPATH=packages/pack-builder/prep python -m evacup_prep wa-dem-grid --config /path/to/wa-config.json

# Resample WA_South 3 m GeoTIFF to 5 m bilinear grid (requires rasterio + numpy)
PYTHONPATH=packages/pack-builder/prep python -m evacup_prep wa-dem-resample \
  --config /path/to/wa-config.json \
  --src /path/to/WA_South_GCS_3m_NAVDm.tif \
  --dst /path/to/WA_South_GCS_5m_NAVDm.tif
```

If `--config` is omitted, the CLI reads `EVACUP_PACK_CONFIG`. Both `oregon` and `washington` subcommands deterministically write `sources.json` alongside `zones.geojson`, `safe-points.geojson`, and optional `routes.geojson`.

## Environment variables

| Variable | Required | Role |
| --- | --- | --- |
| `EVACUP_PACK_CONFIG` | Yes (unless `--config` is passed) | Path to the JSON pack preparation config (absolute, or relative to `EVACUP_PACK_ROOT`). No default region exists. |
| `EVACUP_PACK_ROOT` | No (defaults to cwd) | Base directory used to resolve relative paths in `EVACUP_PACK_CONFIG` and `paths`. |
| `EVACUP_REAL_PREP_CONFIG` | No | Opt-in path to a real-data pack config JSON for end-to-end GIS tests in `unittest`; tests skip cleanly when unset. |

## Config format (`EVACUP_PACK_CONFIG`)

No single-region defaults remain in `evacup_prep.settings`. Every config must supply `region`, `domain` (a `[west, south, east, north]` WGS84 bounding box, or `{"bounds": [W, S, E, N], ...}`), `paths`, and `sources` (pinned source metadata written into `sources.json`).

### Oregon example (A1)

```json
{
  "region": "Cannon Beach - Arch Cape, Oregon",
  "state": "OR",
  "domain": [-124.0, 45.775, -123.92, 45.925],
  "assemblyMap": ["Cannon Beach", "Arch Cape"],
  "paths": {
    "dogami_zones": "inputs/dogami-otgc1-layer12.geojson",
    "dogami_assembly_areas": "inputs/o1319/Assembly_Areas.shp"
  },
  "sources": {
    "retrievedAt": "2026-12-05T00:00:00Z",
    "zones": {
      "id": "dogami-otgc1-l12",
      "dataset": "DOGAMI OTGC-1.0 layer 12",
      "version": "1.0",
      "license": "Public Domain",
      "attribution": "Oregon Department of Geology and Mineral Industries (DOGAMI)",
      "pinnedUrl": "https://example.org/dogami-otgc1-l12-20261205.geojson",
      "archivePath": "archives/dogami-otgc1-layer12.geojson"
    },
    "safePoints": {
      "id": "dogami-o1319",
      "dataset": "DOGAMI O-13-19 Assembly Areas",
      "version": "2013",
      "license": "Public Domain",
      "attribution": "Oregon Department of Geology and Mineral Industries (DOGAMI)",
      "pinnedUrl": "https://example.org/o1319-2013.zip",
      "archivePath": "archives/o1319.zip",
      "archiveSha256": "<64-hex-sha256-of-pinned-o1319-zip>",
      "archiveBytes": 1234567
    }
  }
}
```

- `assemblyMap` accepts a list of map names (e.g. `["Cannon Beach", "Arch Cape"]` or `["Lincoln City North", "Lincoln City South"]`) or `"*"` in area-generator mode (every map intersecting the domain).
- `o1502_routes_gdb` (or `routes_gdb` / `routes`) is **optional**. When absent from `paths`, routes preparation is skipped cleanly with no `routes.geojson` written and no error. When present, `sources.routes` must also be supplied.
- Every emitted Oregon assembly point carries `sourceId: "o1319-asm-<OBJECTID>"`, `tier: 1`, `kind: "assembly-area"`, `official: true`, and `origin: "dogami"`.
- Zones map DOGAMI `Tsunami_Region` values to `tsunamiSource: "local"`, `tsunamiSource: "distant"`, or `outsideHazard: true`, with `zoneSemantics: "evacuation-zone"` and `origin: "dogami"`.
- **Behavioral difference from legacy `prep_dogami.py`:** `evacup_prep.oregon` clips zone and route geometries to `domain` bounds (whereas the legacy script retained full intersecting geometries), so exact byte/geometry parity with the legacy script is not claimed.

### Washington example (A2)

```json
{
  "region": "Long Beach Peninsula, Washington",
  "state": "WA",
  "domain": [-124.08, 46.28, -123.98, 46.66],
  "waL29InputMode": "gdb",
  "waL28InputMode": "gdb",
  "waLayers": {
    "l29": "Tsunami_Inundation_Cascadia_L1",
    "l28": "Tsunami_Inundation_Alaska_M92",
    "l26": "Assembly_Areas",
    "l20": "Routes"
  },
  "paths": {
    "wa_gdb": "inputs/ger_portal_tsunami_hazard.gdb"
  },
  "sources": {
    "retrievedAt": "2026-12-05T00:00:00Z",
    "zones": {
      "id": "wadnr-ds22-hazard-areas",
      "dataset": "WA DNR WGS DS-22 L29/L28",
      "version": "2.4",
      "license": "WA DNR Open Data",
      "pinnedUrl": "https://fortress.wa.gov/dnr/geologydata/publications/data_download/ger_portal_tsunami_hazard.zip",
      "archivePath": "archives/ger_portal_tsunami_hazard.zip",
      "archiveSha256": "<64-hex-sha256-of-pinned-zip>",
      "archiveBytes": 2415919104
    },
    "safePoints": {
      "id": "wadnr-ds22-assembly-areas",
      "dataset": "WA DNR WGS DS-22 L26",
      "version": "2.4",
      "license": "WA DNR Open Data",
      "pinnedUrl": "https://fortress.wa.gov/dnr/geologydata/publications/data_download/ger_portal_tsunami_hazard.zip",
      "archivePath": "archives/ger_portal_tsunami_hazard.zip",
      "archiveSha256": "<64-hex-sha256-of-pinned-zip>",
      "archiveBytes": 2415919104
    }
  }
}
```

- **L29** (Cascadia M9.0 L1) maps to `tsunamiSource: "local"`; **L28** (Alaska M9.2) maps to `tsunamiSource: "distant"`. Both carry `zoneSemantics: "modeled-inundation"` and `origin: "wadnr"`. There is no Outside-Hazard tier in Washington.
- **L28 FileGDB driver & provenance enforcement:** `waL28InputMode` **must be `"gdb"`** (never server-generalized REST). In `run_washington_prep()`, non-GeoJSON L28 inputs have their actual Fiona driver (`src.driver`) verified as an authentic Esri FileGDB driver (`OpenFileGDB` or `FileGDB`); any other driver (e.g., `GPKG`, `ESRI Shapefile`) or pre-extracted `.geojson` is rejected before any output is written unless accompanied by hash-verified `waL28GdbProvenance` (`sourceFormat: "filegdb"`, `gdbArchivePath`, `gdbArchiveSha256`, `gdbArchiveBytes`, `gdbLayer`, `extractedTool`, `extractedAt`, and `extractedGeojsonSha256` / `extractedFileSha256` verified against the actual file digest on disk). Both L29 and L28 input modes and provenance are recorded in `sources.json`.
- **Separate archive pins and extracted-input pins:** Every entry in `sources.json` records `archivePath`, `archiveSha256`, and `archiveBytes` strictly for the upstream archive artifact named by `archivePath` (hashed directly when that archive file exists on disk, or explicitly configured when stored separately — never substituted with an extracted file's digest). Extracted or read datasets are recorded separately under `extractedInput` (or `pinnedInputs` for WA zones) with `fromArchivePath`, `fromArchiveSha256`, `fromArchiveBytes`, dataset path, and either file digest (`sha256`/`bytes`), shapefile sidecar component digests (`componentFiles` covering `.shp`, `.dbf`, `.shx`, `.prj`, `.cpg`), or FileGDB layer/driver selectors (`format: "filegdb"`, `driver`, `gdbLayer`/`gdbLayers`). Unpinned `.gdb` directories and multi-file shapefiles without complete archive provenance are rejected before writing any output.
- **Mandatory GDB layer selectors and validation:** Whenever any WA dataset is read from a multi-layer archive (such as `.gdb`), `waLayers` **must** supply explicit, distinct layer names for each configured dataset (`l29`, `l28`, `l26`, and `l20` when `wa_l20` is set). Layer existence, geometry type (Polygon/MultiPolygon for L29/L28, Point for L26, LineString/MultiLineString for L20), and required fields (`SITE_TYPE` and `SITE_NAME`/`NAME` for L26) are validated before writing outputs.
- **L26** is filtered strictly to `SITE_TYPE == "Post-tsunami assembly area"` and emits `sourceId: "wadnr-l26-<OBJECTID>"`, `tier: 1`, `kind: "assembly-area"`, `official: true`, `origin: "wadnr"`. Other site types (fire stations, hospitals, police, sirens) are excluded.
- **L20** (`wa_l20`) is optional; when absent from `paths`, routes are skipped with no error. When present, `sources.routes` must be supplied.
- **WA terminology guard:** `"evacuation zone"` is never written in WA layer names, properties, or `sources.json` metadata. WA `sources` config must use `attributionKey` (defaulting to `wa.attribution.ds22.*`) rather than raw `attribution` prose; final legal wording is wired per Lawyer clearance. `run_washington_prep()` writes `sources.json` with SHA-256 digests of every emitted file, `disclaimerSet: "wadnr-wa"`, `zoneSemantics: "modeled-inundation"`, `inputMode`, and pinned input provenance.
- **WA_South 3 m -> 5 m intermediate DEM resample:** `compute_wa_5m_grid_spec()` computes a deterministic north-up `EPSG:4326` bilinear resample grid at `step_deg = 0.00005` (nominal ~5 m intermediate grid: ~5.56 m N-S x ~3.83 m E-W at 46.5 deg N), using the `prep_elev.py` pixel-center convention (`pad = 3`, pixel centers at `lon0 = W - pad * step` and `lat_top = N + pad * step`, top-left pixel-corner origin `(lon0 - step / 2, lat_top + step / 2)` rounded to 7 decimals). This intermediate 5 m raster is distinct from the later `0.0001` deg (~11.1 x 7.65 m) Oregon routing elevation grid (whose legacy `prep_elev.py` origin rounds to 6 decimals; for common snapped bounds every other fine center coincides with a coarse center, though pixel edges and padding extents differ).

## Geometry validity and determinism guarantees

- **Quantize-then-validate / repair (v3 §2 item 2):** Polygon coordinates are quantized to `1e-7` degrees (2D `[lon, lat]`, `-0.0` normalized to `0.0`) **before** topology validation and clipping.
- **No silent hazard loss:** The stdlib validator checks exact integer-grid topology across the **entire** Polygon or MultiPolygon (self-intersections / bow-ties, spikes, zero-area rounding collapses, holes rounding onto exterior edges, overlapping/nested holes, and MultiPolygon cross-component overlap, shared boundary edges, or nesting) both before and after clipping, raising `InvalidGeometryError` instead of silently dropping hazard coverage or emitting invalid geometry. Real GIS file runs (`.gdb`, or when `useShapelyRepair: true` is set) lazily route the complete quantized geometry through GEOS/Shapely `make_valid` while retaining all polygonal lobes. Polygon clipping and rim reconstruction use exact rational (`fractions.Fraction`) arithmetic on the quantized grid rather than floating-point tolerances, preventing small-scale diagonal polygons from being silently discarded.
- **Canonical ordering:** Exterior rings are oriented counter-clockwise, holes clockwise, every ring is rotated to start at its lexicographically smallest `[lon, lat]`, holes and MultiPolygon parts are sorted lexicographically, and FeatureCollections are sorted by ascending lexicographic string `id` (`sourceId`).
- **Canonical prepared-geometry invariance vs. provenance determinism:**
  - All prepared `.geojson` outputs (`zones.geojson`, `safe-points.geojson`, `routes.geojson`) are serialized with `sort_keys=True`, compact separators `("," , ":")`, UTF-8 encoding, and a trailing newline. Shuffled features, rotated rings, reversed windings, and reordered MultiPolygon parts produce **byte-identical prepared `.geojson` files** and identical prepared-output SHA-256 digests.
  - `sources.json` uses the same canonical JSON serialization and is **byte-identical across repeated runs over identical pinned input bytes**. Because `sources.json` intentionally records raw input and archive SHA-256 digests (and byte lengths), changing raw input bytes—even via a semantically equivalent feature shuffle or ring rotation—legitimately changes the recorded raw input hash in `sources.json`, while the prepared `.geojson` output bytes and prepared-output `sha256` remain unchanged.

## GIS dependencies needed for real-data runs

Unit tests and GeoJSON-to-GeoJSON preparation require only **Python 3.12+**. For real upstream archives (Shapefiles, Esri FileGDBs, and GeoTIFFs), install the following in a dedicated preparation virtualenv on the prep machine:

| Component | Used by | Purpose |
| --- | --- | --- |
| **GDAL** (with **OpenFileGDB** driver) | `oregon.py`, `washington.py` | Reading Esri `.gdb` archives (DOGAMI O-15-02, WA DNR DS-22 L28/L29/L26/L20) and GeoTIFF metadata. |
| **Fiona** | `oregon.py`, `washington.py` | Listing/validating GDB layers and reading O-13-19 `.shp` and FileGDB vector layers. |
| **pyproj** | `oregon.py`, `washington.py` | Reprojecting Oregon State Plane (`EPSG:2994`) and WA GDB CRS layers to `EPSG:4326`. |
| **Shapely** (with GEOS) | `common.py`, `oregon.py`, `washington.py` | Applying coordinate transforms and running GEOS `make_valid` after `1e-7` deg quantization on real GIS polygon layers. |
| **Rasterio** + **NumPy** | `washington.py` (`resample_wa_dem_3m_to_5m`) | Bilinear resampling of `WA_South_GCS_3m_NAVDm.tif` onto the deterministic nominal 5 m intermediate WGS84 grid. |

## Published Local Assembly Areas (A3)

`evacup_prep` also provides the `published-local` subcommand (`osm_geocode.py`, `candidate_review.py`, `published_local.py`) for geocoding agency brochure assembly areas from a local SHA-256-pinned OSM `.osm.pbf` and running v3 §9 candidate-review checks with Amendments A1 and A2. See [`docs/PUBLISHED-LOCAL-POINTS.md`](./PUBLISHED-LOCAL-POINTS.md) for the full source schema, geocoding rules, proposed threshold citations (`params/candidate-checks.v1.json`), and output formats.

```sh
PYTHONPATH=packages/pack-builder/prep python -m evacup_prep published-local \
  --doc pack-inputs/published-local-points/wa/wadnr-brochure-oceanpark-2014.json \
  --pbf /path/to/washington-latest.osm.pbf \
  --hz /path/to/wa-ds22-l29.geojson \
  --dem /path/to/dem-navd88.tif \
  --out /path/to/out/oceanpark-published-local \
  --distribution local \
  --pins /path/to/pins.json
```

- **Public-distribution gate:** `--distribution public` exits non-zero before writing any file whenever any entry carries `lawyerCleared: false`. Non-public proposal runs use `--distribution local` or `--distribution preview`.
- **Required pin enforcement:** `--pins <pins.json>` is required for every production run and verifies expected SHA-256 digests (and byte lengths when supplied) for `pbf`, `hz`, `dem`, `doc`, and `hzL28` (when `--hz-l28` is passed) plus optional `params` before writing any output; all input/output digests and OSM ODbL licence/provenance (`© OpenStreetMap contributors`, `ODbL 1.0`, `https://www.openstreetmap.org/copyright`, extract source, and PBF header or pin timestamp) are written to `sources.json` and `candidate-review.md`.
- **Fail-closed hazard checks:** Unreadable or empty hazard GeoJSON inputs fail closed before writing outputs; in-memory runs with no hazard polygons treat `insideModeledHazard` as unknown (omitted in GeoJSON properties, `null` in review JSON, `UNKNOWN` in Markdown, verdict `doubtful`), never `false`.
- **Lazy GIS dependencies:** Real-data runs lazily import **`osmium`** (pyosmium) for reading `.osm.pbf` files and PBF headers, and **`rasterio`** (plus **`pyproj`** if the DEM CRS is not EPSG:4326) for bilinear NAVD88 metre DEM sampling. Unit tests run with the Python standard library only (including stubbed reader tests in `test_readers.py`).
- **Opt-in real-data test:** Set `EVACUP_REAL_PUBLISHED_LOCAL_CONFIG` to a JSON file of local input paths (`pbf`, `hz`, optional `hzL28`, `dem`, and required `pins`) to enable `test_real_data_ocean_park`; the test skips cleanly when the variable is unset.

