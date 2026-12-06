"""Unit tests for Washington WA DNR DS-22 prep (Chunk A2)."""

from __future__ import annotations

import io
import json
import os
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path

from evacup_prep import (
    WA_5M_STEP_DEG,
    WA_ATTRIBUTION_KEYS,
    WA_DISCLAIMER_SET,
    WA_ORIGIN,
    WA_ZONE_SEMANTICS,
    ConfigError,
    assert_no_wa_forbidden_terms,
    build_wa_sources,
    canonical_json_bytes,
    compute_wa_5m_grid_spec,
    load_settings,
    prepare_wa_routes,
    prepare_wa_safe_points,
    prepare_wa_zones,
    resample_wa_dem_3m_to_5m,
    resolve_wa_layer_selectors,
    run_washington_prep,
    settings_from_dict,
    sha256_bytes,
    sha256_file,
    validate_gdb_layer_metadata,
    validate_wa_l28_gdb_provenance,
)
from evacup_prep.__main__ import main

SYNTH_WA_BOUNDS = (-10.08, 20.28, -10.06, 20.30)
DUMMY_GDB_SHA256 = "a" * 64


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
            "archiveBytes": 123456,
        },
        "safePoints": {
            "id": "wadnr-ds22-assembly-areas",
            "dataset": "WA DNR WGS DS-22 L26",
            "version": "2.4",
            "license": "WA DNR Open Data",
            "pinnedUrl": "https://example.org/ger_portal_tsunami_hazard_20261005.zip",
            "archivePath": "archives/ger_portal_tsunami_hazard.zip",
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
        }
    return sources


def _make_l28_provenance(l28_path: Path, **overrides: object) -> dict:
    actual_sha, _ = sha256_file(l28_path)
    prov: dict = {
        "sourceFormat": "filegdb",
        "gdbArchivePath": "archives/ger_portal_tsunami_hazard.zip",
        "gdbArchiveSha256": DUMMY_GDB_SHA256,
        "gdbLayer": "Tsunami_Inundation_Alaska_M92",
        "extractedTool": "ogr2ogr 3.9.2",
        "extractedAt": "2026-12-05T00:00:00Z",
        "extractedGeojsonSha256": actual_sha,
    }
    prov.update(overrides)
    return prov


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
            self.assertEqual(z_entry["l28GdbProvenance"]["sourceFormat"], "filegdb")
            self.assertEqual(
                z_entry["l28GdbProvenance"]["extractedGeojsonSha256"],
                sha256_file(l28_path)[0],
            )
            self.assertEqual(z_entry["pinnedInputs"]["l29"]["sha256"], sha256_file(l29_path)[0])
            self.assertEqual(z_entry["pinnedInputs"]["l28"]["sha256"], sha256_file(l28_path)[0])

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

    @unittest.skipUnless(
        os.environ.get("EVACUP_REAL_PREP_CONFIG"),
        "Real-data WA prep test skipped when EVACUP_REAL_PREP_CONFIG is unset",
    )
    def test_real_data_washington_prep_end_to_end(self) -> None:
        cfg_path = os.environ["EVACUP_REAL_PREP_CONFIG"]
        cfg = load_settings(cfg_path)
        if cfg.state is not None and cfg.state != "WA":
            self.skipTest(f"EVACUP_REAL_PREP_CONFIG targets state {cfg.state!r}, not 'WA'")
        with tempfile.TemporaryDirectory() as tmp:
            out_dir = Path(tmp) / "prepared-wa"
            summary = run_washington_prep(cfg, output_dir=out_dir)
            self.assertEqual(summary["disclaimerSet"], WA_DISCLAIMER_SET)
            self.assertEqual(summary["zoneSemantics"], WA_ZONE_SEMANTICS)
            self.assertEqual(summary["inputModes"]["l28"], "gdb")
            for filename in ("zones.geojson", "safe-points.geojson", "sources.json"):
                fp = out_dir / filename
                self.assertTrue(fp.is_file(), f"Missing {filename}")
                self.assertNotIn("evacuation zone", fp.read_text(encoding="utf-8").lower())
            sources_doc = json.loads((out_dir / "sources.json").read_text(encoding="utf-8"))
            self.assertEqual(
                sources_doc["inputs"]["zones.geojson"]["sha256"],
                sha256_bytes((out_dir / "zones.geojson").read_bytes()),
            )
            dem_src = cfg.get_path("wa_dem_3m")
            if dem_src is not None:
                dem_out = out_dir / "wa_5m.tif"
                warp_meta = resample_wa_dem_3m_to_5m(dem_src, dem_out, cfg.bounds)
                self.assertTrue(dem_out.is_file())
                expected_grid = compute_wa_5m_grid_spec(cfg.bounds).to_metadata()
                self.assertEqual(warp_meta["grid"], expected_grid)


if __name__ == "__main__":
    unittest.main()
