# The Washington Department of Natural Resources (WA DNR) publishes the
# Washington Geological Survey (WGS) layers used here. An inundation zone is
# the area a tsunami scenario projects will flood. An assembly area is a
# place designated for people to gather after evacuation. A digital elevation
# model (DEM) is a grid of terrain heights.
# An Esri file geodatabase (FileGDB) can hold several named vector layers.
"""Washington DNR / WGS Digital Data Series 22 pack input preparation (Chunk A2).

SPECIAL CASE: DOGAMI / WA DNR source adapter (Washington DNR DS-22 data format).

Implements writer brief §3 A2:
- L29 (Cascadia M9.0 L1) -> zones with ``tsunamiSource: "local"``.
- L28 (Alaska M9.2) -> zones with ``tsunamiSource: "distant"``. L28 MUST come
  from the FileGDB (``input_mode="gdb"``), never server-generalized REST.
  Pre-extracted GeoJSON for L28 is rejected unless pinned, hash-verified
  FileGDB extraction provenance (``waL28GdbProvenance``) is supplied.
- Multi-layer FileGDB inputs require explicit, distinct layer selectors in
  ``waLayers`` and validate layer existence, geometry type, and required fields.
- Both zone layers carry ``zoneSemantics: "modeled-inundation"`` and
  ``origin: "wadnr"``; there is no Outside-Hazard tier.
- L26 filtered strictly to ``SITE_TYPE == "Post-tsunami assembly area"`` ->
  points with ``sourceId: "wadnr-l26-<OBJECTID>"``, ``tier: 1``,
  ``kind: "assembly-area"``, ``official: True``, ``origin: "wadnr"``.
- L20 -> optional routes (skipped cleanly when absent from ``paths``).
- WA_South 3 m -> 5 m fixed bilinear resample using the Oregon pixel-center
  convention (pure stdlib grid/transform math; lazy rasterio warp).
- Writes deterministic ``sources.json`` entries with sha256,
  ``disclaimerSet: "wadnr-wa"``, L29/L28 input modes, and attribution text keys
  pending Lawyer clearance (never invented legal prose).
- Never emits the phrase "evacuation zone" in WA layer names, properties, or metadata.
"""

from __future__ import annotations

import json
import math
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from .common import (
    build_extracted_input_pin,
    build_source_entry,
    clip_area_to_bounds,
    clip_lines_to_bounds,
    extract_object_id,
    is_shapefile_path,
    is_valid_sha256_hex,
    make_source_id,
    point_in_bounds,
    quantize_coord,
    resolve_archive_pin,
    sha256_bytes,
    sha256_file,
    sort_features,
    write_geojson,
    write_sources_json,
)
from .settings import Bounds, ConfigError, PackSettings, parse_bounds

WA_ORIGIN = "wadnr"
WA_DISCLAIMER_SET = "wadnr-wa"
WA_ZONE_SEMANTICS = "modeled-inundation"
WA_L26_ALLOWED_SITE_TYPE = "Post-tsunami assembly area"

# Nominal ~5 m intermediate raster grid (~5.56 m N-S x ~3.83 m E-W at 46.5 N),
# using the Oregon pixel-center convention (prep_elev.py pad = 3).
# Distinct from the later 0.0001 deg (~11.1 x 7.65 m) Oregon routing elevation grid.
WA_5M_STEP_DEG = 0.00005
OR_ELEV_STEP_DEG = 0.0001
DEFAULT_GRID_PAD = 3

# Keep the series or layer credit and the Washington disclaimer associated
# with each source. See docs/DATA-LICENSES.md, Sources for later packs.
WA_ATTRIBUTION_KEYS: dict[str, str] = {
    "zones": "wa.attribution.ds22.hazardAreas",
    "safePoints": "wa.attribution.ds22.assemblyAreas",
    "routes": "wa.attribution.ds22.routes",
    "elevation": "wa.attribution.noaaDem",
}

# The layer and its schema identify which scenario or site data the reader
# opened. See docs/PREP-SCRIPTS.md, Washington example.
WA_LAYER_SPECS: dict[str, dict[str, Any]] = {
    "l29": {
        "geometry_types": frozenset({"Polygon", "MultiPolygon"}),
        "required_fields": (),
        "any_of_fields": (),
    },
    "l28": {
        "geometry_types": frozenset({"Polygon", "MultiPolygon"}),
        "required_fields": (),
        "any_of_fields": (),
    },
    "l26": {
        "geometry_types": frozenset({"Point"}),
        "required_fields": ("SITE_TYPE",),
        "any_of_fields": ("SITE_NAME", "NAME"),
    },
    "l20": {
        "geometry_types": frozenset({"LineString", "MultiLineString"}),
        "required_fields": (),
        "any_of_fields": (),
    },
}

_FORBIDDEN_WA_PHRASE = "evacuation zone"
_VALID_L29_INPUT_MODES = frozenset({"gdb", "rest"})
_GEOJSON_SUFFIXES = frozenset({".geojson", ".json"})
WA_FILEGDB_DRIVERS = frozenset({"OpenFileGDB", "FileGDB"})


def _is_geojson_path(path: Path) -> bool:
    """Select the plain GeoJSON reader by filename suffix."""
    return path.suffix.lower() in _GEOJSON_SUFFIXES


def validate_filegdb_driver(driver: Any, *, dataset_key: str, path: Path) -> str:
    """Verify that Fiona opened ``path`` with an authentic Esri FileGDB driver."""
    if not isinstance(driver, str) or driver not in WA_FILEGDB_DRIVERS:
        raise ConfigError(
            f"WA {dataset_key!r} direct FileGDB ingestion requires driver in "
            f"{sorted(WA_FILEGDB_DRIVERS)}, got {driver!r} for {path.name}; "
            "non-FileGDB formats are rejected unless verified 'waL28GdbProvenance' is supplied"
        )
    return driver


def assert_no_wa_forbidden_terms(value: Any, *, context: str = "WA output") -> None:
    """Recursively assert that ``'evacuation zone'`` never appears in WA keys or values."""
    if isinstance(value, str):
        if _FORBIDDEN_WA_PHRASE in value.lower():
            raise ValueError(f"Forbidden WA term '{_FORBIDDEN_WA_PHRASE}' found in {context}: {value!r}")
        return
    # Check metadata keys as well as values because both appear in prepared outputs.
    if isinstance(value, Mapping):
        for key, item in value.items():
            assert_no_wa_forbidden_terms(str(key), context=context)
            assert_no_wa_forbidden_terms(item, context=context)
        return
    if isinstance(value, Sequence) and not isinstance(value, (bytes, bytearray)):
        for item in value:
            assert_no_wa_forbidden_terms(item, context=context)


