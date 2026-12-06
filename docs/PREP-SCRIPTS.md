# Pack Input Preparation Scripts (`evacup_prep`)

`packages/pack-builder/prep/evacup_prep/` is the shared Python 3.12+ input-preparation package for Oregon (DOGAMI, chunk A1) and Washington (WA DNR / WGS Digital Data Series 22, chunk A2). It replaces the legacy single-region laptop scripts with a region-neutral, deterministic pipeline.

All transformation, clipping, filtering, grid-math, and provenance functions use the **Python standard library only**, so the full unit-test suite runs on machines without GDAL, Fiona, Rasterio, or Shapely. Optional GIS packages are imported lazily inside the real-archive file-I/O functions only.

## Running unit tests (stdlib only)

From the repository root:

```sh
python -m unittest discover -s packages/pack-builder/prep/tests -t packages/pack-builder/prep -v
```

Real-data configuration hooks are automatically skipped unless `EVACUP_REAL_PREP_CONFIG` is set.

## CLI usage

Run the package from `packages/pack-builder/prep` (or with `PYTHONPATH=packages/pack-builder/prep`):

```sh
# Oregon (DOGAMI OTGC-1.0 L12, O-13-19, optional O-15-02)
PYTHONPATH=packages/pack-builder/prep python -m evacup_prep oregon --config /path/to/or-config.json --out /path/to/prepared

# Washington (WA DNR DS-22 L29, L28 from FileGDB, L26, optional L20)
PYTHONPATH=packages/pack-builder/prep python -m evacup_prep washington --config /path/to/wa-config.json --out /path/to/prepared

# Inspect WA 5 m bilinear resample grid metadata (stdlib only)
PYTHONPATH=packages/pack-builder/prep python -m evacup_prep wa-dem-grid --config /path/to/wa-config.json

# Resample WA_South 3 m GeoTIFF to 5 m bilinear grid (requires rasterio + numpy)
PYTHONPATH=packages/pack-builder/prep python -m evacup_prep wa-dem-resample \
  --config /path/to/wa-config.json \
  --src /path/to/WA_South_GCS_3m_NAVDm.tif \
  --dst /path/to/WA_South_GCS_5m_NAVDm.tif
```

If `--config` is omitted, the CLI reads `EVACUP_PACK_CONFIG`.

## Environment variables

| Variable | Required | Role |
| --- | --- | --- |
| `EVACUP_PACK_CONFIG` | Yes (unless `--config` is passed) | Path to the JSON pack preparation config (absolute, or relative to `EVACUP_PACK_ROOT`). No default region exists. |
| `EVACUP_PACK_ROOT` | No (defaults to cwd) | Base directory used to resolve relative paths in `EVACUP_PACK_CONFIG` and `paths`. |
| `EVACUP_REAL_PREP_CONFIG` | No | Opt-in gate for real-data test hooks in `unittest`; tests skip cleanly when unset. |

## Config format (`EVACUP_PACK_CONFIG`)

No single-region defaults remain in `evacup_prep.settings`. Every config must supply `region` and `domain` (a `[west, south, east, north]` WGS84 bounding box, or `{"bounds": [W, S, E, N], ...}`), plus `paths`.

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
  }
}
```

- `assemblyMap` accepts a list of map names (e.g. `["Cannon Beach", "Arch Cape"]` or `["Lincoln City North", "Lincoln City South"]`) or `"*"` in area-generator mode (every map intersecting the domain).
- `o1502_routes_gdb` (or `routes_gdb` / `routes`) is **optional**. When absent from `paths`, routes preparation is skipped cleanly with no `routes.geojson` written and no error.
- Every emitted Oregon assembly point carries `sourceId: "o1319-asm-<OBJECTID>"`, `tier: 1`, `kind: "assembly-area"`, `official: true`, and `origin: "dogami"`.
- Zones map DOGAMI `Tsunami_Region` values to `tsunamiSource: "local"`, `tsunamiSource: "distant"`, or `outsideHazard: true`, with `zoneSemantics: "evacuation-zone"` and `origin: "dogami"`.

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
  }
}
```

- **L29** (Cascadia M9.0 L1) maps to `tsunamiSource: "local"`; **L28** (Alaska M9.2) maps to `tsunamiSource: "distant"`. Both carry `zoneSemantics: "modeled-inundation"` and `origin: "wadnr"`. There is no Outside-Hazard tier in Washington.
- **L28 input mode:** `waL28InputMode` **must be `"gdb"`** (extracted locally from the pinned FileGDB, never server-generalized REST). Passing `"rest"` for L28 raises a `ValueError`. Both L29 and L28 input modes are recorded in `sources.json` and feature properties.
- **L26** is filtered strictly to `SITE_TYPE == "Post-tsunami assembly area"` and emits `sourceId: "wadnr-l26-<OBJECTID>"`, `tier: 1`, `kind: "assembly-area"`, `official: true`, `origin: "wadnr"`. Other site types (fire stations, hospitals, police, sirens) are excluded.
- **L20** (`wa_l20`) is optional; when absent from `paths`, routes are skipped with no error.
- **WA terminology guard:** `"evacuation zone"` is never written in WA layer names, properties, or `sources.json` metadata. `build_wa_sources()` writes SHA-256 digests, `disclaimerSet: "wadnr-wa"`, and attribution text keys (`wa.attribution.ds22.*`) whose final wording is wired per Lawyer clearance.
- **WA_South 3 m -> 5 m DEM resample:** `compute_wa_5m_grid_spec()` computes a deterministic north-up `EPSG:4326` bilinear resample grid aligned to the Oregon `prep_elev.py` convention (`step_deg = 0.00005`, an exact 2x refinement of the Oregon `0.0001` deg elevation grid, with `pad = 3`, pixel centers at `lon0 = W - pad * step` and `lat_top = N + pad * step`, and top-left pixel-corner origin `(lon0 - step / 2, lat_top + step / 2)`).

## Determinism guarantees

- All output coordinates are quantized to `1e-7` degrees (2D `[lon, lat]`, with `-0.0` normalized to `0.0`).
- Every FeatureCollection is sorted by ascending lexicographic string `id` (`sourceId`).
- JSON files are serialized with `sort_keys=True`, compact separators `("," , ":")`, UTF-8 encoding, and a trailing newline, so shuffled inputs produce byte-identical files and identical SHA-256 digests.

## GIS dependencies needed for real-data runs

Unit tests and GeoJSON-to-GeoJSON preparation require only **Python 3.12+**. For real upstream archives (Shapefiles, Esri FileGDBs, and GeoTIFFs), install the following in a dedicated preparation virtualenv on the prep machine:

| Component | Used by | Purpose |
| --- | --- | --- |
| **GDAL** (with **OpenFileGDB** driver) | `oregon.py`, `washington.py` | Reading Esri `.gdb` archives (DOGAMI O-15-02, WA DNR DS-22 L28/L29/L26/L20) and GeoTIFF metadata. |
| **Fiona** | `oregon.py`, `washington.py` | Reading O-13-19 `.shp` and FileGDB vector layers. |
| **pyproj** | `oregon.py`, `washington.py` | Reprojecting Oregon State Plane (`EPSG:2994`) and WA GDB CRS layers to `EPSG:4326`. |
| **Shapely** | `oregon.py`, `washington.py` | Applying coordinate transforms to vector geometries loaded via Fiona. |
| **Rasterio** + **NumPy** | `washington.py` (`resample_wa_dem_3m_to_5m`) | Bilinear resampling of `WA_South_GCS_3m_NAVDm.tif` onto the deterministic 5 m WGS84 grid. |
