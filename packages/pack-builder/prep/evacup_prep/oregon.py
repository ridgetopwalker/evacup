"""Oregon DOGAMI pack input preparation (Chunk A1).

Generalized from the legacy single-region ``prep_dogami.py``:
- ROUTES (DOGAMI O-15-02) are optional and skipped cleanly when absent from ``paths``.
- ``assemblyMap`` accepts a list of map names (e.g. ``["Cannon Beach", "Arch Cape"]``)
  or ``"*"`` in generator mode (all maps intersecting the domain).
- Every emitted assembly point carries ``sourceId`` (``o1319-asm-<OBJECTID>``),
  ``tier: 1``, ``kind: "assembly-area"``, ``official: True``, and ``origin: "dogami"``.
- All geometry and property transformations run on in-memory GeoJSON dicts using
  only the Python standard library; GIS libraries (``fiona``, ``pyproj``) are
  imported lazily inside file-reading functions only.
"""

from __future__ import annotations

import json
from collections.abc import Iterable, Mapping, Sequence
from pathlib import Path
from typing import Any

from .common import (
    build_source_entry,
    canonical_json_bytes,
    clip_area_to_bounds,
    clip_lines_to_bounds,
    extract_object_id,
    make_source_id,
    point_in_bounds,
    quantize_coord,
    sha256_bytes,
    sort_features,
    write_geojson,
)
from .settings import AssemblyMapFilter, Bounds, ConfigError, PackSettings, normalize_assembly_map

OREGON_ORIGIN = "dogami"
OREGON_DISCLAIMER_SET = "dogami-or"
OREGON_ZONE_SEMANTICS = "evacuation-zone"

DOGAMI_ROUTE_LAYERS: tuple[tuple[str, str], ...] = (
    ("EvacuationRoutes_XXL1_AllBridgesIntact_LowResolution", "XXL1-all-bridges-intact-low-res"),
    (
        "EvacuationRoutes_XXL1_RetrofittedBridgesOnly_LowResolution",
        "XXL1-retrofitted-bridges-only-low-res",
    ),
)

_REGION_TO_PROPS: dict[str, dict[str, Any]] = {
    "Local Tsunami Evacuation Zone": {
        "hazard": "tsunami",
        "tsunamiSource": "local",
        "zoneSemantics": OREGON_ZONE_SEMANTICS,
        "origin": OREGON_ORIGIN,
    },
    "Distant Tsunami Evacuation Zone": {
        "hazard": "tsunami",
        "tsunamiSource": "distant",
        "zoneSemantics": OREGON_ZONE_SEMANTICS,
        "origin": OREGON_ORIGIN,
    },
    "Outside Hazard Area": {
        "hazard": "tsunami",
        "outsideHazard": True,
        "zoneSemantics": OREGON_ZONE_SEMANTICS,
        "origin": OREGON_ORIGIN,
    },
    "OPTIONAL - Outside Hazard Area": {
        "hazard": "tsunami",
        "outsideHazard": True,
        "zoneSemantics": OREGON_ZONE_SEMANTICS,
        "origin": OREGON_ORIGIN,
    },
}


def prepare_oregon_zones(
    feature_collection: Mapping[str, Any],
    bounds: Bounds,
) -> tuple[dict[str, Any], dict[str, int]]:
    """Clip, quantize, and tag DOGAMI OTGC-1.0 layer 12 zone features to ``bounds``."""
    features = feature_collection.get("features")
    if not isinstance(features, Sequence):
        raise ValueError("Oregon zones input must be a GeoJSON FeatureCollection with 'features'")

    out: list[dict[str, Any]] = []
    stats: dict[str, int] = {}
    for feat in features:
        geom = feat.get("geometry")
        if not isinstance(geom, Mapping):
            raise ValueError("Oregon zone feature is missing geometry")
        clipped = clip_area_to_bounds(geom, bounds)
        if clipped is None:
            continue
        props = feat.get("properties") or {}
        region_label = props.get("Tsunami_Region")
        if region_label not in _REGION_TO_PROPS:
            raise ValueError(f"Unknown DOGAMI Tsunami_Region: {region_label!r}")
        oid = extract_object_id(feat)
        feat_id = f"otgc1-z{oid}"
        stats[region_label] = stats.get(region_label, 0) + 1
        out.append(
            {
                "type": "Feature",
                "id": feat_id,
                "geometry": clipped,
                "properties": dict(_REGION_TO_PROPS[region_label]),
            }
        )

    sorted_out = sort_features(out)
    sorted_stats = dict(sorted(stats.items()))
    return {"type": "FeatureCollection", "features": sorted_out}, sorted_stats


