# The Oregon Department of Geology and Mineral Industries (DOGAMI) publishes
# the evacuation layers used here. An evacuation zone is an area identified
# for evacuation. An assembly area is a designated gathering place after
# evacuation. WA DNR is the Washington Department of Natural Resources.
"""Oregon DOGAMI pack input preparation (Chunk A1).

SPECIAL CASE: DOGAMI / WA DNR source adapter (Oregon DOGAMI data format).

Generalized from the legacy single-region ``prep_dogami.py``:
- ROUTES (DOGAMI O-15-02) are optional and skipped cleanly when absent from ``paths``.
- ``assemblyMap`` accepts a list of map names (e.g. ``["Cannon Beach", "Arch Cape"]``)
  or ``"*"`` in generator mode (all maps intersecting the domain).
- Every emitted assembly point carries ``sourceId`` (``o1319-asm-<OBJECTID>``),
  ``tier: 1``, ``kind: "assembly-area"``, ``official: True``, and ``origin: "dogami"``.
- Writes deterministic ``sources.json`` metadata covering every emitted prepared file
  and pinned input hash.
- All geometry and property transformations run on in-memory GeoJSON dicts using
  only the Python standard library; GIS libraries (``fiona``, ``pyproj``, ``shapely``)
  are imported lazily inside file-reading functions only.
"""

from __future__ import annotations

import json
from collections.abc import Iterable, Mapping, Sequence
from pathlib import Path
from typing import Any

from .common import (
    build_extracted_input_pin,
    build_source_entry,
    canonical_json_bytes,
    clip_area_to_bounds,
    clip_lines_to_bounds,
    extract_object_id,
    is_gdb_directory_path,
    make_source_id,
    point_in_bounds,
    quantize_coord,
    resolve_archive_pin,
    sha256_bytes,
    sort_features,
    write_geojson,
    write_sources_json,
)
from .settings import AssemblyMapFilter, Bounds, ConfigError, PackSettings, normalize_assembly_map

# Keep agency credit, disclaimer, and zone meaning with the source layer.
# See docs/DATA-LICENSES.md, Sources for later packs.
OREGON_ORIGIN = "dogami"
OREGON_DISCLAIMER_SET = "dogami-or"
OREGON_ZONE_SEMANTICS = "evacuation-zone"

# Keep both O-15-02 bridge assumptions identifiable in the published routes.
DOGAMI_ROUTE_LAYERS: tuple[tuple[str, str], ...] = (
    ("EvacuationRoutes_XXL1_AllBridgesIntact_LowResolution", "XXL1-all-bridges-intact-low-res"),
    (
        "EvacuationRoutes_XXL1_RetrofittedBridgesOnly_LowResolution",
        "XXL1-retrofitted-bridges-only-low-res",
    ),
)

# The layer defines the outside-hazard category explicitly. Translate known
# agency labels so the category stays distinct from missing coverage.
# See docs/PREP-SCRIPTS.md, Oregon example.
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
    *,
    use_shapely_repair: bool = False,
) -> tuple[dict[str, Any], dict[str, int]]:
    """Clip, quantize, validate, and tag DOGAMI OTGC-1.0 layer 12 zone features to ``bounds``."""
    features = feature_collection.get("features")
    if not isinstance(features, Sequence):
        raise ValueError("Oregon zones input must be a GeoJSON FeatureCollection with 'features'")

    out: list[dict[str, Any]] = []
    stats: dict[str, int] = {}
    for feat in features:
        geom = feat.get("geometry")
        if not isinstance(geom, Mapping):
            raise ValueError("Oregon zone feature is missing geometry")
        clipped = clip_area_to_bounds(geom, bounds, use_shapely_repair=use_shapely_repair)
        if clipped is None:
            continue
        # Reject unrecognized categories so retained geometry cannot lose its
        # meaning for downstream evacuation checks.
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

    # The feature IDs and category counts have canonical order for repeatable output.
    sorted_out = sort_features(out)
    sorted_stats = dict(sorted(stats.items()))
    return {"type": "FeatureCollection", "features": sorted_out}, sorted_stats


def _matches_assembly_map(evac_map: Any, assembly_map: AssemblyMapFilter) -> bool:
    """Match a selected map name within the source label, or accept all maps in generator mode."""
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
    # The map filter selects the agency publications of interest. The domain
    # then limits the points to this pack's geographic coverage.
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
        # Key the source notes by the same ID for a separate lookup alongside the map.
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
    # Retain both bridge scenarios even where their routes overlap. The scenario
    # in the ID also distinguishes repeated source object IDs across layers.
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