def _normalize_fiona_geometry_type(raw_geom_type: str) -> str:
    """Normalize Fiona/OGR geometry type names such as ``'3D MultiPolygon'`` -> ``'MultiPolygon'``."""
    cleaned = raw_geom_type.strip()
    if cleaned.startswith("3D "):
        cleaned = cleaned[3:].strip()
    for suffix in (" ZM", " Z", " M"):
        if cleaned.endswith(suffix):
            cleaned = cleaned[: -len(suffix)].strip()
            break
    return cleaned


def resolve_wa_layer_selectors(
    dataset_paths: Mapping[str, Path],
    raw_layers: Any,
) -> dict[str, str | None]:
    """Validate and resolve explicit GDB layer selectors for WA DS-22 datasets.

    Any dataset backed by a non-GeoJSON container (such as an Esri FileGDB ``.gdb``)
    MUST specify a non-empty layer name in ``waLayers``. When multiple datasets point
    to the same archive path, their layer selectors MUST be distinct.
    """
    if raw_layers is not None and not isinstance(raw_layers, Mapping):
        raise ConfigError("'waLayers' must be a JSON object mapping dataset keys to layer names")
    layer_map: Mapping[str, Any] = raw_layers if isinstance(raw_layers, Mapping) else {}

    resolved: dict[str, str | None] = {}
    by_archive: dict[Path, dict[str, str]] = {}

    # Resolve in a stable order so duplicate-selector errors name the same datasets.
    for dataset_key in sorted(dataset_paths):
        if dataset_key not in WA_LAYER_SPECS:
            raise ConfigError(f"Unknown WA dataset key {dataset_key!r}")
        path = dataset_paths[dataset_key]
        raw_selector = layer_map.get(dataset_key)
        selector: str | None = None
        if raw_selector is not None:
            if not isinstance(raw_selector, str) or not raw_selector.strip():
                raise ConfigError(f"waLayers.{dataset_key} must be a non-empty string when provided")
            selector = raw_selector.strip()

        if not _is_geojson_path(path):
            if selector is None:
                raise ConfigError(
                    f"WA GDB input for {dataset_key!r} ({path.name}) requires an explicit layer selector "
                    f"in 'waLayers.{dataset_key}'"
                )
            # Compare resolved paths so aliases of a shared archive cannot reuse the same layer.
            archive_key = path.resolve()
            seen = by_archive.setdefault(archive_key, {})
            if selector in seen:
                raise ConfigError(
                    f"Duplicate GDB layer selector {selector!r} for {seen[selector]!r} and "
                    f"{dataset_key!r} on archive {path.name}; each WA dataset must select a distinct layer"
                )
            seen[selector] = dataset_key

        resolved[dataset_key] = selector

    return resolved


def validate_gdb_layer_metadata(
    available_layers: Sequence[str],
    layer_name: str,
    *,
    dataset_key: str,
    geometry_type: str,
    property_fields: Iterable[str],
) -> None:
    """Validate that a GDB layer exists and matches expected geometry type and required fields."""
    if dataset_key not in WA_LAYER_SPECS:
        raise ConfigError(f"Unknown WA dataset key {dataset_key!r}")
    if layer_name not in available_layers:
        raise ConfigError(
            f"WA GDB layer {layer_name!r} for {dataset_key!r} does not exist; "
            f"available layers: {list(available_layers)!r}"
        )

    spec = WA_LAYER_SPECS[dataset_key]
    norm_geom = _normalize_fiona_geometry_type(geometry_type)
    if norm_geom not in spec["geometry_types"]:
        raise ValueError(
            f"WA {dataset_key!r} layer {layer_name!r} has geometry type {geometry_type!r}; "
            f"expected one of {sorted(spec['geometry_types'])}"
        )

    # A site layer needs a type for filtering and at least one name field for output.
    field_set = set(property_fields)
    for req_field in spec["required_fields"]:
        if req_field not in field_set:
            raise ValueError(
                f"WA {dataset_key!r} layer {layer_name!r} is missing required field {req_field!r}; "
                f"found fields: {sorted(field_set)}"
            )
    any_of = spec["any_of_fields"]
    if any_of and not any(field in field_set for field in any_of):
        raise ValueError(
            f"WA {dataset_key!r} layer {layer_name!r} must include one of {list(any_of)!r}; "
            f"found fields: {sorted(field_set)}"
        )