def _matches_assembly_map(evac_map: Any, assembly_map: AssemblyMapFilter) -> bool:
    if assembly_map == "*":
        return True
    text = str(evac_map or "")
    return any(name in text for name in assembly_map)


def prepare_oregon_safe_points(
    feature_collection: Mapping[str, Any],
    bounds: Bounds,
    assembly_map: AssemblyMapFilter | str | Sequence[str],
) -> tuple[dict[str, Any], dict[str, Any]]:
    """Filter, quantize, and tag DOGAMI O-13-19 assembly areas inside ``bounds``.

    ``assembly_map`` may be a list of map names (e.g. ``["Cannon Beach", "Arch Cape"]``)
    or ``"*"`` for generator mode (all maps intersecting ``bounds``).
    """
    normalized_filter = normalize_assembly_map(assembly_map)
    if normalized_filter is None:
        raise ConfigError("Oregon safe-point prep requires assembly_map (list of names or '*')")

    features = feature_collection.get("features")
    if not isinstance(features, Sequence):
        raise ValueError("Oregon safe-points input must be a GeoJSON FeatureCollection with 'features'")

    emitted: list[dict[str, Any]] = []
    notes: dict[str, Any] = {}
    for feat in features:
        props = feat.get("properties") or {}
        if not _matches_assembly_map(props.get("Evac_Map"), normalized_filter):
            continue
        geom = feat.get("geometry")
        if not isinstance(geom, Mapping) or geom.get("type") != "Point":
            raise ValueError("Oregon safe-point feature must have Point geometry")
        coords = geom.get("coordinates")
        if not isinstance(coords, Sequence) or len(coords) < 2:
            raise ValueError("Oregon safe-point Point geometry requires [lon, lat]")
        lon, lat = float(coords[0]), float(coords[1])
        if not point_in_bounds(lon, lat, bounds):
            continue
        oid = extract_object_id(feat)
        source_id = make_source_id("o1319-asm", oid)
        raw_name = props.get("Location")
        if not isinstance(raw_name, str) or not raw_name.strip():
            raise ValueError(f"Oregon assembly point {source_id} is missing Location name")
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
                    "origin": OREGON_ORIGIN,
                },
            }
        )
        notes[source_id] = props.get("notes")

    sorted_points = sort_features(emitted)
    sorted_notes = {k: notes[k] for k in sorted(notes)}
    return {"type": "FeatureCollection", "features": sorted_points}, sorted_notes


def prepare_oregon_routes(
    scenario_collections: Mapping[str, Mapping[str, Any]] | None,
    bounds: Bounds,
) -> dict[str, Any] | None:
    """Clip and quantize optional DOGAMI O-15-02 evacuation routes.

    Returns ``None`` when ``scenario_collections`` is ``None`` (routes omitted).
    """
    if scenario_collections is None:
        return None

    emitted: list[dict[str, Any]] = []
    for scenario in sorted(scenario_collections):
        collection = scenario_collections[scenario]
        features = collection.get("features")
        if not isinstance(features, Sequence):
            raise ValueError(f"Oregon routes scenario {scenario!r} must have 'features'")
        for feat in features:
            geom = feat.get("geometry")
            if not isinstance(geom, Mapping):
                raise ValueError(f"Oregon route feature in {scenario!r} is missing geometry")
            clipped = clip_lines_to_bounds(geom, bounds)
            if clipped is None:
                continue
            oid = extract_object_id(feat)
            feat_id = f"o1502-{scenario}-{oid}"
            emitted.append(
                {
                    "type": "Feature",
                    "id": feat_id,
                    "geometry": clipped,
                    "properties": {
                        "scenario": scenario,
                        "origin": OREGON_ORIGIN,
                    },
                }
            )
    return {"type": "FeatureCollection", "features": sort_features(emitted)}