def _validate_source_meta(meta: Any, label: str) -> dict[str, Any]:
    """Require the pinned source identity and a form of agency credit."""
    if not isinstance(meta, Mapping):
        raise ConfigError(f"Oregon prep requires pinned source metadata object 'sources.{label}'")
    required_str_fields = ("id", "dataset", "version", "pinnedUrl", "archivePath")
    for field in required_str_fields:
        val = meta.get(field)
        if not isinstance(val, str) or not val.strip():
            raise ConfigError(f"sources.{label}.{field} must be a non-empty string")
    # Permit a configured attribution text or a downstream lookup key.
    has_attr = isinstance(meta.get("attribution"), str) and bool(meta["attribution"].strip())
    has_key = isinstance(meta.get("attributionKey"), str) and bool(meta["attributionKey"].strip())
    if not has_attr and not has_key:
        raise ConfigError(f"sources.{label} requires a non-empty 'attribution' or 'attributionKey'")
    return dict(meta)


def build_oregon_sources(
    *,
    zones_bytes: bytes,
    safe_points_bytes: bytes,
    routes_bytes: bytes | None,
    retrieved_at: str,
    zones_meta: Mapping[str, Any],
    safe_points_meta: Mapping[str, Any],
    routes_meta: Mapping[str, Any] | None = None,
    zones_extracted_input: Mapping[str, Any] | None = None,
    safe_points_extracted_input: Mapping[str, Any] | None = None,
    routes_extracted_input: Mapping[str, Any] | None = None,
) -> dict[str, dict[str, Any]]:
    """Build deterministic ``sources.json`` input entries for prepared Oregon outputs."""
    # Keep the upstream archive pin, the read dataset, and the emitted byte hash
    # distinct so the prepared artifact can be traced to the agency release.
    inputs: dict[str, dict[str, Any]] = {
        "zones.geojson": build_source_entry(
            source_id=str(zones_meta["id"]),
            dataset=str(zones_meta["dataset"]),
            version=str(zones_meta["version"]),
            origin=OREGON_ORIGIN,
            disclaimer_set=OREGON_DISCLAIMER_SET,
            zone_semantics=OREGON_ZONE_SEMANTICS,
            license_id=zones_meta.get("license"),
            attribution=zones_meta.get("attribution"),
            attribution_key=zones_meta.get("attributionKey"),
            retrieved_at=retrieved_at,
            pinned_url=str(zones_meta["pinnedUrl"]),
            archive_path=str(zones_meta["archivePath"]),
            archive_sha256=zones_meta.get("archiveSha256"),  # type: ignore[arg-type]
            archive_bytes=zones_meta.get("archiveBytes"),  # type: ignore[arg-type]
            sha256=sha256_bytes(zones_bytes),
            byte_length=len(zones_bytes),
            extracted_input=zones_extracted_input,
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
            origin=OREGON_ORIGIN,
            disclaimer_set=OREGON_DISCLAIMER_SET,
            license_id=routes_meta.get("license"),
            attribution=routes_meta.get("attribution"),
            attribution_key=routes_meta.get("attributionKey"),
            retrieved_at=retrieved_at,
            pinned_url=str(routes_meta["pinnedUrl"]),
            archive_path=str(routes_meta["archivePath"]),
            archive_sha256=routes_meta.get("archiveSha256"),  # type: ignore[arg-type]
            archive_bytes=routes_meta.get("archiveBytes"),  # type: ignore[arg-type]
            sha256=sha256_bytes(routes_bytes),
            byte_length=len(routes_bytes),
            extracted_input=routes_extracted_input,
        )
    return dict(sorted(inputs.items()))


def _read_geojson_file(path: Path) -> dict[str, Any]:
    """Read raw GeoJSON with the standard library, assuming WGS84 without checking ``crs``."""
    with path.open("r", encoding="utf-8") as stream:
        return json.load(stream)


def _read_oregon_points_file(path: Path) -> dict[str, Any]:
    """Read O-13-19 assembly points from GeoJSON (stdlib) or Shapefile (lazy fiona+pyproj)."""
    if path.suffix.lower() in {".geojson", ".json"}:
        return _read_geojson_file(path)

    # Lazy GIS import for real shapefile runs (EPSG:2994 -> EPSG:4326)
    import fiona  # type: ignore[import-not-found]
    from pyproj import Transformer  # type: ignore[import-not-found]

    # Assume EPSG:2994 (NAD83(HARN) / Oregon GIC Lambert (ft)) without checking
    # the layer's .prj or CRS.
    # Emit WGS84 longitude and latitude in degrees for clipping against the pack domain.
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
    # The JSON path also accepts a single collection for tests without a geodatabase.
    if path.suffix.lower() in {".geojson", ".json"}:
        data = _read_geojson_file(path)
        if "scenarios" in data and isinstance(data["scenarios"], Mapping):
            return {str(k): v for k, v in data["scenarios"].items()}
        return {"default": data}

    import fiona  # type: ignore[import-not-found]
    from pyproj import Transformer  # type: ignore[import-not-found]
    from shapely.geometry import mapping, shape  # type: ignore[import-not-found]
    from shapely.ops import transform as shp_transform  # type: ignore[import-not-found]

    available_layers = list(fiona.listlayers(str(path)))
    # Check for both bridge scenarios before reading either archive layer.
    for layer_name, _ in DOGAMI_ROUTE_LAYERS:
        if layer_name not in available_layers:
            raise ConfigError(
                f"Expected DOGAMI route layer {layer_name!r} not found in {path.name}; "
                f"available layers: {available_layers!r}"
            )

    transformer = Transformer.from_crs("EPSG:2994", "EPSG:4326", always_xy=True)
    scenarios: dict[str, dict[str, Any]] = {}
    # Keep the bridge scenarios separate when collecting the reprojected features.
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
    """Use the first configured path alias for the required layer."""
    for key in keys:
        resolved = settings.get_path(key)
        if resolved is not None:
            return resolved
    raise ConfigError(f"Oregon prep requires one of {tuple(keys)!r} in config 'paths' for {label}")


def _require_oregon_sources_config(
    settings: PackSettings,
    *,
    has_routes: bool,
) -> tuple[str, dict[str, Any], dict[str, Any], dict[str, Any] | None]:
    """Require source credit for the mandatory layers and any enabled routes."""
    sources_cfg = settings.sources
    if not isinstance(sources_cfg, Mapping):
        raise ConfigError(
            "Oregon prep requires a 'sources' config object with 'retrievedAt', 'zones', and 'safePoints'"
        )
    retrieved_at = sources_cfg.get("retrievedAt")
    if not isinstance(retrieved_at, str) or not retrieved_at.strip():
        raise ConfigError("sources.retrievedAt must be a non-empty ISO 8601 timestamp string")
    zones_meta = _validate_source_meta(sources_cfg.get("zones"), "zones")
    safe_points_meta = _validate_source_meta(sources_cfg.get("safePoints"), "safePoints")
    routes_meta: dict[str, Any] | None = None
    if has_routes:
        routes_meta = _validate_source_meta(sources_cfg.get("routes"), "routes")
    return retrieved_at.strip(), zones_meta, safe_points_meta, routes_meta


def run_oregon_prep(settings: PackSettings, *, output_dir: Path | None = None) -> dict[str, Any]:
    """Execute end-to-end Oregon prep using paths and pinned source metadata in ``settings``."""
    out_dir = output_dir if output_dir is not None else settings.pack_path("work/prepared")

    zones_src_path = _resolve_required_path(settings, ("dogami_zones", "zones"), "zones")
    points_src_path = _resolve_required_path(
        settings, ("dogami_assembly_areas", "assembly_areas", "safe_points"), "safe points"
    )
    routes_path = _resolve_routes_path(settings)
    assembly_map = settings.assembly_map
    if assembly_map is None:
        raise ConfigError("Oregon prep requires 'assemblyMap' (list of map names or '*')")

    retrieved_at, raw_zones_meta, raw_safe_points_meta, raw_routes_meta = (
        _require_oregon_sources_config(settings, has_routes=routes_path is not None)
    )

    # Resolve archive pins and extracted-input pins BEFORE writing any output files.
    zones_meta = resolve_archive_pin(
        raw_zones_meta, root=settings.root, label="zones", src_path=zones_src_path
    )
    safe_points_meta = resolve_archive_pin(
        raw_safe_points_meta, root=settings.root, label="safePoints", src_path=points_src_path
    )
    routes_meta: dict[str, Any] | None = None
    if routes_path is not None and raw_routes_meta is not None:
        routes_meta = resolve_archive_pin(
            raw_routes_meta, root=settings.root, label="routes", src_path=routes_path
        )

    # Record the read dataset by file digest, shapefile components, or selected
    # geodatabase layers as appropriate.
    zones_extracted = build_extracted_input_pin(
        zones_src_path,
        root=settings.root,
        archive_path=str(zones_meta["archivePath"]),
        archive_sha256=str(zones_meta["archiveSha256"]),
        archive_bytes=int(zones_meta["archiveBytes"]),
    )
    safe_points_extracted = build_extracted_input_pin(
        points_src_path,
        root=settings.root,
        archive_path=str(safe_points_meta["archivePath"]),
        archive_sha256=str(safe_points_meta["archiveSha256"]),
        archive_bytes=int(safe_points_meta["archiveBytes"]),
    )
    routes_extracted: dict[str, Any] | None = None
    if routes_path is not None and routes_meta is not None:
        routes_extracted = build_extracted_input_pin(
            routes_path,
            root=settings.root,
            archive_path=str(routes_meta["archivePath"]),
            archive_sha256=str(routes_meta["archiveSha256"]),
            archive_bytes=int(routes_meta["archiveBytes"]),
            gdb_layers=(
                [layer for layer, _ in DOGAMI_ROUTE_LAYERS]
                if is_gdb_directory_path(routes_path)
                else None
            ),
        )

    extra = settings.extra or {}
    # Opt into polygon repair for inputs that require it. In-memory validation
    # is the default and does not load the optional geometry library.
    use_shapely_repair = bool(extra.get("useShapelyRepair", False))

    zones_fc, zone_stats = prepare_oregon_zones(
        _read_geojson_file(zones_src_path),
        settings.bounds,
        use_shapely_repair=use_shapely_repair,
    )
    points_fc, notes = prepare_oregon_safe_points(
        _read_oregon_points_file(points_src_path),
        settings.bounds,
        assembly_map,
    )
    routes_fc: dict[str, Any] | None = None
    if routes_path is not None:
        routes_fc = prepare_oregon_routes(_read_oregon_routes_gdb(routes_path), settings.bounds)
        assert routes_fc is not None

    # All configured geometry is prepared before the first output is written.
    out_dir.mkdir(parents=True, exist_ok=True)
    zones_bytes, zones_sha = write_geojson(out_dir / "zones.geojson", zones_fc["features"])
    points_bytes, points_sha = write_geojson(out_dir / "safe-points.geojson", points_fc["features"])
    notes_bytes = canonical_json_bytes(notes)
    (out_dir / "safe-points-notes.json").write_bytes(notes_bytes)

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

    sources_inputs = build_oregon_sources(
        zones_bytes=zones_bytes,
        safe_points_bytes=points_bytes,
        routes_bytes=routes_bytes,
        retrieved_at=retrieved_at,
        zones_meta=zones_meta,
        safe_points_meta=safe_points_meta,
        routes_meta=routes_meta,
        zones_extracted_input=zones_extracted,
        safe_points_extracted_input=safe_points_extracted,
        routes_extracted_input=routes_extracted,
    )
    sources_doc: dict[str, Any] = {
        "region": settings.region,
        "bounds": list(settings.bounds),
        "disclaimerSet": OREGON_DISCLAIMER_SET,
        "zoneSemantics": OREGON_ZONE_SEMANTICS,
        "inputs": sources_inputs,
    }
    if settings.state is not None:
        sources_doc["state"] = settings.state
    for opt_key in ("packId", "packVersion"):
        if opt_key in extra and isinstance(extra[opt_key], str) and extra[opt_key].strip():
            sources_doc[opt_key] = extra[opt_key].strip()

    sources_bytes, sources_sha = write_sources_json(out_dir / "sources.json", sources_doc)

    return {
        "region": settings.region,
        "bounds": list(settings.bounds),
        "disclaimerSet": OREGON_DISCLAIMER_SET,
        "zoneSemantics": OREGON_ZONE_SEMANTICS,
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
        "sources": {
            "path": str(out_dir / "sources.json"),
            "bytes": len(sources_bytes),
            "sha256": sources_sha,
        },
    }