def validate_wa_l28_gdb_provenance(
    provenance: Any,
    *,
    geojson_path: Path | None = None,
    extracted_path: Path | None = None,
    driver: str | None = None,
) -> dict[str, Any]:
    """Validate pinned FileGDB extraction provenance for a pre-extracted L28 file.

    Prevents server-generalized ArcGIS REST exports (whether GeoJSON, GeoPackage, or other
    non-FileGDB formats) from entering production ingestion under ``inputMode: "gdb"``.
    """
    target_path = extracted_path if extracted_path is not None else geojson_path
    if target_path is None:
        raise ConfigError("validate_wa_l28_gdb_provenance requires geojson_path or extracted_path")

    if not isinstance(provenance, Mapping):
        raise ConfigError(
            "Production WA L28 ingestion rejects non-FileGDB inputs unless pinned FileGDB "
            "extraction provenance ('waL28GdbProvenance') is supplied and hash-verified"
        )

    # L28 uses FileGDB geometry to retain the original layer detail.
    # See docs/PREP-SCRIPTS.md, Washington example, for the ingestion rule.
    source_format = provenance.get("sourceFormat")
    if source_format != "filegdb":
        raise ConfigError(
            f"waL28GdbProvenance.sourceFormat must be 'filegdb', got {source_format!r}; "
            "REST exports are forbidden for WA DS-22 L28"
        )

    for req_field in ("gdbArchivePath", "gdbLayer", "extractedTool", "extractedAt"):
        val = provenance.get(req_field)
        if not isinstance(val, str) or not val.strip():
            raise ConfigError(f"waL28GdbProvenance.{req_field} must be a non-empty string")

    # The archive pin identifies an upstream ZIP artifact. The extracted dataset
    # gets its own digest below.
    gdb_archive_path = str(provenance["gdbArchivePath"]).strip()
    if gdb_archive_path.lower().endswith(".gdb") or not gdb_archive_path.lower().endswith(".zip"):
        raise ConfigError(
            "waL28GdbProvenance.gdbArchivePath must reference a pinned .zip archive file "
            f"(not a REST URL or unpinned .gdb directory), got {gdb_archive_path!r}"
        )

    gdb_archive_sha = provenance.get("gdbArchiveSha256")
    if not is_valid_sha256_hex(gdb_archive_sha):
        raise ConfigError("waL28GdbProvenance.gdbArchiveSha256 must be a valid 64-character hex SHA-256")

    gdb_archive_bytes = provenance.get("gdbArchiveBytes")
    if (
        isinstance(gdb_archive_bytes, bool)
        or not isinstance(gdb_archive_bytes, int)
        or gdb_archive_bytes < 0
    ):
        raise ConfigError("waL28GdbProvenance.gdbArchiveBytes must be a non-negative integer")

    # Verify one extracted file as a unit. A shapefile spans multiple companion files.
    if not target_path.is_file():
        raise ConfigError(f"WA L28 pre-extracted file not found or not a regular file: {target_path}")
    if is_shapefile_path(target_path):
        raise ConfigError(
            f"WA L28 extracted provenance does not accept multi-file shapefile {target_path.name}; "
            "read directly from FileGDB or use a single hash-verified extracted file"
        )

    is_geojson = _is_geojson_path(target_path)
    sha_field = "extractedGeojsonSha256" if is_geojson else "extractedFileSha256"
    bytes_field = "extractedGeojsonBytes" if is_geojson else "extractedFileBytes"

    expected_sha = provenance.get(sha_field)
    if not is_valid_sha256_hex(expected_sha):
        raise ConfigError(
            f"waL28GdbProvenance.{sha_field} must be a valid 64-character hex SHA-256"
        )

    # Check the local extracted bytes against the extraction record before using it.
    actual_sha, actual_bytes = sha256_file(target_path)
    if actual_sha != str(expected_sha).lower():
        raise ConfigError(
            f"WA L28 pre-extracted file SHA-256 mismatch for {target_path.name}: "
            f"expected {str(expected_sha).lower()}, actual {actual_sha}"
        )

    # Record the actual extracted size and digest alongside the declared archive pin.
    normalized: dict[str, Any] = {
        "sourceFormat": "filegdb",
        "gdbArchivePath": gdb_archive_path,
        "gdbArchiveSha256": str(gdb_archive_sha).lower(),
        "gdbArchiveBytes": int(gdb_archive_bytes),
        "gdbLayer": str(provenance["gdbLayer"]).strip(),
        "extractedTool": str(provenance["extractedTool"]).strip(),
        "extractedAt": str(provenance["extractedAt"]).strip(),
        sha_field: actual_sha,
        bytes_field: actual_bytes,
    }
    if driver:
        normalized["extractedDriver"] = driver
    assert_no_wa_forbidden_terms(normalized, context="WA L28 GDB provenance")
    return normalized


def prepare_wa_zones(
    l29_collection: Mapping[str, Any],
    l28_collection: Mapping[str, Any],
    bounds: Bounds,
    *,
    l29_input_mode: str = "gdb",
    l28_input_mode: str = "gdb",
    use_shapely_repair: bool = False,
) -> dict[str, Any]:
    """Clip, quantize, validate, and tag WA DS-22 L29 (local) and L28 (distant) modeled hazard extents.

    L28 must come from the FileGDB (``l28_input_mode == "gdb"``), never from REST.
    """
    if l29_input_mode not in _VALID_L29_INPUT_MODES:
        raise ValueError(
            f"Invalid l29_input_mode {l29_input_mode!r}; expected one of {sorted(_VALID_L29_INPUT_MODES)}"
        )
    if l28_input_mode != "gdb":
        raise ValueError(
            "WA DS-22 L28 must be extracted from the FileGDB (l28_input_mode='gdb'), not REST"
        )

    out: list[dict[str, Any]] = []
    specs = (
        ("l29", l29_collection, "local", "ds22-l29-cascadia-l1", l29_input_mode),
        ("l28", l28_collection, "distant", "ds22-l28-alaska-m92", "gdb"),
    )
    # Keep Cascadia and Alaska scenario identifiers on the clipped polygons so
    # consumers can distinguish the two modeled extents.
    for layer_tag, collection, tsunami_source, source_layer, input_mode in specs:
        features = collection.get("features")
        if not isinstance(features, Sequence):
            raise ValueError(f"WA {layer_tag} input must be a GeoJSON FeatureCollection with 'features'")
        for feat in features:
            geom = feat.get("geometry")
            if not isinstance(geom, Mapping):
                raise ValueError(f"WA {layer_tag} feature is missing geometry")
            clipped = clip_area_to_bounds(geom, bounds, use_shapely_repair=use_shapely_repair)
            if clipped is None:
                continue
            # Namespace upstream IDs by layer because object IDs can repeat across layers.
            oid = extract_object_id(feat)
            feat_id = make_source_id(f"wadnr-{layer_tag}", oid)
            out.append(
                {
                    "type": "Feature",
                    "id": feat_id,
                    "geometry": clipped,
                    "properties": {
                        "hazard": "tsunami",
                        "tsunamiSource": tsunami_source,
                        "zoneSemantics": WA_ZONE_SEMANTICS,
                        "origin": WA_ORIGIN,
                        "sourceLayer": source_layer,
                        "inputMode": input_mode,
                    },
                }
            )

    result = {"type": "FeatureCollection", "features": sort_features(out)}
    assert_no_wa_forbidden_terms(result, context="WA zones")
    return result


