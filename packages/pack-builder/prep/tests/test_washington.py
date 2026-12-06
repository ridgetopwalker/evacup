"""Unit tests for Washington WA DNR DS-22 prep (Chunk A2)."""

from __future__ import annotations

import json
import os
import tempfile
import unittest
from pathlib import Path

from evacup_prep import (
    WA_5M_STEP_DEG,
    WA_ATTRIBUTION_KEYS,
    WA_DISCLAIMER_SET,
    WA_ORIGIN,
    WA_ZONE_SEMANTICS,
    assert_no_wa_forbidden_terms,
    build_wa_sources,
    canonical_json_bytes,
    compute_wa_5m_grid_spec,
    prepare_wa_routes,
    prepare_wa_safe_points,
    prepare_wa_zones,
    run_washington_prep,
    settings_from_dict,
    sha256_bytes,
)

SYNTH_WA_BOUNDS = (-10.08, 20.28, -10.06, 20.30)


class TestWashingtonPrep(unittest.TestCase):
    def test_multipolygon_clip_and_l29_l28_tagging(self) -> None:
        # Synthetic statewide-style MultiPolygon with 3 parts:
        # 1) straddles west edge of SYNTH_WA_BOUNDS
        # 2) wholly inside SYNTH_WA_BOUNDS with a hole
        # 3) wholly outside SYNTH_WA_BOUNDS (dropped)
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

        # L29 MultiPolygon had 3 parts -> 1 outside dropped -> 2 clipped parts remain
        self.assertEqual(f29["geometry"]["type"], "MultiPolygon")
        self.assertEqual(len(f29["geometry"]["coordinates"]), 2)
        # First part clipped at west = -10.08
        part0_xs = [pt[0] for pt in f29["geometry"]["coordinates"][0][0]]
        self.assertEqual(min(part0_xs), -10.08)
        self.assertEqual(max(part0_xs), -10.075)
        # Second part kept exterior ring + interior hole ring
        self.assertEqual(len(f29["geometry"]["coordinates"][1]), 2)

        # L28 Polygon clipped at south = 20.28
        self.assertEqual(f28["geometry"]["type"], "Polygon")
        f28_ys = [pt[1] for pt in f28["geometry"]["coordinates"][0]]
        self.assertEqual(min(f28_ys), 20.28)
        self.assertEqual(max(f28_ys), 20.286)

        # No "evacuation zone" anywhere in serialized output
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
        # (0.02 / 0.00005) + 1 + 6 = 407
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
        sources = build_wa_sources(
            zones_bytes=z_bytes,
            safe_points_bytes=p_bytes,
            routes_bytes=None,
            retrieved_at="2026-12-05T00:00:00Z",
            l29_input_mode="gdb",
            l28_input_mode="gdb",
            zones_meta={
                "id": "wadnr-ds22-hazard-areas",
                "dataset": "WA DNR WGS DS-22 L29/L28",
                "version": "2.4",
                "pinnedUrl": "https://example.org/ger_portal_tsunami_hazard.zip",
                "archivePath": "archives/ger_portal_tsunami_hazard.zip",
            },
            safe_points_meta={
                "id": "wadnr-ds22-assembly-areas",
                "dataset": "WA DNR WGS DS-22 L26",
                "version": "2.4",
                "pinnedUrl": "https://example.org/ger_portal_tsunami_hazard.zip",
                "archivePath": "archives/ger_portal_tsunami_hazard.zip",
            },
        )
        self.assertEqual(sorted(sources.keys()), ["safe-points.geojson", "zones.geojson"])
        self.assertEqual(sources["zones.geojson"]["disclaimerSet"], WA_DISCLAIMER_SET)
        self.assertEqual(sources["zones.geojson"]["attributionKey"], WA_ATTRIBUTION_KEYS["zones"])
        self.assertNotIn("attribution", sources["zones.geojson"])
        self.assertEqual(sources["zones.geojson"]["inputMode"], {"l29": "gdb", "l28": "gdb"})
        self.assertEqual(sources["zones.geojson"]["sha256"], sha256_bytes(z_bytes))
        self.assertEqual(sources["safe-points.geojson"]["disclaimerSet"], WA_DISCLAIMER_SET)
        self.assertEqual(
            sources["safe-points.geojson"]["attributionKey"], WA_ATTRIBUTION_KEYS["safePoints"]
        )
        self.assertNotIn("evacuation zone", canonical_json_bytes(sources).decode("utf-8").lower())

        # Guard catches forbidden phrase regardless of casing
        with self.assertRaises(ValueError):
            assert_no_wa_forbidden_terms({"label": "Modeled Evacuation Zone"})

    def test_statewide_polygon_enclosing_domain_clips_to_domain_box(self) -> None:
        # Huge polygon fully enclosing SYNTH_WA_BOUNDS clips cleanly to the domain rectangle.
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
        import io
        from contextlib import redirect_stdout
        from evacup_prep.__main__ import main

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

    def test_run_washington_prep_end_to_end_without_routes(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            l29_path = root / "l29.geojson"
            l28_path = root / "l28.geojson"
            l26_path = root / "l26.geojson"
            out_dir = root / "prepared"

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
            l28_path.write_text(json.dumps({"type": "FeatureCollection", "features": []}), encoding="utf-8")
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

            cfg = settings_from_dict(
                {
                    "region": "Synthetic Peninsula, Washington",
                    "state": "WA",
                    "domain": list(SYNTH_WA_BOUNDS),
                    "paths": {
                        "wa_l29": str(l29_path),
                        "wa_l28_gdb": str(l28_path),
                        "wa_l26": str(l26_path),
                    },
                },
                root=root,
            )
            summary = run_washington_prep(cfg, output_dir=out_dir)
            self.assertTrue(summary["routesSkipped"])
            self.assertEqual(summary["disclaimerSet"], WA_DISCLAIMER_SET)
            self.assertEqual(summary["zoneSemantics"], WA_ZONE_SEMANTICS)
            self.assertFalse((out_dir / "routes.geojson").exists())
            for fn in ("zones.geojson", "safe-points.geojson"):
                content = (out_dir / fn).read_text(encoding="utf-8").lower()
                self.assertNotIn("evacuation zone", content)

    @unittest.skipUnless(
        os.environ.get("EVACUP_REAL_PREP_CONFIG"),
        "Real-data WA prep test skipped when EVACUP_REAL_PREP_CONFIG is unset",
    )
    def test_real_data_config_hook(self) -> None:
        from evacup_prep import load_settings

        cfg = load_settings()
        self.assertTrue(bool(cfg.region))


if __name__ == "__main__":
    unittest.main()
