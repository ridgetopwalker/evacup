"""Unit tests for Washington WA DNR DS-22 prep (Chunk A2)."""

from __future__ import annotations

import io
import json
import math
import os
import sys
import tempfile
import types
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest import mock

from evacup_prep import (
    WA_5M_STEP_DEG,
    WA_ATTRIBUTION_KEYS,
    WA_DISCLAIMER_SET,
    WA_FILEGDB_DRIVERS,
    WA_ORIGIN,
    WA_ZONE_SEMANTICS,
    ConfigError,
    assert_no_wa_forbidden_terms,
    build_wa_sources,
    canonical_json_bytes,
    compute_wa_5m_grid_spec,
    load_settings,
    point_in_bounds,
    prepare_wa_routes,
    prepare_wa_safe_points,
    prepare_wa_zones,
    resample_wa_dem_3m_to_5m,
    resolve_wa_layer_selectors,
    run_washington_prep,
    settings_from_dict,
    sha256_bytes,
    sha256_file,
    validate_filegdb_driver,
    validate_gdb_layer_metadata,
    validate_quantized_area_geometry,
    validate_wa_l28_gdb_provenance,
)
from evacup_prep.__main__ import main

SYNTH_WA_BOUNDS = (-10.08, 20.28, -10.06, 20.30)
DUMMY_GDB_SHA256 = "a" * 64
DUMMY_GDB_BYTES = 123456


def _sample_wa_sources(*, include_routes: bool = False) -> dict:
    sources: dict = {
        "retrievedAt": "2026-12-05T00:00:00Z",
        "zones": {
            "id": "wadnr-ds22-hazard-areas",
            "dataset": "WA DNR WGS DS-22 L29/L28",
            "version": "2.4",
            "license": "WA DNR Open Data",
            "pinnedUrl": "https://example.org/ger_portal_tsunami_hazard_20261005.zip",
            "archivePath": "archives/ger_portal_tsunami_hazard.zip",
            "archiveSha256": DUMMY_GDB_SHA256,
            "archiveBytes": DUMMY_GDB_BYTES,
        },
        "safePoints": {
            "id": "wadnr-ds22-assembly-areas",
            "dataset": "WA DNR WGS DS-22 L26",
            "version": "2.4",
            "license": "WA DNR Open Data",
            "pinnedUrl": "https://example.org/ger_portal_tsunami_hazard_20261005.zip",
            "archivePath": "archives/ger_portal_tsunami_hazard.zip",
            "archiveSha256": DUMMY_GDB_SHA256,
            "archiveBytes": DUMMY_GDB_BYTES,
        },
    }
    if include_routes:
        sources["routes"] = {
            "id": "wadnr-ds22-routes",
            "dataset": "WA DNR WGS DS-22 L20",
            "version": "2.4",
            "license": "WA DNR Open Data",
            "pinnedUrl": "https://example.org/ger_portal_tsunami_hazard_20261005.zip",
            "archivePath": "archives/ger_portal_tsunami_hazard.zip",
            "archiveSha256": DUMMY_GDB_SHA256,
            "archiveBytes": DUMMY_GDB_BYTES,
        }
    return sources


def _make_l28_provenance(l28_path: Path, **overrides: object) -> dict:
    actual_sha, _ = sha256_file(l28_path)
    sha_key = "extractedGeojsonSha256" if l28_path.suffix.lower() in {".geojson", ".json"} else "extractedFileSha256"
    prov: dict = {
        "sourceFormat": "filegdb",
        "gdbArchivePath": "archives/ger_portal_tsunami_hazard.zip",
        "gdbArchiveSha256": DUMMY_GDB_SHA256,
        "gdbArchiveBytes": DUMMY_GDB_BYTES,
        "gdbLayer": "Tsunami_Inundation_Alaska_M92",
        "extractedTool": "ogr2ogr 3.9.2",
        "extractedAt": "2026-12-05T00:00:00Z",
        sha_key: actual_sha,
    }
    prov.update(overrides)
    return prov


def _make_stub_fiona(
    *,
    driver: str,
    layers: dict[str, dict],
) -> types.ModuleType:
    """Create a stdlib stub for ``fiona`` with configurable ``src.driver``, schema, and records."""
    fake_fiona = types.ModuleType("fiona")
    fake_fiona.listlayers = lambda _path: list(layers.keys())  # type: ignore[attr-defined]

    class _FakeDataset:
        def __init__(self, layer_spec: dict) -> None:
            self.driver = layer_spec.get("driver", driver)
            self.schema = layer_spec["schema"]
            self.crs = layer_spec.get("crs")
            self.crs_wkt = layer_spec.get("crs_wkt")
            self._records = list(layer_spec["records"])

        def __enter__(self) -> _FakeDataset:
            return self

        def __exit__(self, *_args: object) -> None:
            return None

        def __iter__(self):
            return iter(self._records)

    def _open(_path: str, layer: str | None = None) -> _FakeDataset:
        if layer is None or layer not in layers:
            raise KeyError(f"Unknown stub layer {layer!r}")
        return _FakeDataset(layers[layer])

    fake_fiona.open = _open  # type: ignore[attr-defined]
    return fake_fiona


def _assert_wa_coords_within_bounds(
    coords: object, bounds: tuple[float, float, float, float]
) -> None:
    if isinstance(coords, list) and coords and isinstance(coords[0], (int, float)):
        if not point_in_bounds(float(coords[0]), float(coords[1]), bounds):
            raise AssertionError(f"Coordinate {coords!r} lies outside WA bounds {bounds!r}")
        return
    if isinstance(coords, list):
        for item in coords:
            _assert_wa_coords_within_bounds(item, bounds)


def _verify_wa_real_data_vector_outputs(
    case: unittest.TestCase,
    *,
    cfg,
    summary: dict,
    out_dir: Path,
    expectations: dict,
) -> None:
    """Verify real-data WA vector outputs against pinned literal fixture expectations."""
    case.assertEqual(summary["disclaimerSet"], WA_DISCLAIMER_SET)
    case.assertEqual(summary["zoneSemantics"], WA_ZONE_SEMANTICS)
    case.assertEqual(summary["inputModes"]["l28"], "gdb")

    # Assert intended FileGDB archive input mode unless fixture explicitly pins another mode
    expected_l28_ext = expectations.get("expectedL28Extension", ".gdb")
    l28_src = cfg.get_path("wa_l28_gdb") or cfg.get_path("wa_gdb")
    case.assertIsNotNone(l28_src)
    assert l28_src is not None
    case.assertEqual(l28_src.suffix.lower(), expected_l28_ext.lower())

    for filename in ("zones.geojson", "safe-points.geojson", "sources.json"):
        fp = out_dir / filename
        case.assertTrue(fp.is_file(), f"Missing {filename}")
        case.assertNotIn("evacuation zone", fp.read_text(encoding="utf-8").lower())

    sources_doc = json.loads((out_dir / "sources.json").read_text(encoding="utf-8"))
    for fname in ("zones.geojson", "safe-points.geojson"):
        entry = sources_doc["inputs"][fname]
        case.assertEqual(entry["sha256"], sha256_bytes((out_dir / fname).read_bytes()))
        case.assertIn("archiveSha256", entry)
        case.assertIn("archiveBytes", entry)
    if expected_l28_ext.lower() == ".gdb":
        l28_pin = sources_doc["inputs"]["zones.geojson"]["pinnedInputs"]["l28"]
        case.assertEqual(l28_pin["format"], "filegdb")
        case.assertIn(l28_pin.get("driver"), WA_FILEGDB_DRIVERS)

    zones_fc = json.loads((out_dir / "zones.geojson").read_text(encoding="utf-8"))
    points_fc = json.loads((out_dir / "safe-points.geojson").read_text(encoding="utf-8"))

    zones_features = zones_fc["features"]
    points_features = points_fc["features"]
    local_zones = [f for f in zones_features if f["properties"].get("tsunamiSource") == "local"]
    distant_zones = [f for f in zones_features if f["properties"].get("tsunamiSource") == "distant"]

    case.assertGreaterEqual(len(local_zones), int(expectations.get("minLocalZoneCount", 1)))
    case.assertGreaterEqual(len(distant_zones), int(expectations.get("minDistantZoneCount", 1)))
    case.assertGreaterEqual(len(points_features), int(expectations.get("minSafePointCount", 1)))

    if "expectedZoneCount" in expectations:
        case.assertEqual(len(zones_features), expectations["expectedZoneCount"])
    if "expectedSafePointCount" in expectations:
        case.assertEqual(len(points_features), expectations["expectedSafePointCount"])

    zones_by_id = {f["id"]: f for f in zones_features}
    points_by_id = {f["id"]: f for f in points_features}

    for zid in expectations.get("expectedZoneIds", ()):
        case.assertIn(zid, zones_by_id)
    for pid in expectations.get("expectedSafePointIds", ()):
        case.assertIn(pid, points_by_id)

    for feat in zones_features:
        validate_quantized_area_geometry(feat["geometry"])
        _assert_wa_coords_within_bounds(feat["geometry"]["coordinates"], cfg.bounds)
        case.assertEqual(feat["properties"]["zoneSemantics"], "modeled-inundation")
        case.assertEqual(feat["properties"]["origin"], "wadnr")
        case.assertNotIn("outsideHazard", feat["properties"])

    for feat in points_features:
        coords = feat["geometry"]["coordinates"]
        case.assertTrue(point_in_bounds(coords[0], coords[1], cfg.bounds))
        case.assertEqual(feat["properties"]["tier"], 1)
        case.assertEqual(feat["properties"]["kind"], "assembly-area")
        case.assertTrue(feat["properties"]["official"])
        case.assertEqual(feat["properties"]["origin"], "wadnr")

    for sample in expectations.get("expectedSafePointSamples", ()):
        feat = points_by_id[sample["id"]]
        if "name" in sample:
            case.assertEqual(feat["properties"]["name"], sample["name"])
        if "coordinates" in sample:
            case.assertEqual(feat["geometry"]["coordinates"], sample["coordinates"])