def prepare_wa_safe_points(
    l26_collection: Mapping[str, Any],
    bounds: Bounds,
) -> dict[str, Any]:
    """Filter WA DS-22 L26 to ``SITE_TYPE == 'Post-tsunami assembly area'`` inside ``bounds``."""
    features = l26_collection.get("features")
    if not isinstance(features, Sequence):
        raise ValueError("WA L26 input must be a GeoJSON FeatureCollection with 'features'")

    emitted: list[dict[str, Any]] = []
    # L26 also catalogs other site types such as hospitals and sirens. Only the
    # agency's gathering-site classification becomes an assembly point.
    for feat in features:
        geom = feat.get("geometry")
        if not isinstance(geom, Mapping) or geom.get("type") != "Point":
            raise ValueError("WA L26 feature must have Point geometry (check layer selector)")
        props = feat.get("properties")
        if not isinstance(props, Mapping) or "SITE_TYPE" not in props:
            raise ValueError("WA L26 feature is missing required 'SITE_TYPE' field (check layer selector)")
        site_type = str(props.get("SITE_TYPE") or "").strip()
        if site_type != WA_L26_ALLOWED_SITE_TYPE:
            continue
        coords = geom.get("coordinates")
        if not isinstance(coords, Sequence) or len(coords) < 2:
            raise ValueError("WA L26 Point geometry requires [lon, lat]")
        lon, lat = float(coords[0]), float(coords[1])
        if not point_in_bounds(lon, lat, bounds):
            continue
        oid = extract_object_id(feat)
        source_id = make_source_id("wadnr-l26", oid)
        # Honor the alternate name column allowed by the layer schema.
        raw_name = props.get("SITE_NAME") or props.get("NAME")
        if not isinstance(raw_name, str) or not raw_name.strip():
            raise ValueError(f"WA L26 assembly area {source_id} is missing SITE_NAME")
        emitted.append(
            {
                "type": "Feature",
                "id": source_id,
                "geometry": {"type": "Point", "coordinates": quantize_coord(lon, lat)},
                "properties": {
                    "sourceId": source_id,
                    "tier": 1,
                    "kind": "assembly-area",
                    "name": raw_name.strip(),
                    "official": True,
                    "origin": WA_ORIGIN,
                },
            }
        )

    result = {"type": "FeatureCollection", "features": sort_features(emitted)}
    assert_no_wa_forbidden_terms(result, context="WA safe points")
    return result


def prepare_wa_routes(
    l20_collection: Mapping[str, Any] | None,
    bounds: Bounds,
) -> dict[str, Any] | None:
    """Clip and quantize optional WA DS-22 L20 routes. Returns ``None`` when omitted."""
    # An omitted routes layer produces no route artifact.
    if l20_collection is None:
        return None
    features = l20_collection.get("features")
    if not isinstance(features, Sequence):
        raise ValueError("WA L20 routes input must be a GeoJSON FeatureCollection with 'features'")

    emitted: list[dict[str, Any]] = []
    # Keep only the route segments in the pack domain and retain their source IDs.
    for feat in features:
        geom = feat.get("geometry")
        if not isinstance(geom, Mapping):
            raise ValueError("WA L20 route feature is missing geometry")
        clipped = clip_lines_to_bounds(geom, bounds)
        if clipped is None:
            continue
        props = feat.get("properties") or {}
        oid = extract_object_id(feat)
        feat_id = make_source_id("wadnr-l20", oid)
        out_props: dict[str, Any] = {
            "origin": WA_ORIGIN,
            "sourceLayer": "ds22-l20-routes",
        }
        raw_name = props.get("ROUTE_NAME") or props.get("NAME") or props.get("name")
        if isinstance(raw_name, str) and raw_name.strip():
            out_props["name"] = raw_name.strip()
        emitted.append(
            {
                "type": "Feature",
                "id": feat_id,
                "geometry": clipped,
                "properties": out_props,
            }
        )

    result = {"type": "FeatureCollection", "features": sort_features(emitted)}
    assert_no_wa_forbidden_terms(result, context="WA routes")
    return result


@dataclass(frozen=True)
class RasterGridSpec:
    """Pure-math specification for a north-up WGS84 raster grid using the OR pixel-center convention."""

    # Grid spacings and origins are in degrees. Transforms use pixel corners.
    # The lon0, lat0, and lat_top fields locate pixel centers.
    crs: str
    resampling: str
    step_deg: float
    pad: int
    nrows: int
    ncols: int
    lon0: float
    lat0: float
    lat_top: float
    origin_x: float
    origin_y: float
    # GDAL GeoTransform: (origin_x, pixel_width, 0, origin_y, 0, -pixel_height)
    gdal_geotransform: tuple[float, float, float, float, float, float]
    # Rasterio Affine 6-tuple: (a, b, c, d, e, f)
    affine: tuple[float, float, float, float, float, float]

    def to_metadata(self) -> dict[str, Any]:
        """Expose the grid origin and both transform orders for downstream tools."""
        return {
            "crs": self.crs,
            "resampling": self.resampling,
            "stepDeg": self.step_deg,
            "pad": self.pad,
            "nrows": self.nrows,
            "ncols": self.ncols,
            "lon0": self.lon0,
            "lat0": self.lat0,
            "latTop": self.lat_top,
            "originX": self.origin_x,
            "originY": self.origin_y,
            "gdalGeotransform": list(self.gdal_geotransform),
            "affine": list(self.affine),
        }


def compute_wa_5m_grid_spec(
    bounds: Bounds,
    *,
    step_deg: float = WA_5M_STEP_DEG,
    pad: int = DEFAULT_GRID_PAD,
) -> RasterGridSpec:
    """Compute the deterministic nominal 5 m intermediate bilinear resample grid.

    Uses the ``ref-laptop-scripts/prep_elev.py`` pixel-center convention at ``0.00005 deg``
    (~5.56 m N-S x ~3.83 m E-W at 46.5 N), distinct from the later ``0.0001 deg`` Oregon
    routing elevation grid:
    - Pixel centers start at ``lon0 = W - pad * step`` and ``lat_top = N + pad * step``.
    - Grid dimensions are ``round((E - W) / step) + 1 + 2 * pad`` by
      ``round((N - S) / step) + 1 + 2 * pad``.
    - The north-up pixel-corner origin is ``(lon0 - step / 2, lat_top + step / 2)``,
      matching ``rasterio.transform.from_origin(lon0 - step/2, lat_top + step/2, step, step)``.
    """
    west, south, east, north = parse_bounds(bounds, field="bounds")
    if isinstance(step_deg, bool) or not isinstance(step_deg, (int, float)) or not math.isfinite(step_deg) or step_deg <= 0.0:
        raise ValueError("step_deg must be a positive finite number")
    if isinstance(pad, bool) or not isinstance(pad, int) or pad < 0:
        raise ValueError("pad must be a non-negative integer")

    step = float(step_deg)
    # Include the first center as well as the intervals across the domain, then
    # pad both ends. See the WA_South 3 m -> 5 m resample bullet under
    # "Washington example (A2)" in docs/PREP-SCRIPTS.md.
    ncols = int(round((east - west) / step)) + 1 + 2 * pad
    nrows = int(round((north - south) / step)) + 1 + 2 * pad
    lon0 = round(west - pad * step, 7)
    lat_top = round(north + pad * step, 7)
    lat0 = round(lat_top - step * (nrows - 1), 7)
    # Raster transforms start at the upper-left corner, half a cell from its center.
    origin_x = round(lon0 - step / 2.0, 7)
    origin_y = round(lat_top + step / 2.0, 7)

    return RasterGridSpec(
        crs="EPSG:4326",
        resampling="bilinear",
        step_deg=step,
        pad=pad,
        nrows=nrows,
        ncols=ncols,
        lon0=lon0,
        lat0=lat0,
        lat_top=lat_top,
        origin_x=origin_x,
        origin_y=origin_y,
        gdal_geotransform=(origin_x, step, 0.0, origin_y, 0.0, -step),
        affine=(step, 0.0, origin_x, 0.0, -step, origin_y),
    )