def build_oregon_sources(
    *,
    zones_bytes: bytes,
    safe_points_bytes: bytes,
    routes_bytes: bytes | None,
    retrieved_at: str,
    zones_meta: Mapping[str, Any],
    safe_points_meta: Mapping[str, Any],
    routes_meta: Mapping[str, Any] | None = None,
) -> dict[str, dict[str, Any]]:
    """Build deterministic ``sources.json`` input entries for prepared Oregon outputs."""
    inputs: dict[str, dict[str, Any]] = {
        "zones.geojson": build_source_entry(
            source_id=str(zones_meta["id"]),
            dataset=str(zones_meta["dataset"]),
            version=str(zones_meta["version"]),
            origin=OREGON_ORIGIN,
            disclaimer_set=OREGON_DISCLAIMER_SET,
            license_id=zones_meta.get("license"),
            attribution=zones_meta.get("attribution"),
            attribution_key=zones_meta.get("attributionKey"),
            retrieved_at=retrieved_at,
            pinned_url=str(zones_meta["pinnedUrl"]),
            archive_path=str(zones_meta["archivePath"]),
            sha256=sha256_bytes(zones_bytes),
            byte_length=len(zones_bytes),
            archive_sha256=zones_meta.get("archiveSha256"),
            archive_bytes=zones_meta.get("archiveBytes"),
        ),
        "safe-points.geojson": build_source_entry(
            source_id=str(safe_points_meta["id"]),
            dataset=str(safe_points_meta["dataset"]),
            version=str(safe_points_meta["version"]),
            origin=OREGON_ORIGIN,
            disclaimer_set=OREGON_DISCLAIMER_SET,
            license_id=safe_points_meta.get("license"),
            attribution=safe_points_meta.get("attribution"),
            attribution_key=safe_points_meta.get("attributionKey"),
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
            origin=OREGON_ORIGIN,
            disclaimer_set=OREGON_DISCLAIMER_SET,
            license_id=routes_meta.get("license"),
            attribution=routes_meta.get("attribution"),
            attribution_key=routes_meta.get("attributionKey"),
            retrieved_at=retrieved_at,
            pinned_url=str(routes_meta["pinnedUrl"]),
            archive_path=str(routes_meta["archivePath"]),
            sha256=sha256_bytes(routes_bytes),
            byte_length=len(routes_bytes),
            archive_sha256=routes_meta.get("archiveSha256"),
            archive_bytes=routes_meta.get("archiveBytes"),
        )
    return dict(sorted(inputs.items()))


def _read_geojson_file(path: Path) -> dict[str, Any]:
    with path.open("r", encoding="utf-8") as stream:
        return json.load(stream)


def _read_oregon_points_file(path: Path) -> dict[str, Any]:
    """Read O-13-19 assembly points from GeoJSON (stdlib) or Shapefile (lazy fiona+pyproj)."""
    if path.suffix.lower() in {".geojson", ".json"}:
        return _read_geojson_file(path)

    # Lazy GIS import for real shapefile runs (EPSG:2994 -> EPSG:4326)
    import fiona  # type: ignore[import-not-found]
    from pyproj import Transformer  # type: ignore[import-not-found]

    transformer = Transformer.from_crs("EPSG:2994", "EPSG:4326", always_xy=True)
    features: list[dict[str, Any]] = []
    with fiona.open(str(path)) as src:
        for record in src:
            props = dict(record.properties)
            if "OBJECTID" not in props:
                props["OBJECTID"] = record.id
            coords = record.geometry.coordinates
            lon, lat = transformer.transform(coords[0], coords[1])
            features.append(
                {
                    "type": "Feature",
                    "id": props["OBJECTID"],
                    "geometry": {"type": "Point", "coordinates": [lon, lat]},
                    "properties": props,
                }
            )
    return {"type": "FeatureCollection", "features": features}


def _read_oregon_routes_gdb(path: Path) -> dict[str, dict[str, Any]]:
    """Read O-15-02 routes from JSON (for stdlib tests) or FileGDB (lazy fiona+pyproj+shapely)."""
    if path.suffix.lower() in {".geojson", ".json"}:
        data = _read_geojson_file(path)
        if "scenarios" in data and isinstance(data["scenarios"], Mapping):
            return {str(k): v for k, v in data["scenarios"].items()}
        return {"default": data}

    import fiona  # type: ignore[import-not-found]
    from pyproj import Transformer  # type: ignore[import-not-found]
    from shapely.geometry import mapping, shape  # type: ignore[import-not-found]
    from shapely.ops import transform as shp_transform  # type: ignore[import-not-found]

    transformer = Transformer.from_crs("EPSG:2994", "EPSG:4326", always_xy=True)
    scenarios: dict[str, dict[str, Any]] = {}
    for layer_name, scenario in DOGAMI_ROUTE_LAYERS:
        features: list[dict[str, Any]] = []
        with fiona.open(str(path), layer=layer_name) as src:
            for record in src:
                geom = shp_transform(
                    lambda x, y, z=None: transformer.transform(x, y),
                    shape(record.geometry),
                )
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
        scenarios[scenario] = {"type": "FeatureCollection", "features": features}
    return scenarios


def _resolve_routes_path(settings: PackSettings) -> Path | None:
    """Check canonical routes path keys; return ``None`` when routes are absent."""
    for key in ("o1502_routes_gdb", "routes_gdb", "routes"):
        resolved = settings.get_path(key)
        if resolved is not None:
            return resolved
    return None


def _resolve_required_path(settings: PackSettings, keys: Iterable[str], label: str) -> Path:
    for key in keys:
        resolved = settings.get_path(key)
        if resolved is not None:
            return resolved
    raise ConfigError(f"Oregon prep requires one of {tuple(keys)!r} in config 'paths' for {label}")


def run_oregon_prep(settings: PackSettings, *, output_dir: Path | None = None) -> dict[str, Any]:
    """Execute end-to-end Oregon prep using paths in ``settings`` and write outputs."""
    out_dir = output_dir if output_dir is not None else settings.pack_path("work/prepared")
    out_dir.mkdir(parents=True, exist_ok=True)

    zones_src_path = _resolve_required_path(settings, ("dogami_zones", "zones"), "zones")
    points_src_path = _resolve_required_path(
        settings, ("dogami_assembly_areas", "assembly_areas", "safe_points"), "safe points"
    )
    assembly_map = settings.assembly_map
    if assembly_map is None:
        raise ConfigError("Oregon prep requires 'assemblyMap' (list of map names or '*')")

    zones_fc, zone_stats = prepare_oregon_zones(_read_geojson_file(zones_src_path), settings.bounds)
    points_fc, notes = prepare_oregon_safe_points(
        _read_oregon_points_file(points_src_path),
        settings.bounds,
        assembly_map,
    )

    zones_bytes, zones_sha = write_geojson(out_dir / "zones.geojson", zones_fc["features"])
    points_bytes, points_sha = write_geojson(out_dir / "safe-points.geojson", points_fc["features"])
    notes_bytes = canonical_json_bytes(notes)
    (out_dir / "safe-points-notes.json").write_bytes(notes_bytes)

    routes_path = _resolve_routes_path(settings)
    routes_summary: dict[str, Any] | None = None
    if routes_path is not None:
        routes_fc = prepare_oregon_routes(_read_oregon_routes_gdb(routes_path), settings.bounds)
        assert routes_fc is not None
        routes_bytes, routes_sha = write_geojson(out_dir / "routes.geojson", routes_fc["features"])
        routes_summary = {
            "path": str(out_dir / "routes.geojson"),
            "count": len(routes_fc["features"]),
            "bytes": len(routes_bytes),
            "sha256": routes_sha,
        }

    return {
        "region": settings.region,
        "bounds": list(settings.bounds),
        "zones": {
            "path": str(out_dir / "zones.geojson"),
            "count": len(zones_fc["features"]),
            "bytes": len(zones_bytes),
            "sha256": zones_sha,
            "stats": zone_stats,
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
