"""Washington DNR / WGS Digital Data Series 22 pack input preparation (Chunk A2).

Implements writer brief §3 A2:
- L29 (Cascadia M9.0 L1) -> zones with ``tsunamiSource: "local"``.
- L28 (Alaska M9.2) -> zones with ``tsunamiSource: "distant"``. L28 MUST come
  from the FileGDB (``input_mode="gdb"``), never server-generalized REST.
- Both carry ``zoneSemantics: "modeled-inundation"`` and ``origin: "wadnr"``;
  there is no Outside-Hazard tier.
- L26 filtered strictly to ``SITE_TYPE == "Post-tsunami assembly area"`` ->
  points with ``sourceId: "wadnr-l26-<OBJECTID>"``, ``tier: 1``,
  ``kind: "assembly-area"``, ``official: True``, ``origin: "wadnr"``.
- L20 -> optional routes (skipped cleanly when absent from ``paths``).
- WA_South 3 m -> 5 m fixed bilinear resample aligned to the Oregon elevation
  grid convention (pure stdlib grid/transform math; lazy rasterio warp).
- ``sources.json`` entries with sha256, ``disclaimerSet: "wadnr-wa"``, and
  attribution text keys pending Lawyer clearance (never invented legal prose).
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
    build_source_entry,
    clip_area_to_bounds,
    clip_lines_to_bounds,
    extract_object_id,
    make_source_id,
    point_in_bounds,
    quantize_coord,
    sha256_bytes,
    sha256_file,
    sort_features,
    write_geojson,
)
from .settings import Bounds, ConfigError, PackSettings, parse_bounds

WA_ORIGIN = "wadnr"
WA_DISCLAIMER_SET = "wadnr-wa"
WA_ZONE_SEMANTICS = "modeled-inundation"
WA_L26_ALLOWED_SITE_TYPE = "Post-tsunami assembly area"

# Aligned to the Oregon elevation grid convention (prep_elev.py STEP = 0.0001 deg, pad = 3).
# 0.00005 deg is an exact 2x refinement (~5.56 m N-S, ~3.83 m E-W at 46.5 N) so every second
# pixel center coincides with the Oregon 0.0001 deg routing elevation grid.
WA_5M_STEP_DEG = 0.00005
OR_ELEV_STEP_DEG = 0.0001
DEFAULT_GRID_PAD = 3

WA_ATTRIBUTION_KEYS: dict[str, str] = {
    "zones": "wa.attribution.ds22.hazardAreas",
    "safePoints": "wa.attribution.ds22.assemblyAreas",
    "routes": "wa.attribution.ds22.routes",
    "elevation": "wa.attribution.noaaDem",
}

_FORBIDDEN_WA_PHRASE = "evacuation zone"
_VALID_L29_INPUT_MODES = frozenset({"gdb", "rest"})


def assert_no_wa_forbidden_terms(value: Any, *, context: str = "WA output") -> None:
    """Recursively assert that ``'evacuation zone'`` never appears in WA keys or values."""
    if isinstance(value, str):
        if _FORBIDDEN_WA_PHRASE in value.lower():
            raise ValueError(f"Forbidden WA term '{_FORBIDDEN_WA_PHRASE}' found in {context}: {value!r}")
        return
    if isinstance(value, Mapping):
        for key, item in value.items():
            assert_no_wa_forbidden_terms(str(key), context=context)
            assert_no_wa_forbidden_terms(item, context=context)
        return
    if isinstance(value, Sequence) and not isinstance(value, (bytes, bytearray)):
        for item in value:
            assert_no_wa_forbidden_terms(item, context=context)


def prepare_wa_zones(
    l29_collection: Mapping[str, Any],
    l28_collection: Mapping[str, Any],
    bounds: Bounds,
    *,
    l29_input_mode: str = "gdb",
    l28_input_mode: str = "gdb",
) -> dict[str, Any]:
    """Clip, quantize, and tag WA DS-22 L29 (local) and L28 (distant) modeled hazard extents.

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
    for layer_tag, collection, tsunami_source, source_layer, input_mode in specs:
        features = collection.get("features")
        if not isinstance(features, Sequence):
            raise ValueError(f"WA {layer_tag} input must be a GeoJSON FeatureCollection with 'features'")
        for feat in features:
            geom = feat.get("geometry")
            if not isinstance(geom, Mapping):
                raise ValueError(f"WA {layer_tag} feature is missing geometry")
            clipped = clip_area_to_bounds(geom, bounds)
            if clipped is None:
                continue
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
    for feat in features:
        props = feat.get("properties") or {}
        site_type = str(props.get("SITE_TYPE") or "").strip()
        if site_type != WA_L26_ALLOWED_SITE_TYPE:
            continue
        geom = feat.get("geometry")
        if not isinstance(geom, Mapping) or geom.get("type") != "Point":
            raise ValueError("WA L26 assembly feature must have Point geometry")
        coords = geom.get("coordinates")
        if not isinstance(coords, Sequence) or len(coords) < 2:
            raise ValueError("WA L26 Point geometry requires [lon, lat]")
        lon, lat = float(coords[0]), float(coords[1])
        if not point_in_bounds(lon, lat, bounds):
            continue
        oid = extract_object_id(feat)
        source_id = make_source_id("wadnr-l26", oid)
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
    if l20_collection is None:
        return None
    features = l20_collection.get("features")
    if not isinstance(features, Sequence):
        raise ValueError("WA L20 routes input must be a GeoJSON FeatureCollection with 'features'")

    emitted: list[dict[str, Any]] = []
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
    """Pure-math specification for a north-up WGS84 raster grid aligned to the OR convention."""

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
    """Compute the deterministic 5 m bilinear resample grid aligned to the OR grid convention.

    Matches ``ref-laptop-scripts/prep_elev.py``:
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
    ncols = int(round((east - west) / step)) + 1 + 2 * pad
    nrows = int(round((north - south) / step)) + 1 + 2 * pad
    lon0 = round(west - pad * step, 7)
    lat_top = round(north + pad * step, 7)
    lat0 = round(lat_top - step * (nrows - 1), 7)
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

    import numpy as np  # type: ignore[import-not-found]
    import rasterio  # type: ignore[import-not-found]
    from rasterio.transform import from_origin  # type: ignore[import-not-found]
    from rasterio.warp import Resampling, reproject  # type: ignore[import-not-found]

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
) -> dict[str, dict[str, Any]]:
    """Build deterministic ``sources.json`` input entries for WA outputs.

    Uses attribution text KEYS (pending Lawyer clearance — never invents legal prose)
    and sets ``disclaimerSet: "wadnr-wa"``.
    """
    if l28_input_mode != "gdb":
        raise ValueError("WA DS-22 L28 input_mode must be 'gdb'")
    if l29_input_mode not in _VALID_L29_INPUT_MODES:
        raise ValueError(f"Invalid WA L29 input_mode {l29_input_mode!r}")

    inputs: dict[str, dict[str, Any]] = {
        "zones.geojson": build_source_entry(
            source_id=str(zones_meta["id"]),
            dataset=str(zones_meta["dataset"]),
            version=str(zones_meta["version"]),
            origin=WA_ORIGIN,
            disclaimer_set=WA_DISCLAIMER_SET,
            attribution_key=str(zones_meta.get("attributionKey", WA_ATTRIBUTION_KEYS["zones"])),
            retrieved_at=retrieved_at,
            pinned_url=str(zones_meta["pinnedUrl"]),
            archive_path=str(zones_meta["archivePath"]),
            sha256=sha256_bytes(zones_bytes),
            byte_length=len(zones_bytes),
            archive_sha256=zones_meta.get("archiveSha256"),
            archive_bytes=zones_meta.get("archiveBytes"),
            input_mode={"l29": l29_input_mode, "l28": "gdb"},
        ),
        "safe-points.geojson": build_source_entry(
            source_id=str(safe_points_meta["id"]),
            dataset=str(safe_points_meta["dataset"]),
            version=str(safe_points_meta["version"]),
            origin=WA_ORIGIN,
            disclaimer_set=WA_DISCLAIMER_SET,
            attribution_key=str(
                safe_points_meta.get("attributionKey", WA_ATTRIBUTION_KEYS["safePoints"])
            ),
            retrieved_at=retrieved_at,
            pinned_url=str(safe_points_meta["pinnedUrl"]),
            archive_path=str(safe_points_meta["archivePath"]),
            sha256=sha256_bytes(safe_points_bytes),
            byte_length=len(safe_points_bytes),
            archive_sha256=safe_points_meta.get("archiveSha256"),
            archive_bytes=safe_points_meta.get("archiveBytes"),
        ),
    }
    if routes_bytes is not None and routes_meta is not None:
        inputs["routes.geojson"] = build_source_entry(
            source_id=str(routes_meta["id"]),
            dataset=str(routes_meta["dataset"]),
            version=str(routes_meta["version"]),
            origin=WA_ORIGIN,
            disclaimer_set=WA_DISCLAIMER_SET,
            attribution_key=str(routes_meta.get("attributionKey", WA_ATTRIBUTION_KEYS["routes"])),
            retrieved_at=retrieved_at,
            pinned_url=str(routes_meta["pinnedUrl"]),
            archive_path=str(routes_meta["archivePath"]),
            sha256=sha256_bytes(routes_bytes),
            byte_length=len(routes_bytes),
            archive_sha256=routes_meta.get("archiveSha256"),
            archive_bytes=routes_meta.get("archiveBytes"),
        )

    ordered = dict(sorted(inputs.items()))
    assert_no_wa_forbidden_terms(ordered, context="WA sources.json")
    return ordered


def _read_geojson_or_gdb_layer(path: Path, *, layer: str | None = None) -> dict[str, Any]:
    """Read a WA input layer from GeoJSON (stdlib) or FileGDB (lazy fiona + pyproj)."""
    if path.suffix.lower() in {".geojson", ".json"}:
        with path.open("r", encoding="utf-8") as stream:
            return json.load(stream)

    import fiona  # type: ignore[import-not-found]
    from pyproj import CRS, Transformer  # type: ignore[import-not-found]
    from shapely.geometry import mapping, shape  # type: ignore[import-not-found]
    from shapely.ops import transform as shp_transform  # type: ignore[import-not-found]

    open_kwargs: dict[str, Any] = {}
    if layer is not None:
        open_kwargs["layer"] = layer
    features: list[dict[str, Any]] = []
    with fiona.open(str(path), **open_kwargs) as src:
        src_crs = CRS.from_user_input(src.crs_wkt or src.crs) if (src.crs_wkt or src.crs) else None
        transformer = (
            Transformer.from_crs(src_crs, "EPSG:4326", always_xy=True)
            if src_crs is not None and src_crs != CRS.from_epsg(4326)
            else None
        )
        for record in src:
            geom = shape(record.geometry)
            if transformer is not None:
                geom = shp_transform(lambda x, y, z=None: transformer.transform(x, y), geom)
            props = dict(record.properties)
            oid = props.get("OBJECTID", record.id)
            features.append(
                {
                    "type": "Feature",
                    "id": oid,
                    "geometry": mapping(geom),
                    "properties": {**props, "OBJECTID": oid},
                }
            )
    return {"type": "FeatureCollection", "features": features}


def _resolve_required_path(settings: PackSettings, keys: Iterable[str], label: str) -> Path:
    for key in keys:
        resolved = settings.get_path(key)
        if resolved is not None:
            return resolved
    raise ConfigError(f"Washington prep requires one of {tuple(keys)!r} in config 'paths' for {label}")


def run_washington_prep(settings: PackSettings, *, output_dir: Path | None = None) -> dict[str, Any]:
    """Execute end-to-end Washington prep using paths in ``settings`` and write outputs."""
    out_dir = output_dir if output_dir is not None else settings.pack_path("work/prepared")
    out_dir.mkdir(parents=True, exist_ok=True)

    extra = settings.extra or {}
    l29_mode = str(extra.get("waL29InputMode", "gdb"))
    l28_mode = str(extra.get("waL28InputMode", "gdb"))
    layer_names = extra.get("waLayers") if isinstance(extra.get("waLayers"), Mapping) else {}

    l29_path = _resolve_required_path(settings, ("wa_l29", "wa_gdb"), "WA L29")
    l28_path = _resolve_required_path(settings, ("wa_l28_gdb", "wa_gdb"), "WA L28 (GDB)")
    l26_path = _resolve_required_path(settings, ("wa_l26", "wa_gdb"), "WA L26")

    l29_fc = _read_geojson_or_gdb_layer(l29_path, layer=layer_names.get("l29"))
    l28_fc = _read_geojson_or_gdb_layer(l28_path, layer=layer_names.get("l28"))
    l26_fc = _read_geojson_or_gdb_layer(l26_path, layer=layer_names.get("l26"))

    zones_fc = prepare_wa_zones(
        l29_fc,
        l28_fc,
        settings.bounds,
        l29_input_mode=l29_mode,
        l28_input_mode=l28_mode,
    )
    points_fc = prepare_wa_safe_points(l26_fc, settings.bounds)

    zones_bytes, zones_sha = write_geojson(out_dir / "zones.geojson", zones_fc["features"])
    points_bytes, points_sha = write_geojson(out_dir / "safe-points.geojson", points_fc["features"])

    l20_path = settings.get_path("wa_l20")
    routes_summary: dict[str, Any] | None = None
    if l20_path is not None:
        l20_fc = _read_geojson_or_gdb_layer(l20_path, layer=layer_names.get("l20"))
        routes_fc = prepare_wa_routes(l20_fc, settings.bounds)
        assert routes_fc is not None
        routes_bytes, routes_sha = write_geojson(out_dir / "routes.geojson", routes_fc["features"])
        routes_summary = {
            "path": str(out_dir / "routes.geojson"),
            "count": len(routes_fc["features"]),
            "bytes": len(routes_bytes),
            "sha256": routes_sha,
        }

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
    }
    assert_no_wa_forbidden_terms(result, context="WA prep summary")
    return result