def resample_wa_dem_3m_to_5m(
    src_path: Path,
    dst_path: Path,
    bounds: Bounds,
    *,
    step_deg: float = WA_5M_STEP_DEG,
    pad: int = DEFAULT_GRID_PAD,
) -> dict[str, Any]:
    """Warp WA_South 3 m GeoTIFF to 5 m bilinear grid (lazy rasterio + numpy import)."""
    spec = compute_wa_5m_grid_spec(bounds, step_deg=step_deg, pad=pad)

    # Keep grid inspection usable without loading the optional raster libraries.
    import numpy as np  # type: ignore[import-not-found]
    import rasterio  # type: ignore[import-not-found]
    from rasterio.transform import from_origin  # type: ignore[import-not-found]
    from rasterio.warp import Resampling, reproject  # type: ignore[import-not-found]

    # Use NaN for uncovered terrain so missing elevations remain distinguishable
    # from zero elevation after resampling.
    dst_transform = from_origin(spec.origin_x, spec.origin_y, spec.step_deg, spec.step_deg)
    dst_array = np.full((spec.nrows, spec.ncols), np.nan, dtype="float32")
    with rasterio.open(str(src_path)) as src:
        reproject(
            source=rasterio.band(src, 1),
            destination=dst_array,
            src_transform=src.transform,
            src_crs=src.crs,
            src_nodata=src.nodata,
            dst_transform=dst_transform,
            dst_crs=spec.crs,
            dst_nodata=np.nan,
            resampling=Resampling.bilinear,
        )

    dst_path.parent.mkdir(parents=True, exist_ok=True)
    profile = {
        "driver": "GTiff",
        "dtype": "float32",
        "count": 1,
        "height": spec.nrows,
        "width": spec.ncols,
        "crs": spec.crs,
        "transform": dst_transform,
        "nodata": float("nan"),
        "compress": "deflate",
    }
    with rasterio.open(str(dst_path), "w", **profile) as dst:
        dst.write(dst_array, 1)

    digest, byte_length = sha256_file(dst_path)
    return {
        "path": str(dst_path),
        "sha256": digest,
        "bytes": byte_length,
        "grid": spec.to_metadata(),
    }


def _validate_wa_source_meta(meta: Any, label: str) -> dict[str, Any]:
    """Require source identity and archive fields for the Washington attribution profile."""
    if not isinstance(meta, Mapping):
        raise ConfigError(f"Washington prep requires pinned source metadata object 'sources.{label}'")
    if "attribution" in meta and meta["attribution"] is not None:
        raise ConfigError(
            f"sources.{label} must use 'attributionKey' (not raw 'attribution' prose) for Washington"
        )
    for field in ("id", "dataset", "version", "pinnedUrl", "archivePath"):
        val = meta.get(field)
        if not isinstance(val, str) or not val.strip():
            raise ConfigError(f"sources.{label}.{field} must be a non-empty string")
    return dict(meta)


def build_wa_sources(
    *,
    zones_bytes: bytes,
    safe_points_bytes: bytes,
    routes_bytes: bytes | None,
    retrieved_at: str,
    l29_input_mode: str,
    l28_input_mode: str,
    zones_meta: Mapping[str, Any],
    safe_points_meta: Mapping[str, Any],
    routes_meta: Mapping[str, Any] | None = None,
    l28_gdb_provenance: Mapping[str, Any] | None = None,
    zones_pinned_inputs: Mapping[str, Mapping[str, Any]] | None = None,
    safe_points_extracted_input: Mapping[str, Any] | None = None,
    routes_extracted_input: Mapping[str, Any] | None = None,
) -> dict[str, dict[str, Any]]:
    """Build deterministic ``sources.json`` input entries for WA outputs.

    Uses attribution text KEYS (pending Lawyer clearance — never invents legal prose)
    and sets ``disclaimerSet: "wadnr-wa"``.
    """
    if l28_input_mode != "gdb":
        raise ValueError("WA DS-22 L28 input_mode must be 'gdb'")
    if l29_input_mode not in _VALID_L29_INPUT_MODES:
        raise ValueError(f"Invalid WA L29 input_mode {l29_input_mode!r}")

    # Record distinct input provenance for the two scenarios even though they share
    # an output file and its digest.
    zones_extra: dict[str, Any] = {}
    if l28_gdb_provenance is not None:
        zones_extra["l28GdbProvenance"] = dict(l28_gdb_provenance)
    if zones_pinned_inputs:
        zones_extra["pinnedInputs"] = {
            k: dict(zones_pinned_inputs[k]) for k in sorted(zones_pinned_inputs)
        }

    inputs: dict[str, dict[str, Any]] = {
        "zones.geojson": build_source_entry(
            source_id=str(zones_meta["id"]),
            dataset=str(zones_meta["dataset"]),
            version=str(zones_meta["version"]),
            origin=WA_ORIGIN,
            disclaimer_set=WA_DISCLAIMER_SET,
            zone_semantics=WA_ZONE_SEMANTICS,
            license_id=zones_meta.get("license"),
            attribution_key=str(zones_meta.get("attributionKey", WA_ATTRIBUTION_KEYS["zones"])),
            retrieved_at=retrieved_at,
            pinned_url=str(zones_meta["pinnedUrl"]),
            archive_path=str(zones_meta["archivePath"]),
            archive_sha256=zones_meta.get("archiveSha256"),  # type: ignore[arg-type]
            archive_bytes=zones_meta.get("archiveBytes"),  # type: ignore[arg-type]
            sha256=sha256_bytes(zones_bytes),
            byte_length=len(zones_bytes),
            input_mode={"l29": l29_input_mode, "l28": "gdb"},
            extra_fields=zones_extra or None,
        ),
        "safe-points.geojson": build_source_entry(
            source_id=str(safe_points_meta["id"]),
            dataset=str(safe_points_meta["dataset"]),
            version=str(safe_points_meta["version"]),
            origin=WA_ORIGIN,
            disclaimer_set=WA_DISCLAIMER_SET,
            license_id=safe_points_meta.get("license"),
            attribution_key=str(
                safe_points_meta.get("attributionKey", WA_ATTRIBUTION_KEYS["safePoints"])
            ),
            retrieved_at=retrieved_at,
            pinned_url=str(safe_points_meta["pinnedUrl"]),
            archive_path=str(safe_points_meta["archivePath"]),
            archive_sha256=safe_points_meta.get("archiveSha256"),  # type: ignore[arg-type]
            archive_bytes=safe_points_meta.get("archiveBytes"),  # type: ignore[arg-type]
            sha256=sha256_bytes(safe_points_bytes),
            byte_length=len(safe_points_bytes),
            extracted_input=safe_points_extracted_input,
        ),
    }
    if routes_bytes is not None and routes_meta is not None:
        inputs["routes.geojson"] = build_source_entry(
            source_id=str(routes_meta["id"]),
            dataset=str(routes_meta["dataset"]),
            version=str(routes_meta["version"]),
            origin=WA_ORIGIN,
            disclaimer_set=WA_DISCLAIMER_SET,
            license_id=routes_meta.get("license"),
            attribution_key=str(routes_meta.get("attributionKey", WA_ATTRIBUTION_KEYS["routes"])),
            retrieved_at=retrieved_at,
            pinned_url=str(routes_meta["pinnedUrl"]),
            archive_path=str(routes_meta["archivePath"]),
            archive_sha256=routes_meta.get("archiveSha256"),  # type: ignore[arg-type]
            archive_bytes=routes_meta.get("archiveBytes"),  # type: ignore[arg-type]
            sha256=sha256_bytes(routes_bytes),
            byte_length=len(routes_bytes),
            extracted_input=routes_extracted_input,
        )

    ordered = dict(sorted(inputs.items()))
    assert_no_wa_forbidden_terms(ordered, context="WA sources.json")
    return ordered