def _verify_wa_resampled_raster(
    case: unittest.TestCase,
    *,
    dem_out: Path,
    bounds: tuple[float, float, float, float],
    dem_expectations: dict,
) -> None:
    """Reopen the warped 5 m GeoTIFF via lazy rasterio and assert CRS, transform, dims, coverage, and samples."""
    import numpy as np  # type: ignore[import-not-found]
    import rasterio  # type: ignore[import-not-found]

    spec = compute_wa_5m_grid_spec(bounds)
    expected_nrows = int(dem_expectations.get("expectedNrows", spec.nrows))
    expected_ncols = int(dem_expectations.get("expectedNcols", spec.ncols))
    expected_affine = tuple(dem_expectations.get("expectedAffine", spec.affine))
    expected_crs = str(dem_expectations.get("expectedCrs", "EPSG:4326"))
    min_valid_fraction = float(dem_expectations.get("minValidFraction", 0.01))
    case.assertGreater(min_valid_fraction, 0.0)

    with rasterio.open(str(dem_out)) as ds:
        crs_str = ds.crs.to_string() if hasattr(ds.crs, "to_string") else str(ds.crs)
        case.assertEqual(crs_str, expected_crs)
        case.assertEqual(ds.height, expected_nrows)
        case.assertEqual(ds.width, expected_ncols)
        actual_affine = tuple(ds.transform)[:6]
        for actual, expected in zip(actual_affine, expected_affine):
            case.assertAlmostEqual(actual, expected, places=9)

        band = ds.read(1)
        finite_mask = np.isfinite(band)
        valid_fraction = float(np.mean(finite_mask))
        case.assertGreaterEqual(
            valid_fraction,
            min_valid_fraction,
            f"Resampled raster valid-data coverage {valid_fraction:.4f} < {min_valid_fraction:.4f}",
        )

        samples = dem_expectations.get("samplePoints")
        case.assertTrue(
            isinstance(samples, list) and len(samples) >= 1,
            "Real-data DEM verification requires at least one pinned samplePoint with expectedElevationM",
        )
        for sample in samples:
            row, col = ds.index(float(sample["lon"]), float(sample["lat"]))
            case.assertTrue(0 <= row < ds.height and 0 <= col < ds.width)
            val = float(band[row, col])
            case.assertTrue(math.isfinite(val), f"Sample point {sample!r} landed on nodata")
            tol = float(sample.get("toleranceM", 0.5))
            case.assertLessEqual(
                abs(val - float(sample["expectedElevationM"])),
                tol,
                f"Sample elevation {val} m differs from expected {sample['expectedElevationM']} m (+/-{tol} m)",
            )