def _read_geojson_or_gdb_layer(
    path: Path,
    *,
    dataset_key: str,
    layer: str | None = None,
    require_filegdb_driver: bool = False,
) -> tuple[dict[str, Any], str]:
    """Read a WA input layer from GeoJSON (stdlib) or FileGDB (lazy fiona + pyproj + shapely).

    Returns ``(feature_collection, driver_name)``. When ``require_filegdb_driver=True``,
    verifies ``src.driver`` is an authentic FileGDB driver before validating schema or reading
    any records.
    """
    # Plain GeoJSON inputs bypass the GIS libraries. The caller handles any
    # required extraction provenance for those inputs.
    if _is_geojson_path(path):
        with path.open("r", encoding="utf-8") as stream:
            return json.load(stream), "GeoJSON"

    if not layer or not layer.strip():
        raise ConfigError(
            f"Reading non-GeoJSON archive {path.name} for WA {dataset_key!r} requires an explicit layer selector"
        )

    import fiona  # type: ignore[import-not-found]

    available_layers = list(fiona.listlayers(str(path)))
    if layer not in available_layers:
        raise ConfigError(
            f"WA GDB layer {layer!r} for {dataset_key!r} not found in {path.name}; "
            f"available layers: {available_layers!r}"
        )

    features: list[dict[str, Any]] = []
    with fiona.open(str(path), layer=layer) as src:
        driver = getattr(src, "driver", None)
        if require_filegdb_driver:
            validate_filegdb_driver(driver, dataset_key=dataset_key, path=path)

        schema = src.schema or {}
        geom_type = str(schema.get("geometry") or "")
        prop_fields = list((schema.get("properties") or {}).keys())
        validate_gdb_layer_metadata(
            available_layers,
            layer,
            dataset_key=dataset_key,
            geometry_type=geom_type,
            property_fields=prop_fields,
        )

        # When a transform is needed, keep x and y in the order used by GeoJSON.
        # Prepared geometry uses WGS84 longitude and latitude in degrees.
        raw_crs = getattr(src, "crs_wkt", None) or getattr(src, "crs", None)
        transformer = None
        if raw_crs:
            from pyproj import CRS, Transformer  # type: ignore[import-not-found]

            src_crs = CRS.from_user_input(raw_crs)
            if src_crs != CRS.from_epsg(4326):
                transformer = Transformer.from_crs(src_crs, "EPSG:4326", always_xy=True)

        # Convert the driver records to GeoJSON features for the shared clipping code.
        for record in src:
            raw_geom = record["geometry"] if isinstance(record, Mapping) else record.geometry
            raw_props = record["properties"] if isinstance(record, Mapping) else record.properties
            rec_id = record.get("id") if isinstance(record, Mapping) else getattr(record, "id", None)
            if transformer is not None:
                from shapely.geometry import mapping, shape  # type: ignore[import-not-found]
                from shapely.ops import transform as shp_transform  # type: ignore[import-not-found]

                geom_dict = mapping(
                    shp_transform(lambda x, y, z=None: transformer.transform(x, y), shape(raw_geom))
                )
            elif isinstance(raw_geom, Mapping) and "type" in raw_geom and "coordinates" in raw_geom:
                geom_dict = dict(raw_geom)
            else:
                from shapely.geometry import mapping, shape  # type: ignore[import-not-found]

                geom_dict = mapping(shape(raw_geom))
            props = dict(raw_props)
            oid = props.get("OBJECTID", rec_id)
            features.append(
                {
                    "type": "Feature",
                    "id": oid,
                    "geometry": geom_dict,
                    "properties": {**props, "OBJECTID": oid},
                }
            )
    return {"type": "FeatureCollection", "features": features}, str(driver or "")


def _resolve_required_path(settings: PackSettings, keys: Iterable[str], label: str) -> Path:
    """Resolve the first configured path, preferring dataset-specific aliases when listed first."""
    for key in keys:
        resolved = settings.get_path(key)
        if resolved is not None:
            return resolved
    raise ConfigError(f"Washington prep requires one of {tuple(keys)!r} in config 'paths' for {label}")


def _require_wa_sources_config(
    settings: PackSettings,
    *,
    has_routes: bool,
) -> tuple[str, dict[str, Any], dict[str, Any], dict[str, Any] | None]:
    """Require provenance for every configured layer, including routes when enabled."""
    sources_cfg = settings.sources
    if not isinstance(sources_cfg, Mapping):
        raise ConfigError(
            "Washington prep requires a 'sources' config object with 'retrievedAt', 'zones', and 'safePoints'"
        )
    retrieved_at = sources_cfg.get("retrievedAt")
    if not isinstance(retrieved_at, str) or not retrieved_at.strip():
        raise ConfigError("sources.retrievedAt must be a non-empty ISO 8601 timestamp string")
    zones_meta = _validate_wa_source_meta(sources_cfg.get("zones"), "zones")
    safe_points_meta = _validate_wa_source_meta(sources_cfg.get("safePoints"), "safePoints")
    routes_meta: dict[str, Any] | None = None
    if has_routes:
        routes_meta = _validate_wa_source_meta(sources_cfg.get("routes"), "routes")
    return retrieved_at.strip(), zones_meta, safe_points_meta, routes_meta


def run_washington_prep(settings: PackSettings, *, output_dir: Path | None = None) -> dict[str, Any]:
    """Execute end-to-end Washington prep using paths, GDB selectors, and pinned source metadata."""
    out_dir = output_dir if output_dir is not None else settings.pack_path("work/prepared")

    # Enforce the L28 source mode even when L29 uses a service export.
    extra = settings.extra or {}
    l29_mode = str(extra.get("waL29InputMode", "gdb"))
    l28_mode = str(extra.get("waL28InputMode", "gdb"))
    if l29_mode not in _VALID_L29_INPUT_MODES:
        raise ConfigError(
            f"Invalid waL29InputMode {l29_mode!r}; expected one of {sorted(_VALID_L29_INPUT_MODES)}"
        )
    if l28_mode != "gdb":
        raise ConfigError(
            "WA DS-22 L28 must be extracted from the FileGDB (waL28InputMode='gdb'), not REST"
        )

    # A dataset-specific path takes precedence over the shared geodatabase.
    l29_path = _resolve_required_path(settings, ("wa_l29", "wa_gdb"), "WA L29")
    l28_path = _resolve_required_path(settings, ("wa_l28_gdb", "wa_gdb"), "WA L28 (GDB)")
    l26_path = _resolve_required_path(settings, ("wa_l26", "wa_gdb"), "WA L26")
    l20_path = settings.get_path("wa_l20")

    dataset_paths: dict[str, Path] = {"l29": l29_path, "l28": l28_path, "l26": l26_path}
    if l20_path is not None:
        dataset_paths["l20"] = l20_path

    # Enforce explicit, distinct layer selectors whenever any input is a multi-layer container.
    selectors = resolve_wa_layer_selectors(dataset_paths, extra.get("waLayers"))

    retrieved_at, raw_zones_meta, raw_safe_points_meta, raw_routes_meta = (
        _require_wa_sources_config(settings, has_routes=l20_path is not None)
    )

    # Resolve and verify archive pins BEFORE reading or writing any output files.
    zones_meta = resolve_archive_pin(
        raw_zones_meta, root=settings.root, label="zones", src_path=l28_path
    )
    # Also ensure L29 archive provenance is valid when L29 uses a separate archive or multifile/GDB path.
    if "l29Archive" in raw_zones_meta and raw_zones_meta["l29Archive"] is not None:
        l29_archive_raw = raw_zones_meta["l29Archive"]
        if not isinstance(l29_archive_raw, Mapping) or not isinstance(
            l29_archive_raw.get("archivePath"), str
        ):
            raise ConfigError("sources.zones.l29Archive must be an object with 'archivePath'")
        l29_archive_meta = resolve_archive_pin(
            l29_archive_raw, root=settings.root, label="zones.l29Archive", src_path=l29_path
        )
    else:
        l29_archive_meta = resolve_archive_pin(
            zones_meta, root=settings.root, label="zones", src_path=l29_path
        )

    safe_points_meta = resolve_archive_pin(
        raw_safe_points_meta, root=settings.root, label="safePoints", src_path=l26_path
    )
    routes_meta: dict[str, Any] | None = None
    if l20_path is not None and raw_routes_meta is not None:
        routes_meta = resolve_archive_pin(
            raw_routes_meta, root=settings.root, label="routes", src_path=l20_path
        )

    # Enforce L28 GDB provenance & real FileGDB driver check BEFORE any output is written.
    raw_l28_prov = extra.get("waL28GdbProvenance")
    l28_gdb_provenance: dict[str, Any] | None = None
    if _is_geojson_path(l28_path):
        l28_gdb_provenance = validate_wa_l28_gdb_provenance(
            raw_l28_prov,
            geojson_path=l28_path,
            driver="GeoJSON",
        )

    # Use geometry repair by default when either scenario is read through a GIS
    # container. Paired GeoJSON inputs default to the standard-library path.
    use_shapely_repair = bool(
        extra.get("useShapelyRepair", not (_is_geojson_path(l29_path) and _is_geojson_path(l28_path)))
    )

    l29_fc, l29_driver = _read_geojson_or_gdb_layer(
        l29_path, dataset_key="l29", layer=selectors["l29"]
    )
    l28_fc, l28_driver = _read_geojson_or_gdb_layer(
        l28_path,
        dataset_key="l28",
        layer=selectors["l28"],
        require_filegdb_driver=(not _is_geojson_path(l28_path) and raw_l28_prov is None),
    )
    # A non-FileGDB driver requires a verified extraction record before use.
    if not _is_geojson_path(l28_path) and l28_driver not in WA_FILEGDB_DRIVERS:
        l28_gdb_provenance = validate_wa_l28_gdb_provenance(
            raw_l28_prov,
            extracted_path=l28_path,
            driver=l28_driver,
        )

    # If both records name the same archive, its digest and size must agree.
    if l28_gdb_provenance is not None and (
        l28_gdb_provenance["gdbArchivePath"] == zones_meta["archivePath"]
    ):
        if (
            l28_gdb_provenance["gdbArchiveSha256"] != zones_meta["archiveSha256"]
            or l28_gdb_provenance["gdbArchiveBytes"] != zones_meta["archiveBytes"]
        ):
            raise ConfigError(
                "waL28GdbProvenance archive digest/size conflicts with sources.zones archive pin"
            )

    l26_fc, l26_driver = _read_geojson_or_gdb_layer(
        l26_path, dataset_key="l26", layer=selectors["l26"]
    )
    l20_fc: dict[str, Any] | None = None
    l20_driver: str | None = None
    if l20_path is not None:
        l20_fc, l20_driver = _read_geojson_or_gdb_layer(
            l20_path, dataset_key="l20", layer=selectors["l20"]
        )

    zones_fc = prepare_wa_zones(
        l29_fc,
        l28_fc,
        settings.bounds,
        l29_input_mode=l29_mode,
        l28_input_mode=l28_mode,
        use_shapely_repair=use_shapely_repair,
    )
    points_fc = prepare_wa_safe_points(l26_fc, settings.bounds)
    routes_fc: dict[str, Any] | None = None
    if l20_fc is not None:
        routes_fc = prepare_wa_routes(l20_fc, settings.bounds)
        assert routes_fc is not None

    # Build separate extracted/read-input provenance pins associated with each archive.
    l28_archive_path = (
        l28_gdb_provenance["gdbArchivePath"]
        if l28_gdb_provenance is not None
        else str(zones_meta["archivePath"])
    )
    l28_archive_sha = (
        l28_gdb_provenance["gdbArchiveSha256"]
        if l28_gdb_provenance is not None
        else str(zones_meta["archiveSha256"])
    )
    l28_archive_bytes = (
        int(l28_gdb_provenance["gdbArchiveBytes"])
        if l28_gdb_provenance is not None
        else int(zones_meta["archiveBytes"])
    )
    # Give each scenario its own archive and layer lineage in the combined output.
    zones_pinned_inputs: dict[str, dict[str, Any]] = {
        "l29": build_extracted_input_pin(
            l29_path,
            root=settings.root,
            archive_path=str(l29_archive_meta["archivePath"]),
            archive_sha256=str(l29_archive_meta["archiveSha256"]),
            archive_bytes=int(l29_archive_meta["archiveBytes"]),
            gdb_layer=selectors["l29"],
            driver=l29_driver,
        ),
        "l28": build_extracted_input_pin(
            l28_path,
            root=settings.root,
            archive_path=l28_archive_path,
            archive_sha256=l28_archive_sha,
            archive_bytes=l28_archive_bytes,
            gdb_layer=(
                l28_gdb_provenance["gdbLayer"]
                if l28_gdb_provenance is not None
                else selectors["l28"]
            ),
            driver=l28_driver,
        ),
    }
    safe_points_extracted = build_extracted_input_pin(
        l26_path,
        root=settings.root,
        archive_path=str(safe_points_meta["archivePath"]),
        archive_sha256=str(safe_points_meta["archiveSha256"]),
        archive_bytes=int(safe_points_meta["archiveBytes"]),
        gdb_layer=selectors["l26"],
        driver=l26_driver,
    )
    routes_extracted: dict[str, Any] | None = None
    if l20_path is not None and routes_meta is not None:
        routes_extracted = build_extracted_input_pin(
            l20_path,
            root=settings.root,
            archive_path=str(routes_meta["archivePath"]),
            archive_sha256=str(routes_meta["archiveSha256"]),
            archive_bytes=int(routes_meta["archiveBytes"]),
            gdb_layer=selectors["l20"],
            driver=l20_driver,
        )

    out_dir.mkdir(parents=True, exist_ok=True)
    zones_bytes, zones_sha = write_geojson(out_dir / "zones.geojson", zones_fc["features"])
    points_bytes, points_sha = write_geojson(out_dir / "safe-points.geojson", points_fc["features"])

    routes_bytes: bytes | None = None
    routes_summary: dict[str, Any] | None = None
    if routes_fc is not None:
        routes_bytes, routes_sha = write_geojson(out_dir / "routes.geojson", routes_fc["features"])
        routes_summary = {
            "path": str(out_dir / "routes.geojson"),
            "count": len(routes_fc["features"]),
            "bytes": len(routes_bytes),
            "sha256": routes_sha,
        }

    # Use the canonical emitted bytes to identify the artifacts in provenance.
    sources_inputs = build_wa_sources(
        zones_bytes=zones_bytes,
        safe_points_bytes=points_bytes,
        routes_bytes=routes_bytes,
        retrieved_at=retrieved_at,
        l29_input_mode=l29_mode,
        l28_input_mode=l28_mode,
        zones_meta=zones_meta,
        safe_points_meta=safe_points_meta,
        routes_meta=routes_meta,
        l28_gdb_provenance=l28_gdb_provenance,
        zones_pinned_inputs=zones_pinned_inputs,
        safe_points_extracted_input=safe_points_extracted,
        routes_extracted_input=routes_extracted,
    )

    sources_doc: dict[str, Any] = {
        "region": settings.region,
        "bounds": list(settings.bounds),
        "disclaimerSet": WA_DISCLAIMER_SET,
        "zoneSemantics": WA_ZONE_SEMANTICS,
        "inputs": sources_inputs,
    }
    if settings.state is not None:
        sources_doc["state"] = settings.state
    for opt_key in ("packId", "packVersion"):
        if opt_key in extra and isinstance(extra[opt_key], str) and extra[opt_key].strip():
            sources_doc[opt_key] = extra[opt_key].strip()

    assert_no_wa_forbidden_terms(sources_doc, context="WA sources.json")
    sources_bytes, sources_sha = write_sources_json(out_dir / "sources.json", sources_doc)

    result = {
        "region": settings.region,
        "bounds": list(settings.bounds),
        "disclaimerSet": WA_DISCLAIMER_SET,
        "zoneSemantics": WA_ZONE_SEMANTICS,
        "inputModes": {"l29": l29_mode, "l28": l28_mode},
        "zones": {
            "path": str(out_dir / "zones.geojson"),
            "count": len(zones_fc["features"]),
            "bytes": len(zones_bytes),
            "sha256": zones_sha,
        },
        "safePoints": {
            "path": str(out_dir / "safe-points.geojson"),
            "count": len(points_fc["features"]),
            "bytes": len(points_bytes),
            "sha256": points_sha,
        },
        "routes": routes_summary,
        "routesSkipped": routes_summary is None,
        "sources": {
            "path": str(out_dir / "sources.json"),
            "bytes": len(sources_bytes),
            "sha256": sources_sha,
        },
    }
    assert_no_wa_forbidden_terms(result, context="WA prep summary")
    return result