class TestWashingtonPrep(unittest.TestCase):
    def test_multipolygon_clip_and_l29_l28_tagging(self) -> None:
        l29 = {
            "type": "FeatureCollection",
            "features": [
                {
                    "type": "Feature",
                    "properties": {"OBJECTID": 346},
                    "geometry": {
                        "type": "MultiPolygon",
                        "coordinates": [
                            [
                                [
                                    [-10.10, 20.285],
                                    [-10.075, 20.285],
                                    [-10.075, 20.295],
                                    [-10.10, 20.295],
                                    [-10.10, 20.285],
                                ]
                            ],
                            [
                                [
                                    [-10.070, 20.282],
                                    [-10.062, 20.282],
                                    [-10.062, 20.298],
                                    [-10.070, 20.298],
                                    [-10.070, 20.282],
                                ],
                                [
                                    [-10.068, 20.286],
                                    [-10.068, 20.290],
                                    [-10.064, 20.290],
                                    [-10.064, 20.286],
                                    [-10.068, 20.286],
                                ],
                            ],
                            [
                                [
                                    [-12.00, 22.00],
                                    [-11.90, 22.00],
                                    [-11.90, 22.10],
                                    [-12.00, 22.10],
                                    [-12.00, 22.00],
                                ]
                            ],
                        ],
                    },
                }
            ],
        }
        l28 = {
            "type": "FeatureCollection",
            "features": [
                {
                    "type": "Feature",
                    "properties": {"OBJECTID": 280},
                    "geometry": {
                        "type": "Polygon",
                        "coordinates": [
                            [
                                [-10.078, 20.275],
                                [-10.072, 20.275],
                                [-10.072, 20.286],
                                [-10.078, 20.286],
                                [-10.078, 20.275],
                            ]
                        ],
                    },
                }
            ],
        }

        zones = prepare_wa_zones(l29, l28, SYNTH_WA_BOUNDS, l29_input_mode="rest", l28_input_mode="gdb")
        self.assertEqual([f["id"] for f in zones["features"]], ["wadnr-l28-280", "wadnr-l29-346"])

        f28, f29 = zones["features"]
        self.assertEqual(
            f28["properties"],
            {
                "hazard": "tsunami",
                "tsunamiSource": "distant",
                "zoneSemantics": "modeled-inundation",
                "origin": "wadnr",
                "sourceLayer": "ds22-l28-alaska-m92",
                "inputMode": "gdb",
            },
        )
        self.assertNotIn("outsideHazard", f28["properties"])

        self.assertEqual(
            f29["properties"],
            {
                "hazard": "tsunami",
                "tsunamiSource": "local",
                "zoneSemantics": "modeled-inundation",
                "origin": "wadnr",
                "sourceLayer": "ds22-l29-cascadia-l1",
                "inputMode": "rest",
            },
        )
        self.assertNotIn("outsideHazard", f29["properties"])

        self.assertEqual(f29["geometry"]["type"], "MultiPolygon")
        self.assertEqual(len(f29["geometry"]["coordinates"]), 2)
        part0_xs = [pt[0] for pt in f29["geometry"]["coordinates"][0][0]]
        self.assertEqual(min(part0_xs), -10.08)
        self.assertEqual(max(part0_xs), -10.075)
        self.assertEqual(len(f29["geometry"]["coordinates"][1]), 2)

        self.assertEqual(f28["geometry"]["type"], "Polygon")
        f28_ys = [pt[1] for pt in f28["geometry"]["coordinates"][0]]
        self.assertEqual(min(f28_ys), 20.28)
        self.assertEqual(max(f28_ys), 20.286)

        raw_text = canonical_json_bytes(zones).decode("utf-8").lower()
        self.assertNotIn("evacuation zone", raw_text)

    def test_l28_rejects_rest_input_mode(self) -> None:
        empty = {"type": "FeatureCollection", "features": []}
        with self.assertRaises(ValueError):
            prepare_wa_zones(empty, empty, SYNTH_WA_BOUNDS, l29_input_mode="gdb", l28_input_mode="rest")

    def test_l26_site_type_filter_and_golden_properties(self) -> None:
        l26 = {
            "type": "FeatureCollection",
            "features": [
                {
                    "type": "Feature",
                    "properties": {
                        "OBJECTID": 431,
                        "SITE_TYPE": "Post-tsunami assembly area",
                        "SITE_NAME": "Synthetic Hilltop Assembly",
                    },
                    "geometry": {"type": "Point", "coordinates": [-10.07123456, 20.29123456]},
                },
                {
                    "type": "Feature",
                    "properties": {
                        "OBJECTID": 432,
                        "SITE_TYPE": "Fire station",
                        "SITE_NAME": "Station 1",
                    },
                    "geometry": {"type": "Point", "coordinates": [-10.07, 20.29]},
                },
                {
                    "type": "Feature",
                    "properties": {
                        "OBJECTID": 433,
                        "SITE_TYPE": "Hospital",
                        "SITE_NAME": "Coastal Clinic",
                    },
                    "geometry": {"type": "Point", "coordinates": [-10.068, 20.29]},
                },
                {
                    "type": "Feature",
                    "properties": {
                        "OBJECTID": 434,
                        "SITE_TYPE": "Post-tsunami assembly area",
                        "SITE_NAME": "Outside Bounds Assembly",
                    },
                    "geometry": {"type": "Point", "coordinates": [-10.20, 20.29]},
                },
            ],
        }

        points = prepare_wa_safe_points(l26, SYNTH_WA_BOUNDS)
        self.assertEqual(len(points["features"]), 1)
        self.assertEqual(
            points["features"][0],
            {
                "type": "Feature",
                "id": "wadnr-l26-431",
                "geometry": {"type": "Point", "coordinates": [-10.0712346, 20.2912346]},
                "properties": {
                    "sourceId": "wadnr-l26-431",
                    "tier": 1,
                    "kind": "assembly-area",
                    "name": "Synthetic Hilltop Assembly",
                    "official": True,
                    "origin": WA_ORIGIN,
                },
            },
        )
        self.assertNotIn("evacuation zone", canonical_json_bytes(points).decode("utf-8").lower())

    def test_l26_rejects_wrong_geometry_or_missing_site_type_instead_of_silent_empty(self) -> None:
        wrong_geom = {
            "type": "FeatureCollection",
            "features": [
                {
                    "type": "Feature",
                    "properties": {"OBJECTID": 1},
                    "geometry": {
                        "type": "Polygon",
                        "coordinates": [
                            [
                                [-10.075, 20.285],
                                [-10.065, 20.285],
                                [-10.065, 20.295],
                                [-10.075, 20.295],
                                [-10.075, 20.285],
                            ]
                        ],
                    },
                }
            ],
        }
        with self.assertRaises(ValueError):
            prepare_wa_safe_points(wrong_geom, SYNTH_WA_BOUNDS)

        missing_field = {
            "type": "FeatureCollection",
            "features": [
                {
                    "type": "Feature",
                    "properties": {"OBJECTID": 2, "SITE_NAME": "No Site Type"},
                    "geometry": {"type": "Point", "coordinates": [-10.07, 20.29]},
                }
            ],
        }
        with self.assertRaises(ValueError):
            prepare_wa_safe_points(missing_field, SYNTH_WA_BOUNDS)

    def test_l20_routes_optional_and_clipped(self) -> None:
        self.assertIsNone(prepare_wa_routes(None, SYNTH_WA_BOUNDS))
        l20 = {
            "type": "FeatureCollection",
            "features": [
                {
                    "type": "Feature",
                    "properties": {"OBJECTID": 9, "ROUTE_NAME": "Hilltop Trail"},
                    "geometry": {
                        "type": "LineString",
                        "coordinates": [[-10.09, 20.29], [-10.07, 20.29]],
                    },
                }
            ],
        }
        routes = prepare_wa_routes(l20, SYNTH_WA_BOUNDS)
        assert routes is not None
        self.assertEqual(
            routes["features"][0],
            {
                "type": "Feature",
                "id": "wadnr-l20-9",
                "geometry": {"type": "LineString", "coordinates": [[-10.08, 20.29], [-10.07, 20.29]]},
                "properties": {
                    "origin": "wadnr",
                    "sourceLayer": "ds22-l20-routes",
                    "name": "Hilltop Trail",
                },
            },
        )
        self.assertNotIn("evacuation zone", canonical_json_bytes(routes).decode("utf-8").lower())

    def test_wa_5m_resample_grid_spec_literal_expected_values(self) -> None:
        spec = compute_wa_5m_grid_spec(SYNTH_WA_BOUNDS)
        self.assertEqual(spec.crs, "EPSG:4326")
        self.assertEqual(spec.resampling, "bilinear")
        self.assertEqual(spec.step_deg, WA_5M_STEP_DEG)
        self.assertEqual(spec.pad, 3)
        self.assertEqual(spec.ncols, 407)
        self.assertEqual(spec.nrows, 407)
        self.assertEqual(spec.lon0, -10.08015)
        self.assertEqual(spec.lat_top, 20.30015)
        self.assertEqual(spec.lat0, 20.27985)
        self.assertEqual(spec.origin_x, -10.080175)
        self.assertEqual(spec.origin_y, 20.300175)
        self.assertEqual(
            spec.gdal_geotransform,
            (-10.080175, 0.00005, 0.0, 20.300175, 0.0, -0.00005),
        )
        self.assertEqual(
            spec.affine,
            (0.00005, 0.0, -10.080175, 0.0, -0.00005, 20.300175),
        )

    def test_wa_sources_and_forbidden_term_guard(self) -> None:
        z_bytes = canonical_json_bytes({"type": "FeatureCollection", "features": []})
        p_bytes = canonical_json_bytes({"type": "FeatureCollection", "features": []})
        sample = _sample_wa_sources(include_routes=False)
        sources = build_wa_sources(
            zones_bytes=z_bytes,
            safe_points_bytes=p_bytes,
            routes_bytes=None,
            retrieved_at=sample["retrievedAt"],
            l29_input_mode="gdb",
            l28_input_mode="gdb",
            zones_meta=sample["zones"],
            safe_points_meta=sample["safePoints"],
        )
        self.assertEqual(sorted(sources.keys()), ["safe-points.geojson", "zones.geojson"])
        self.assertEqual(sources["zones.geojson"]["disclaimerSet"], WA_DISCLAIMER_SET)
        self.assertEqual(sources["zones.geojson"]["zoneSemantics"], WA_ZONE_SEMANTICS)
        self.assertEqual(sources["zones.geojson"]["attributionKey"], WA_ATTRIBUTION_KEYS["zones"])
        self.assertNotIn("attribution", sources["zones.geojson"])
        self.assertEqual(sources["zones.geojson"]["inputMode"], {"l29": "gdb", "l28": "gdb"})
        self.assertEqual(sources["zones.geojson"]["sha256"], sha256_bytes(z_bytes))
        self.assertEqual(sources["safe-points.geojson"]["disclaimerSet"], WA_DISCLAIMER_SET)
        self.assertEqual(
            sources["safe-points.geojson"]["attributionKey"], WA_ATTRIBUTION_KEYS["safePoints"]
        )
        self.assertNotIn("evacuation zone", canonical_json_bytes(sources).decode("utf-8").lower())

        with self.assertRaises(ValueError):
            assert_no_wa_forbidden_terms({"label": "Modeled Evacuation Zone"})

    def test_gdb_layer_selector_and_metadata_validation(self) -> None:
        gdb_path = Path("/tmp/ger_portal_tsunami_hazard.gdb")
        paths = {"l29": gdb_path, "l28": gdb_path, "l26": gdb_path}

        # Omitted waLayers for GDB must fail
        with self.assertRaises(ConfigError):
            resolve_wa_layer_selectors(paths, None)
        with self.assertRaises(ConfigError):
            resolve_wa_layer_selectors(paths, {"l29": "Layer_L29", "l28": "Layer_L28"})

        # Duplicate layer selectors on the same GDB must fail
        with self.assertRaises(ConfigError):
            resolve_wa_layer_selectors(
                paths,
                {"l29": "Same_Layer", "l28": "Same_Layer", "l26": "Layer_L26"},
            )

        # Distinct valid selectors succeed
        resolved = resolve_wa_layer_selectors(
            paths,
            {"l29": "Layer_L29", "l28": "Layer_L28", "l26": "Layer_L26"},
        )
        self.assertEqual(resolved, {"l26": "Layer_L26", "l28": "Layer_L28", "l29": "Layer_L29"})

        # Layer metadata validation: non-existent layer fails
        available = ["Layer_L29", "Layer_L28", "Layer_L26", "Layer_L20"]
        with self.assertRaises(ConfigError):
            validate_gdb_layer_metadata(
                available,
                "Wrong_Layer",
                dataset_key="l28",
                geometry_type="MultiPolygon",
                property_fields=["OBJECTID"],
            )

        # Wrong geometry type fails (e.g. Polygon read as L26, Point read as L28)
        with self.assertRaises(ValueError):
            validate_gdb_layer_metadata(
                available,
                "Layer_L26",
                dataset_key="l26",
                geometry_type="MultiPolygon",
                property_fields=["OBJECTID", "SITE_TYPE", "SITE_NAME"],
            )
        with self.assertRaises(ValueError):
            validate_gdb_layer_metadata(
                available,
                "Layer_L28",
                dataset_key="l28",
                geometry_type="Point",
                property_fields=["OBJECTID"],
            )

        # Missing required fields on L26 fails
        with self.assertRaises(ValueError):
            validate_gdb_layer_metadata(
                available,
                "Layer_L26",
                dataset_key="l26",
                geometry_type="Point",
                property_fields=["OBJECTID", "SITE_NAME"],
            )
        with self.assertRaises(ValueError):
            validate_gdb_layer_metadata(
                available,
                "Layer_L26",
                dataset_key="l26",
                geometry_type="Point",
                property_fields=["OBJECTID", "SITE_TYPE"],
            )

        # Valid 3D Fiona geometry types pass
        validate_gdb_layer_metadata(
            available,
            "Layer_L28",
            dataset_key="l28",
            geometry_type="3D MultiPolygon",
            property_fields=["OBJECTID"],
        )
        validate_gdb_layer_metadata(
            available,
            "Layer_L26",
            dataset_key="l26",
            geometry_type="Point Z",
            property_fields=["OBJECTID", "SITE_TYPE", "SITE_NAME"],
        )

    def test_l28_pre_extracted_geojson_requires_hash_verified_gdb_provenance(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            l29_path = root / "l29.geojson"
            l28_path = root / "l28.geojson"
            l26_path = root / "l26.geojson"

            l29_path.write_text(json.dumps({"type": "FeatureCollection", "features": []}), encoding="utf-8")
            l28_path.write_text(json.dumps({"type": "FeatureCollection", "features": []}), encoding="utf-8")
            l26_path.write_text(json.dumps({"type": "FeatureCollection", "features": []}), encoding="utf-8")

            base_cfg = {
                "region": "Synthetic Peninsula, Washington",
                "state": "WA",
                "domain": list(SYNTH_WA_BOUNDS),
                "paths": {
                    "wa_l29": str(l29_path),
                    "wa_l28_gdb": str(l28_path),
                    "wa_l26": str(l26_path),
                },
                "sources": _sample_wa_sources(include_routes=False),
            }

            # 1) Omitting waL28GdbProvenance for a .geojson L28 file MUST fail
            with self.assertRaises(ConfigError):
                run_washington_prep(settings_from_dict(base_cfg, root=root), output_dir=root / "o1")

            # 2) REST sourceFormat MUST fail
            with self.assertRaises(ConfigError):
                validate_wa_l28_gdb_provenance(
                    _make_l28_provenance(l28_path, sourceFormat="rest"),
                    geojson_path=l28_path,
                )

            # 3) Mismatched extractedGeojsonSha256 (e.g. swapped REST export) MUST fail
            with self.assertRaises(ConfigError):
                validate_wa_l28_gdb_provenance(
                    _make_l28_provenance(l28_path, extractedGeojsonSha256="f" * 64),
                    geojson_path=l28_path,
                )

            # 4) Non-.gdb/.zip archive path MUST fail
            with self.assertRaises(ConfigError):
                validate_wa_l28_gdb_provenance(
                    _make_l28_provenance(l28_path, gdbArchivePath="https://rest.example/l28.geojson"),
                    geojson_path=l28_path,
                )

            # 5) Omitted waLayers when using wa_gdb (.gdb) MUST fail before opening Fiona
            gdb_cfg = settings_from_dict(
                {
                    "region": "Synthetic Peninsula, Washington",
                    "state": "WA",
                    "domain": list(SYNTH_WA_BOUNDS),
                    "paths": {"wa_gdb": str(root / "ger_portal_tsunami_hazard.gdb")},
                    "sources": _sample_wa_sources(include_routes=False),
                },
                root=root,
            )
            with self.assertRaises(ConfigError):
                run_washington_prep(gdb_cfg, output_dir=root / "o2")

    def test_statewide_polygon_enclosing_domain_clips_to_domain_box(self) -> None:
        enclosing = {
            "type": "FeatureCollection",
            "features": [
                {
                    "type": "Feature",
                    "properties": {"OBJECTID": 900},
                    "geometry": {
                        "type": "Polygon",
                        "coordinates": [
                            [
                                [-11.0, 19.0],
                                [-9.0, 19.0],
                                [-9.0, 21.0],
                                [-11.0, 21.0],
                                [-11.0, 19.0],
                            ]
                        ],
                    },
                }
            ],
        }
        empty = {"type": "FeatureCollection", "features": []}
        zones = prepare_wa_zones(enclosing, empty, SYNTH_WA_BOUNDS)
        self.assertEqual(len(zones["features"]), 1)
        geom = zones["features"][0]["geometry"]
        self.assertEqual(geom["type"], "Polygon")
        ring = geom["coordinates"][0]
        self.assertEqual(min(p[0] for p in ring), -10.08)
        self.assertEqual(max(p[0] for p in ring), -10.06)
        self.assertEqual(min(p[1] for p in ring), 20.28)
        self.assertEqual(max(p[1] for p in ring), 20.3)

    def test_cli_wa_dem_grid_subcommand(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            cfg_path = Path(tmp) / "wa.json"
            cfg_path.write_text(
                json.dumps(
                    {
                        "region": "Synthetic WA",
                        "domain": list(SYNTH_WA_BOUNDS),
                        "paths": {},
                    }
                ),
                encoding="utf-8",
            )
            buf = io.StringIO()
            with redirect_stdout(buf):
                rc = main(["wa-dem-grid", "--config", str(cfg_path)])
            self.assertEqual(rc, 0)
            payload = json.loads(buf.getvalue())
            self.assertEqual(payload["nrows"], 407)
            self.assertEqual(payload["ncols"], 407)
            self.assertEqual(payload["resampling"], "bilinear")

    def test_cli_washington_end_to_end_writes_deterministic_sources_json(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            l29_path = root / "l29.geojson"
            l28_path = root / "l28.geojson"
            l26_path = root / "l26.geojson"
            l20_path = root / "l20.geojson"
            cfg_path = root / "wa-config.json"
            out_a = root / "prepared-a"
            out_b = root / "prepared-b"

            l29_path.write_text(
                json.dumps(
                    {
                        "type": "FeatureCollection",
                        "features": [
                            {
                                "type": "Feature",
                                "properties": {"OBJECTID": 10},
                                "geometry": {
                                    "type": "Polygon",
                                    "coordinates": [
                                        [
                                            [-10.075, 20.285],
                                            [-10.065, 20.285],
                                            [-10.065, 20.295],
                                            [-10.075, 20.295],
                                            [-10.075, 20.285],
                                        ]
                                    ],
                                },
                            }
                        ],
                    }
                ),
                encoding="utf-8",
            )
            l28_path.write_text(
                json.dumps(
                    {
                        "type": "FeatureCollection",
                        "features": [
                            {
                                "type": "Feature",
                                "properties": {"OBJECTID": 20},
                                "geometry": {
                                    "type": "Polygon",
                                    "coordinates": [
                                        [
                                            [-10.078, 20.282],
                                            [-10.072, 20.282],
                                            [-10.072, 20.288],
                                            [-10.078, 20.288],
                                            [-10.078, 20.282],
                                        ]
                                    ],
                                },
                            }
                        ],
                    }
                ),
                encoding="utf-8",
            )
            l26_path.write_text(
                json.dumps(
                    {
                        "type": "FeatureCollection",
                        "features": [
                            {
                                "type": "Feature",
                                "properties": {
                                    "OBJECTID": 22,
                                    "SITE_TYPE": "Post-tsunami assembly area",
                                    "SITE_NAME": "North Ridge",
                                },
                                "geometry": {"type": "Point", "coordinates": [-10.062, 20.29]},
                            }
                        ],
                    }
                ),
                encoding="utf-8",
            )
            l20_path.write_text(
                json.dumps(
                    {
                        "type": "FeatureCollection",
                        "features": [
                            {
                                "type": "Feature",
                                "properties": {"OBJECTID": 33, "ROUTE_NAME": "Ridge Path"},
                                "geometry": {
                                    "type": "LineString",
                                    "coordinates": [[-10.075, 20.29], [-10.062, 20.29]],
                                },
                            }
                        ],
                    }
                ),
                encoding="utf-8",
            )

            cfg_dict = {
                "region": "Synthetic Peninsula, Washington",
                "state": "WA",
                "domain": list(SYNTH_WA_BOUNDS),
                "waL29InputMode": "gdb",
                "waL28InputMode": "gdb",
                "waL28GdbProvenance": _make_l28_provenance(l28_path),
                "paths": {
                    "wa_l29": str(l29_path),
                    "wa_l28_gdb": str(l28_path),
                    "wa_l26": str(l26_path),
                    "wa_l20": str(l20_path),
                },
                "sources": _sample_wa_sources(include_routes=True),
            }
            cfg_path.write_text(json.dumps(cfg_dict), encoding="utf-8")

            buf_a = io.StringIO()
            with redirect_stdout(buf_a):
                rc_a = main(["washington", "--config", str(cfg_path), "--out", str(out_a)])
            self.assertEqual(rc_a, 0)
            summary = json.loads(buf_a.getvalue())

            buf_b = io.StringIO()
            with redirect_stdout(buf_b):
                rc_b = main(["washington", "--config", str(cfg_path), "--out", str(out_b)])
            self.assertEqual(rc_b, 0)

            self.assertFalse(summary["routesSkipped"])
            self.assertEqual(summary["disclaimerSet"], WA_DISCLAIMER_SET)
            self.assertEqual(summary["zoneSemantics"], WA_ZONE_SEMANTICS)
            self.assertEqual(summary["inputModes"], {"l29": "gdb", "l28": "gdb"})

            # Byte-identical sources.json across runs
            sources_a = (out_a / "sources.json").read_bytes()
            sources_b = (out_b / "sources.json").read_bytes()
            self.assertEqual(sources_a, sources_b)
            self.assertEqual(summary["sources"]["sha256"], sha256_bytes(sources_a))
            self.assertEqual(summary["sources"]["bytes"], len(sources_a))

            sources_doc = json.loads(sources_a.decode("utf-8"))
            self.assertEqual(sources_doc["disclaimerSet"], "wadnr-wa")
            self.assertEqual(sources_doc["zoneSemantics"], "modeled-inundation")
            self.assertEqual(
                sorted(sources_doc["inputs"].keys()),
                ["routes.geojson", "safe-points.geojson", "zones.geojson"],
            )

            for fname, attr_key in (
                ("zones.geojson", WA_ATTRIBUTION_KEYS["zones"]),
                ("safe-points.geojson", WA_ATTRIBUTION_KEYS["safePoints"]),
                ("routes.geojson", WA_ATTRIBUTION_KEYS["routes"]),
            ):
                emitted = (out_a / fname).read_bytes()
                entry = sources_doc["inputs"][fname]
                self.assertEqual(entry["sha256"], sha256_bytes(emitted))
                self.assertEqual(entry["bytes"], len(emitted))
                self.assertEqual(entry["disclaimerSet"], "wadnr-wa")
                self.assertEqual(entry["attributionKey"], attr_key)
                self.assertNotIn("attribution", entry)

            z_entry = sources_doc["inputs"]["zones.geojson"]
            self.assertEqual(z_entry["inputMode"], {"l29": "gdb", "l28": "gdb"})
            self.assertEqual(z_entry["archiveSha256"], DUMMY_GDB_SHA256)
            self.assertEqual(z_entry["archiveBytes"], DUMMY_GDB_BYTES)
            self.assertEqual(z_entry["l28GdbProvenance"]["sourceFormat"], "filegdb")
            self.assertEqual(z_entry["l28GdbProvenance"]["gdbArchiveBytes"], DUMMY_GDB_BYTES)
            self.assertEqual(
                z_entry["l28GdbProvenance"]["extractedGeojsonSha256"],
                sha256_file(l28_path)[0],
            )
            self.assertEqual(z_entry["pinnedInputs"]["l29"]["sha256"], sha256_file(l29_path)[0])
            self.assertEqual(
                z_entry["pinnedInputs"]["l29"]["fromArchivePath"],
                "archives/ger_portal_tsunami_hazard.zip",
            )
            self.assertEqual(z_entry["pinnedInputs"]["l28"]["sha256"], sha256_file(l28_path)[0])
            self.assertEqual(
                z_entry["pinnedInputs"]["l28"]["fromArchivePath"],
                "archives/ger_portal_tsunami_hazard.zip",
            )
            self.assertEqual(
                sources_doc["inputs"]["safe-points.geojson"]["extractedInput"]["sha256"],
                sha256_file(l26_path)[0],
            )
            self.assertEqual(
                sources_doc["inputs"]["safe-points.geojson"]["archiveSha256"],
                DUMMY_GDB_SHA256,
            )

            for fn in ("zones.geojson", "safe-points.geojson", "routes.geojson", "sources.json"):
                content = (out_a / fn).read_text(encoding="utf-8").lower()
                self.assertNotIn("evacuation zone", content)

            # Raw WA attribution prose must be rejected
            bad_sources = _sample_wa_sources(include_routes=False)
            bad_sources["zones"]["attribution"] = "Invented text"
            cfg_bad = settings_from_dict(
                {
                    **cfg_dict,
                    "paths": {
                        "wa_l29": str(l29_path),
                        "wa_l28_gdb": str(l28_path),
                        "wa_l26": str(l26_path),
                    },
                    "sources": bad_sources,
                },
                root=root,
            )
            with self.assertRaises(ConfigError):
                run_washington_prep(cfg_bad, output_dir=root / "bad-out")

            # Without wa_l20 routes: routesSkipped is True and sources.json omits routes.geojson
            out_no_routes = root / "prepared-no-routes"
            cfg_no_routes = settings_from_dict(
                {
                    **cfg_dict,
                    "paths": {
                        "wa_l29": str(l29_path),
                        "wa_l28_gdb": str(l28_path),
                        "wa_l26": str(l26_path),
                    },
                    "sources": _sample_wa_sources(include_routes=False),
                },
                root=root,
            )
            no_routes_summary = run_washington_prep(cfg_no_routes, output_dir=out_no_routes)
            self.assertTrue(no_routes_summary["routesSkipped"])
            self.assertIsNone(no_routes_summary["routes"])
            self.assertFalse((out_no_routes / "routes.geojson").exists())
            nr_sources = json.loads((out_no_routes / "sources.json").read_text(encoding="utf-8"))
            self.assertEqual(sorted(nr_sources["inputs"].keys()), ["safe-points.geojson", "zones.geojson"])

    def test_l28_non_filegdb_driver_rejected_before_any_output(self) -> None:
        # Finding 1: Non-GeoJSON L28 inputs (e.g. a GeoPackage carrying a REST export) MUST have
        # src.driver verified as an authentic FileGDB driver; non-FileGDB drivers are rejected
        # before any output directory/file is created unless verified waL28GdbProvenance is present.
        with self.assertRaises(ConfigError):
            validate_filegdb_driver("GPKG", dataset_key="l28", path=Path("l28.gpkg"))
        self.assertEqual(
            validate_filegdb_driver("OpenFileGDB", dataset_key="l28", path=Path("wa.gdb")),
            "OpenFileGDB",
        )
        self.assertEqual(
            validate_filegdb_driver("FileGDB", dataset_key="l28", path=Path("wa.gdb")),
            "FileGDB",
        )

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            l29_path = root / "l29.geojson"
            l26_path = root / "l26.geojson"
            l28_gpkg = root / "l28_rest_export.gpkg"
            l29_path.write_text(
                json.dumps({"type": "FeatureCollection", "features": []}), encoding="utf-8"
            )
            l26_path.write_text(
                json.dumps({"type": "FeatureCollection", "features": []}), encoding="utf-8"
            )
            l28_gpkg.write_bytes(b"SQLite format 3\x00synthetic-gpkg-bytes")

            gpkg_layers = {
                "Tsunami_Inundation_Alaska_M92": {
                    "driver": "GPKG",
                    "schema": {"geometry": "MultiPolygon", "properties": {"OBJECTID": "int"}},
                    "records": [
                        {
                            "id": "280",
                            "properties": {"OBJECTID": 280},
                            "geometry": {
                                "type": "Polygon",
                                "coordinates": [
                                    [
                                        [-10.078, 20.282],
                                        [-10.072, 20.282],
                                        [-10.072, 20.288],
                                        [-10.078, 20.288],
                                        [-10.078, 20.282],
                                    ]
                                ],
                            },
                        }
                    ],
                }
            }

            # 1) Valid polygon layer served by GPKG driver WITHOUT waL28GdbProvenance -> REJECTED before output!
            out_rejected = root / "out-gpkg-rejected"
            cfg_gpkg = settings_from_dict(
                {
                    "region": "Synthetic Peninsula, Washington",
                    "state": "WA",
                    "domain": list(SYNTH_WA_BOUNDS),
                    "waLayers": {"l28": "Tsunami_Inundation_Alaska_M92"},
                    "useShapelyRepair": False,
                    "paths": {
                        "wa_l29": str(l29_path),
                        "wa_l28_gdb": str(l28_gpkg),
                        "wa_l26": str(l26_path),
                    },
                    "sources": _sample_wa_sources(include_routes=False),
                },
                root=root,
            )
            with mock.patch.dict(sys.modules, {"fiona": _make_stub_fiona(driver="GPKG", layers=gpkg_layers)}):
                with self.assertRaises(ConfigError) as ctx:
                    run_washington_prep(cfg_gpkg, output_dir=out_rejected)
            self.assertIn("GPKG", str(ctx.exception))
            self.assertFalse(out_rejected.exists())

            # 2) Valid polygon layer served by GPKG WITH verified waL28GdbProvenance -> ACCEPTED
            out_gpkg_prov = root / "out-gpkg-with-prov"
            cfg_gpkg_prov = settings_from_dict(
                {
                    "region": "Synthetic Peninsula, Washington",
                    "state": "WA",
                    "domain": list(SYNTH_WA_BOUNDS),
                    "waLayers": {"l28": "Tsunami_Inundation_Alaska_M92"},
                    "waL28GdbProvenance": _make_l28_provenance(l28_gpkg),
                    "useShapelyRepair": False,
                    "paths": {
                        "wa_l29": str(l29_path),
                        "wa_l28_gdb": str(l28_gpkg),
                        "wa_l26": str(l26_path),
                    },
                    "sources": _sample_wa_sources(include_routes=False),
                },
                root=root,
            )
            with mock.patch.dict(sys.modules, {"fiona": _make_stub_fiona(driver="GPKG", layers=gpkg_layers)}):
                run_washington_prep(cfg_gpkg_prov, output_dir=out_gpkg_prov)
            gpkg_sources = json.loads((out_gpkg_prov / "sources.json").read_text(encoding="utf-8"))
            self.assertEqual(
                gpkg_sources["inputs"]["zones.geojson"]["l28GdbProvenance"]["extractedDriver"],
                "GPKG",
            )
            self.assertEqual(
                gpkg_sources["inputs"]["zones.geojson"]["l28GdbProvenance"]["extractedFileSha256"],
                sha256_file(l28_gpkg)[0],
            )

            # 3) Authentic FileGDB driver ("OpenFileGDB") on a pinned .gdb directory -> ACCEPTED
            gdb_dir = root / "ger_portal_tsunami_hazard.gdb"
            gdb_dir.mkdir()
            gdb_layers = {
                "Layer_L29": {
                    "driver": "OpenFileGDB",
                    "schema": {"geometry": "MultiPolygon", "properties": {"OBJECTID": "int"}},
                    "records": [
                        {
                            "id": "10",
                            "properties": {"OBJECTID": 10},
                            "geometry": {
                                "type": "Polygon",
                                "coordinates": [
                                    [
                                        [-10.075, 20.285],
                                        [-10.065, 20.285],
                                        [-10.065, 20.295],
                                        [-10.075, 20.295],
                                        [-10.075, 20.285],
                                    ]
                                ],
                            },
                        }
                    ],
                },
                "Layer_L28": {
                    "driver": "OpenFileGDB",
                    "schema": {"geometry": "MultiPolygon", "properties": {"OBJECTID": "int"}},
                    "records": gpkg_layers["Tsunami_Inundation_Alaska_M92"]["records"],
                },
                "Layer_L26": {
                    "driver": "OpenFileGDB",
                    "schema": {
                        "geometry": "Point",
                        "properties": {"OBJECTID": "int", "SITE_TYPE": "str", "SITE_NAME": "str"},
                    },
                    "records": [
                        {
                            "id": "22",
                            "properties": {
                                "OBJECTID": 22,
                                "SITE_TYPE": "Post-tsunami assembly area",
                                "SITE_NAME": "North Ridge",
                            },
                            "geometry": {"type": "Point", "coordinates": [-10.062, 20.29]},
                        }
                    ],
                },
            }
            out_gdb = root / "out-openfilegdb"
            cfg_openfilegdb = settings_from_dict(
                {
                    "region": "Synthetic Peninsula, Washington",
                    "state": "WA",
                    "domain": list(SYNTH_WA_BOUNDS),
                    "waLayers": {"l29": "Layer_L29", "l28": "Layer_L28", "l26": "Layer_L26"},
                    "useShapelyRepair": False,
                    "paths": {"wa_gdb": str(gdb_dir)},
                    "sources": _sample_wa_sources(include_routes=False),
                },
                root=root,
            )
            with mock.patch.dict(
                sys.modules, {"fiona": _make_stub_fiona(driver="OpenFileGDB", layers=gdb_layers)}
            ):
                run_washington_prep(cfg_openfilegdb, output_dir=out_gdb)
            gdb_sources = json.loads((out_gdb / "sources.json").read_text(encoding="utf-8"))
            self.assertEqual(
                gdb_sources["inputs"]["zones.geojson"]["pinnedInputs"]["l28"],
                {
                    "driver": "OpenFileGDB",
                    "format": "filegdb",
                    "fromArchiveBytes": DUMMY_GDB_BYTES,
                    "fromArchivePath": "archives/ger_portal_tsunami_hazard.zip",
                    "fromArchiveSha256": DUMMY_GDB_SHA256,
                    "gdbLayer": "Layer_L28",
                    "path": "ger_portal_tsunami_hazard.gdb",
                },
            )
            self.assertEqual(
                gdb_sources["inputs"]["safe-points.geojson"]["extractedInput"]["gdbLayer"],
                "Layer_L26",
            )

    def test_unpinned_gdb_directory_and_archive_vs_extracted_pin_separation(self) -> None:
        # Finding 2: Unpinned .gdb directories MUST be rejected before output; archive pins must
        # hash the archive file named by archivePath rather than an extracted dataset.
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            gdb_dir = root / "ger_portal_tsunami_hazard.gdb"
            gdb_dir.mkdir()
            archives_dir = root / "archives"
            archives_dir.mkdir()
            wa_zip = archives_dir / "ger_portal_tsunami_hazard.zip"
            wa_zip.write_bytes(b"PK\x03\x04synthetic-wa-ds22-zip-archive")
            zip_sha, zip_bytes = sha256_file(wa_zip)

            # 1) Unpinned .gdb directory (safePoints missing archiveSha256/archiveBytes) -> rejected before output
            unpinned_sources = _sample_wa_sources(include_routes=False)
            unpinned_sources["safePoints"].pop("archiveSha256")
            unpinned_sources["safePoints"].pop("archiveBytes")
            unpinned_sources["safePoints"]["archivePath"] = "archives/nonexistent-wa.zip"
            out_unpinned = root / "out-unpinned"
            with self.assertRaises(ConfigError):
                run_washington_prep(
                    settings_from_dict(
                        {
                            "region": "Synthetic Peninsula, Washington",
                            "state": "WA",
                            "domain": list(SYNTH_WA_BOUNDS),
                            "waLayers": {"l29": "L29", "l28": "L28", "l26": "L26"},
                            "paths": {"wa_gdb": str(gdb_dir)},
                            "sources": unpinned_sources,
                        },
                        root=root,
                    ),
                    output_dir=out_unpinned,
                )
            self.assertFalse(out_unpinned.exists())

            # 2) archivePath pointing to the .gdb directory itself -> rejected before output
            dir_archive_sources = _sample_wa_sources(include_routes=False)
            dir_archive_sources["zones"]["archivePath"] = "ger_portal_tsunami_hazard.gdb"
            out_dir_arch = root / "out-dir-archive"
            with self.assertRaises(ConfigError):
                run_washington_prep(
                    settings_from_dict(
                        {
                            "region": "Synthetic Peninsula, Washington",
                            "state": "WA",
                            "domain": list(SYNTH_WA_BOUNDS),
                            "waLayers": {"l29": "L29", "l28": "L28", "l26": "L26"},
                            "paths": {"wa_gdb": str(gdb_dir)},
                            "sources": dir_archive_sources,
                        },
                        root=root,
                    ),
                    output_dir=out_dir_arch,
                )
            self.assertFalse(out_dir_arch.exists())

            # 3) Extracted GeoJSON files whose archivePath names an actual ZIP on disk:
            # archiveSha256/Bytes come from the ZIP, while extractedInput/pinnedInputs carry GeoJSON hashes.
            l29_path = root / "l29.geojson"
            l28_path = root / "l28.geojson"
            l26_path = root / "l26.geojson"
            for p in (l29_path, l28_path, l26_path):
                p.write_text(json.dumps({"type": "FeatureCollection", "features": []}), encoding="utf-8")

            sources_on_disk = _sample_wa_sources(include_routes=False)
            for key in ("zones", "safePoints"):
                sources_on_disk[key].pop("archiveSha256")
                sources_on_disk[key].pop("archiveBytes")
            out_ok = root / "out-zip-pinned"
            run_washington_prep(
                settings_from_dict(
                    {
                        "region": "Synthetic Peninsula, Washington",
                        "state": "WA",
                        "domain": list(SYNTH_WA_BOUNDS),
                        "waL28GdbProvenance": _make_l28_provenance(
                            l28_path, gdbArchiveSha256=zip_sha, gdbArchiveBytes=zip_bytes
                        ),
                        "paths": {
                            "wa_l29": str(l29_path),
                            "wa_l28_gdb": str(l28_path),
                            "wa_l26": str(l26_path),
                        },
                        "sources": sources_on_disk,
                    },
                    root=root,
                ),
                output_dir=out_ok,
            )
            doc = json.loads((out_ok / "sources.json").read_text(encoding="utf-8"))
            sp_entry = doc["inputs"]["safe-points.geojson"]
            self.assertEqual(sp_entry["archiveSha256"], zip_sha)
            self.assertEqual(sp_entry["archiveBytes"], zip_bytes)
            self.assertNotEqual(sp_entry["archiveSha256"], sha256_file(l26_path)[0])
            self.assertEqual(sp_entry["extractedInput"]["sha256"], sha256_file(l26_path)[0])
            self.assertEqual(
                sp_entry["extractedInput"]["fromArchivePath"],
                "archives/ger_portal_tsunami_hazard.zip",
            )

    def test_real_data_washington_verifier_checks_vector_and_reopened_raster(self) -> None:
        # Finding 5: verify real-data vector & reopened-raster assertions catch empty collections,
        # wrong archive mode, all-nodata rasters, wrong CRS/transform/dims, and wrong sample values.
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            spec = compute_wa_5m_grid_spec(SYNTH_WA_BOUNDS)
            fake_dem = root / "wa_5m.tif"
            fake_dem.write_bytes(b"synthetic-tif")

            def _make_raster_stubs(
                *,
                crs_str: str = "EPSG:4326",
                height: int = spec.nrows,
                width: int = spec.ncols,
                affine: tuple[float, ...] = spec.affine,
                fill_val: float = 14.25,
            ):
                fake_np = types.ModuleType("numpy")
                fake_np.isfinite = lambda arr: [  # type: ignore[attr-defined]
                    [math.isfinite(v) for v in row] for row in arr
                ]
                fake_np.mean = lambda mask: (  # type: ignore[attr-defined]
                    sum(1.0 for row in mask for v in row if v)
                    / max(1, sum(len(row) for row in mask))
                )

                class _FakeCrs:
                    def to_string(self) -> str:
                        return crs_str

                class _FakeGrid:
                    def __init__(self) -> None:
                        self._rows = [[fill_val] * width for _ in range(height)]

                    def __iter__(self):
                        return iter(self._rows)

                    def __getitem__(self, idx):
                        r, c = idx
                        return self._rows[r][c]

                class _FakeRaster:
                    def __init__(self) -> None:
                        self.crs = _FakeCrs()
                        self.height = height
                        self.width = width
                        self.transform = affine

                    def __enter__(self) -> _FakeRaster:
                        return self

                    def __exit__(self, *_args: object) -> None:
                        return None

                    def read(self, _band: int) -> _FakeGrid:
                        return _FakeGrid()

                    def index(self, lon: float, lat: float) -> tuple[int, int]:
                        col = int((lon - affine[2]) / affine[0])
                        row = int((lat - affine[5]) / affine[4])
                        return row, col

                fake_rio = types.ModuleType("rasterio")
                fake_rio.open = lambda _path: _FakeRaster()  # type: ignore[attr-defined]
                return {"numpy": fake_np, "rasterio": fake_rio}

            dem_exp = {
                "expectedCrs": "EPSG:4326",
                "expectedNrows": 407,
                "expectedNcols": 407,
                "expectedAffine": [0.00005, 0.0, -10.080175, 0.0, -0.00005, 20.300175],
                "minValidFraction": 0.5,
                "samplePoints": [
                    {"lon": -10.07, "lat": 20.29, "expectedElevationM": 14.25, "toleranceM": 0.1}
                ],
            }

            # Valid reopened raster passes
            with mock.patch.dict(sys.modules, _make_raster_stubs()):
                _verify_wa_resampled_raster(
                    self, dem_out=fake_dem, bounds=SYNTH_WA_BOUNDS, dem_expectations=dem_exp
                )

            # All-NaN raster fails coverage check
            with mock.patch.dict(sys.modules, _make_raster_stubs(fill_val=float("nan"))):
                with self.assertRaises(AssertionError):
                    _verify_wa_resampled_raster(
                        self, dem_out=fake_dem, bounds=SYNTH_WA_BOUNDS, dem_expectations=dem_exp
                    )

            # Wrong CRS fails
            with mock.patch.dict(sys.modules, _make_raster_stubs(crs_str="EPSG:3857")):
                with self.assertRaises(AssertionError):
                    _verify_wa_resampled_raster(
                        self, dem_out=fake_dem, bounds=SYNTH_WA_BOUNDS, dem_expectations=dem_exp
                    )

            # Wrong sample elevation value fails
            with mock.patch.dict(sys.modules, _make_raster_stubs(fill_val=99.0)):
                with self.assertRaises(AssertionError):
                    _verify_wa_resampled_raster(
                        self, dem_out=fake_dem, bounds=SYNTH_WA_BOUNDS, dem_expectations=dem_exp
                    )

            # Vector verifier: verify archive mode (.gdb), non-empty local+distant zones, and literal IDs
            gdb_dir = root / "wa.gdb"
            gdb_dir.mkdir()
            gdb_layers = {
                "L29": {
                    "driver": "OpenFileGDB",
                    "schema": {"geometry": "MultiPolygon", "properties": {"OBJECTID": "int"}},
                    "records": [
                        {
                            "id": "10",
                            "properties": {"OBJECTID": 10},
                            "geometry": {
                                "type": "Polygon",
                                "coordinates": [
                                    [
                                        [-10.075, 20.285],
                                        [-10.065, 20.285],
                                        [-10.065, 20.295],
                                        [-10.075, 20.295],
                                        [-10.075, 20.285],
                                    ]
                                ],
                            },
                        }
                    ],
                },
                "L28": {
                    "driver": "OpenFileGDB",
                    "schema": {"geometry": "MultiPolygon", "properties": {"OBJECTID": "int"}},
                    "records": [
                        {
                            "id": "20",
                            "properties": {"OBJECTID": 20},
                            "geometry": {
                                "type": "Polygon",
                                "coordinates": [
                                    [
                                        [-10.078, 20.282],
                                        [-10.072, 20.282],
                                        [-10.072, 20.288],
                                        [-10.078, 20.288],
                                        [-10.078, 20.282],
                                    ]
                                ],
                            },
                        }
                    ],
                },
                "L26": {
                    "driver": "OpenFileGDB",
                    "schema": {
                        "geometry": "Point",
                        "properties": {"OBJECTID": "int", "SITE_TYPE": "str", "SITE_NAME": "str"},
                    },
                    "records": [
                        {
                            "id": "22",
                            "properties": {
                                "OBJECTID": 22,
                                "SITE_TYPE": "Post-tsunami assembly area",
                                "SITE_NAME": "North Ridge",
                            },
                            "geometry": {"type": "Point", "coordinates": [-10.062, 20.29]},
                        }
                    ],
                },
            }
            out_vec = root / "out-vec"
            cfg_gdb = settings_from_dict(
                {
                    "region": "Synthetic Peninsula, Washington",
                    "state": "WA",
                    "domain": list(SYNTH_WA_BOUNDS),
                    "waLayers": {"l29": "L29", "l28": "L28", "l26": "L26"},
                    "useShapelyRepair": False,
                    "paths": {"wa_gdb": str(gdb_dir)},
                    "sources": _sample_wa_sources(include_routes=False),
                },
                root=root,
            )
            with mock.patch.dict(
                sys.modules, {"fiona": _make_stub_fiona(driver="OpenFileGDB", layers=gdb_layers)}
            ):
                summary_vec = run_washington_prep(cfg_gdb, output_dir=out_vec)

            _verify_wa_real_data_vector_outputs(
                self,
                cfg=cfg_gdb,
                summary=summary_vec,
                out_dir=out_vec,
                expectations={
                    "expectedL28Extension": ".gdb",
                    "expectedZoneCount": 2,
                    "expectedSafePointCount": 1,
                    "expectedZoneIds": ["wadnr-l28-20", "wadnr-l29-10"],
                    "expectedSafePointIds": ["wadnr-l26-22"],
                    "expectedSafePointSamples": [
                        {"id": "wadnr-l26-22", "name": "North Ridge", "coordinates": [-10.062, 20.29]}
                    ],
                },
            )

            # Empty zones FeatureCollection MUST fail vector verification
            (out_vec / "zones.geojson").write_text(
                json.dumps({"type": "FeatureCollection", "features": []}), encoding="utf-8"
            )
            with self.assertRaises(AssertionError):
                _verify_wa_real_data_vector_outputs(
                    self, cfg=cfg_gdb, summary=summary_vec, out_dir=out_vec, expectations={}
                )

    @unittest.skipUnless(
        os.environ.get("EVACUP_REAL_PREP_CONFIG"),
        "Real-data WA prep test skipped when EVACUP_REAL_PREP_CONFIG is unset",
    )
    def test_real_data_washington_prep_end_to_end(self) -> None:
        cfg_path = os.environ["EVACUP_REAL_PREP_CONFIG"]
        cfg = load_settings(cfg_path)
        if cfg.state is not None and cfg.state != "WA":
            self.skipTest(f"EVACUP_REAL_PREP_CONFIG targets state {cfg.state!r}, not 'WA'")
        expectations = (cfg.extra or {}).get("realDataExpectations")
        self.assertIsInstance(
            expectations,
            dict,
            "Real-data WA config must pin literal fixture assertions in 'realDataExpectations'",
        )
        assert isinstance(expectations, dict)
        with tempfile.TemporaryDirectory() as tmp:
            out_dir = Path(tmp) / "prepared-wa"
            summary = run_washington_prep(cfg, output_dir=out_dir)
            _verify_wa_real_data_vector_outputs(
                self,
                cfg=cfg,
                summary=summary,
                out_dir=out_dir,
                expectations=expectations,
            )
            dem_src = cfg.get_path("wa_dem_3m")
            if dem_src is not None:
                dem_out = out_dir / "wa_5m.tif"
                warp_meta = resample_wa_dem_3m_to_5m(dem_src, dem_out, cfg.bounds)
                self.assertTrue(dem_out.is_file())
                expected_grid = compute_wa_5m_grid_spec(cfg.bounds).to_metadata()
                self.assertEqual(warp_meta["grid"], expected_grid)
                dem_expectations = expectations.get("dem")
                self.assertIsInstance(
                    dem_expectations,
                    dict,
                    "Real-data WA config with wa_dem_3m must include 'realDataExpectations.dem'",
                )
                assert isinstance(dem_expectations, dict)
                _verify_wa_resampled_raster(
                    self,
                    dem_out=dem_out,
                    bounds=cfg.bounds,
                    dem_expectations=dem_expectations,
                )


if __name__ == "__main__":
    unittest.main()
