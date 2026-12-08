"""Unit tests for Oregon DOGAMI prep (Chunk A1)."""

from __future__ import annotations

import io
import json
import os
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path

from evacup_prep import (
    ConfigError,
    build_extracted_input_pin,
    build_oregon_sources,
    canonical_json_bytes,
    load_settings,
    point_in_bounds,
    prepare_oregon_routes,
    prepare_oregon_safe_points,
    prepare_oregon_zones,
    resolve_archive_pin,
    run_oregon_prep,
    settings_from_dict,
    sha256_bytes,
    sha256_file,
    validate_quantized_area_geometry,
)
from evacup_prep.__main__ import main

SYNTH_BOUNDS = (-10.10, 20.00, -10.00, 20.10)
DUMMY_ZONES_ARCHIVE_SHA = "1" * 64
DUMMY_POINTS_ARCHIVE_SHA = "2" * 64
DUMMY_ROUTES_ARCHIVE_SHA = "3" * 64


def _rect_poly(w: float, s: float, e: float, n: float) -> dict:
    return {
        "type": "Polygon",
        "coordinates": [[[w, s], [e, s], [e, n], [w, n], [w, s]]],
    }


def _sample_or_sources(*, include_routes: bool = False) -> dict:
    sources: dict = {
        "retrievedAt": "2026-12-05T00:00:00Z",
        "zones": {
            "id": "dogami-otgc1-l12",
            "dataset": "DOGAMI OTGC-1.0 layer 12",
            "version": "1.0",
            "license": "Public Domain",
            "attribution": "DOGAMI",
            "pinnedUrl": "https://example.org/otgc1-l12-20261205.geojson",
            "archivePath": "archives/otgc1-l12.geojson",
            "archiveSha256": DUMMY_ZONES_ARCHIVE_SHA,
            "archiveBytes": 4096,
        },
        "safePoints": {
            "id": "dogami-o1319",
            "dataset": "DOGAMI O-13-19",
            "version": "2013",
            "license": "Public Domain",
            "attribution": "DOGAMI",
            "pinnedUrl": "https://example.org/o1319-2013.zip",
            "archivePath": "archives/o1319.zip",
            "archiveSha256": DUMMY_POINTS_ARCHIVE_SHA,
            "archiveBytes": 8192,
        },
    }
    if include_routes:
        sources["routes"] = {
            "id": "dogami-o1502",
            "dataset": "DOGAMI O-15-02",
            "version": "2015",
            "license": "Public Domain",
            "attribution": "DOGAMI",
            "pinnedUrl": "https://example.org/o1502-2015.zip",
            "archivePath": "archives/o1502.zip",
            "archiveSha256": DUMMY_ROUTES_ARCHIVE_SHA,
            "archiveBytes": 16384,
        }
    return sources


def _assert_coords_within_bounds(coords: object, bounds: tuple[float, float, float, float]) -> None:
    if isinstance(coords, list) and coords and isinstance(coords[0], (int, float)):
        if not point_in_bounds(float(coords[0]), float(coords[1]), bounds):
            raise AssertionError(f"Coordinate {coords!r} lies outside domain bounds {bounds!r}")
        return
    if isinstance(coords, list):
        for item in coords:
            _assert_coords_within_bounds(item, bounds)


def _verify_oregon_real_data_outputs(
    case: unittest.TestCase,
    *,
    cfg,
    summary: dict,
    out_dir: Path,
    expectations: dict,
) -> None:
    """Verify real-data Oregon prep outputs against pinned literal fixture expectations."""
    case.assertEqual(summary["disclaimerSet"], "dogami-or")
    case.assertEqual(summary["zoneSemantics"], "evacuation-zone")

    # Verify intended archive input mode (must exercise real Shapefile / FileGDB readers when required)
    expected_points_ext = expectations.get("expectedPointsExtension", ".shp")
    points_src = cfg.get_path("dogami_assembly_areas") or cfg.get_path("assembly_areas")
    case.assertIsNotNone(points_src)
    assert points_src is not None
    case.assertEqual(points_src.suffix.lower(), expected_points_ext.lower())

    for filename in ("zones.geojson", "safe-points.geojson", "sources.json"):
        case.assertTrue((out_dir / filename).is_file(), f"Missing {filename}")

    sources_doc = json.loads((out_dir / "sources.json").read_text(encoding="utf-8"))
    for fname in ("zones.geojson", "safe-points.geojson"):
        entry = sources_doc["inputs"][fname]
        case.assertEqual(entry["sha256"], sha256_bytes((out_dir / fname).read_bytes()))
        case.assertIn("archiveSha256", entry)
        case.assertIn("archiveBytes", entry)
        case.assertIn("extractedInput", entry)

    zones_fc = json.loads((out_dir / "zones.geojson").read_text(encoding="utf-8"))
    points_fc = json.loads((out_dir / "safe-points.geojson").read_text(encoding="utf-8"))

    zones_features = zones_fc["features"]
    points_features = points_fc["features"]

    min_zones = int(expectations.get("minZoneCount", 1))
    min_points = int(expectations.get("minSafePointCount", 1))
    case.assertGreaterEqual(len(zones_features), min_zones)
    case.assertGreaterEqual(len(points_features), min_points)
    if "expectedZoneCount" in expectations:
        case.assertEqual(len(zones_features), expectations["expectedZoneCount"])
    if "expectedSafePointCount" in expectations:
        case.assertEqual(len(points_features), expectations["expectedSafePointCount"])

    zones_by_id = {f["id"]: f for f in zones_features}
    points_by_id = {f["id"]: f for f in points_features}

    for expected_id in expectations.get("expectedZoneIds", ()):
        case.assertIn(expected_id, zones_by_id)
    for expected_id in expectations.get("expectedSafePointIds", ()):
        case.assertIn(expected_id, points_by_id)

    for feat in zones_features:
        validate_quantized_area_geometry(feat["geometry"])
        _assert_coords_within_bounds(feat["geometry"]["coordinates"], cfg.bounds)
        case.assertEqual(feat["properties"]["zoneSemantics"], "evacuation-zone")
        case.assertEqual(feat["properties"]["origin"], "dogami")

    for feat in points_features:
        coords = feat["geometry"]["coordinates"]
        case.assertTrue(point_in_bounds(coords[0], coords[1], cfg.bounds))
        case.assertEqual(feat["properties"]["tier"], 1)
        case.assertEqual(feat["properties"]["kind"], "assembly-area")
        case.assertTrue(feat["properties"]["official"])
        case.assertEqual(feat["properties"]["origin"], "dogami")

    for check in expectations.get("expectedSafePointSamples", ()):
        feat = points_by_id[check["id"]]
        if "name" in check:
            case.assertEqual(feat["properties"]["name"], check["name"])
        if "coordinates" in check:
            case.assertEqual(feat["geometry"]["coordinates"], check["coordinates"])

    for check in expectations.get("expectedZoneChecks", ()):
        feat = zones_by_id[check["id"]]
        if "tsunamiSource" in check:
            case.assertEqual(feat["properties"].get("tsunamiSource"), check["tsunamiSource"])
        if "outsideHazard" in check:
            case.assertEqual(feat["properties"].get("outsideHazard"), check["outsideHazard"])
        if "geometryType" in check:
            case.assertEqual(feat["geometry"]["type"], check["geometryType"])


class TestOregonPrep(unittest.TestCase):
    def test_prepare_oregon_zones_golden_properties_and_clipping(self) -> None:
        raw = {
            "type": "FeatureCollection",
            "features": [
                {
                    "type": "Feature",
                    "properties": {"OBJECTID": 101, "Tsunami_Region": "Local Tsunami Evacuation Zone"},
                    "geometry": _rect_poly(-10.15, 20.02, -10.05, 20.08),
                },
                {
                    "type": "Feature",
                    "properties": {"OBJECTID": 102, "Tsunami_Region": "Distant Tsunami Evacuation Zone"},
                    "geometry": _rect_poly(-10.05, 20.02, -10.02, 20.06),
                },
                {
                    "type": "Feature",
                    "properties": {"OBJECTID": 103, "Tsunami_Region": "Outside Hazard Area"},
                    "geometry": _rect_poly(-10.02, 20.02, -10.01, 20.04),
                },
                {
                    "type": "Feature",
                    "properties": {"OBJECTID": 104, "Tsunami_Region": "OPTIONAL - Outside Hazard Area"},
                    "geometry": _rect_poly(-10.02, 20.05, -10.01, 20.07),
                },
                {
                    # Completely outside SYNTH_BOUNDS -> dropped
                    "type": "Feature",
                    "properties": {"OBJECTID": 105, "Tsunami_Region": "Local Tsunami Evacuation Zone"},
                    "geometry": _rect_poly(-11.0, 21.0, -10.9, 21.1),
                },
            ],
        }

        fc, stats = prepare_oregon_zones(raw, SYNTH_BOUNDS)
        self.assertEqual([f["id"] for f in fc["features"]], ["otgc1-z101", "otgc1-z102", "otgc1-z103", "otgc1-z104"])
        self.assertEqual(
            fc["features"][0]["properties"],
            {
                "hazard": "tsunami",
                "tsunamiSource": "local",
                "zoneSemantics": "evacuation-zone",
                "origin": "dogami",
            },
        )
        self.assertEqual(
            fc["features"][1]["properties"],
            {
                "hazard": "tsunami",
                "tsunamiSource": "distant",
                "zoneSemantics": "evacuation-zone",
                "origin": "dogami",
            },
        )
        self.assertEqual(
            fc["features"][2]["properties"],
            {
                "hazard": "tsunami",
                "outsideHazard": True,
                "zoneSemantics": "evacuation-zone",
                "origin": "dogami",
            },
        )
        self.assertEqual(
            fc["features"][3]["properties"],
            {
                "hazard": "tsunami",
                "outsideHazard": True,
                "zoneSemantics": "evacuation-zone",
                "origin": "dogami",
            },
        )
        xs = [pt[0] for pt in fc["features"][0]["geometry"]["coordinates"][0]]
        self.assertEqual(min(xs), -10.1)
        self.assertEqual(max(xs), -10.05)
        self.assertEqual(
            stats,
            {
                "Distant Tsunami Evacuation Zone": 1,
                "Local Tsunami Evacuation Zone": 1,
                "OPTIONAL - Outside Hazard Area": 1,
                "Outside Hazard Area": 1,
            },
        )

    def test_prepare_oregon_zones_rejects_unknown_region(self) -> None:
        raw = {
            "type": "FeatureCollection",
            "features": [
                {
                    "type": "Feature",
                    "properties": {"OBJECTID": 1, "Tsunami_Region": "Unknown Zone"},
                    "geometry": _rect_poly(-10.08, 20.02, -10.04, 20.06),
                }
            ],
        }
        with self.assertRaises(ValueError):
            prepare_oregon_zones(raw, SYNTH_BOUNDS)

    def test_prepare_oregon_safe_points_multi_name_and_wildcard(self) -> None:
        raw_points = {
            "type": "FeatureCollection",
            "features": [
                {
                    "type": "Feature",
                    "id": 7,
                    "properties": {
                        "OBJECTID": 7,
                        "Evac_Map": "Alpha Beach",
                        "Location": "Ridge Lot",
                        "notes": "Public parking",
                    },
                    "geometry": {"type": "Point", "coordinates": [-10.051234567, 20.041234567]},
                },
                {
                    "type": "Feature",
                    "id": 12,
                    "properties": {
                        "OBJECTID": 12,
                        "Evac_Map": "Beta Cove",
                        "Location": "Hilltop School",
                        "notes": None,
                    },
                    "geometry": {"type": "Point", "coordinates": [-10.03, 20.05]},
                },
                {
                    "type": "Feature",
                    "id": 19,
                    "properties": {
                        "OBJECTID": 19,
                        "Evac_Map": "Gamma Head",
                        "Location": "Bluff Overlook",
                    },
                    "geometry": {"type": "Point", "coordinates": [-10.02, 20.06]},
                },
                {
                    "type": "Feature",
                    "id": 25,
                    "properties": {
                        "OBJECTID": 25,
                        "Evac_Map": "Alpha Beach",
                        "Location": "Far North Lot",
                    },
                    "geometry": {"type": "Point", "coordinates": [-10.05, 20.50]},
                },
            ],
        }

        fc_multi, notes_multi = prepare_oregon_safe_points(
            raw_points, SYNTH_BOUNDS, ["Alpha Beach", "Beta Cove"]
        )
        self.assertEqual([f["id"] for f in fc_multi["features"]], ["o1319-asm-12", "o1319-asm-7"])
        point_7 = fc_multi["features"][1]
        self.assertEqual(
            point_7,
            {
                "type": "Feature",
                "id": "o1319-asm-7",
                "geometry": {"type": "Point", "coordinates": [-10.0512346, 20.0412346]},
                "properties": {
                    "sourceId": "o1319-asm-7",
                    "tier": 1,
                    "kind": "assembly-area",
                    "name": "Ridge Lot",
                    "official": True,
                    "origin": "dogami",
                },
            },
        )
        self.assertEqual(notes_multi, {"o1319-asm-12": None, "o1319-asm-7": "Public parking"})

        fc_all, _ = prepare_oregon_safe_points(raw_points, SYNTH_BOUNDS, "*")
        self.assertEqual(
            [f["id"] for f in fc_all["features"]],
            ["o1319-asm-12", "o1319-asm-19", "o1319-asm-7"],
        )

    def test_missing_routes_path_skips_cleanly_and_writes_sources_json(self) -> None:
        self.assertIsNone(prepare_oregon_routes(None, SYNTH_BOUNDS))

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            zones_path = root / "zones.geojson"
            points_path = root / "points.geojson"
            out_dir = root / "out"

            zones_path.write_text(
                json.dumps(
                    {
                        "type": "FeatureCollection",
                        "features": [
                            {
                                "type": "Feature",
                                "properties": {
                                    "OBJECTID": 1,
                                    "Tsunami_Region": "Local Tsunami Evacuation Zone",
                                },
                                "geometry": _rect_poly(-10.08, 20.02, -10.04, 20.06),
                            }
                        ],
                    }
                ),
                encoding="utf-8",
            )
            points_path.write_text(
                json.dumps(
                    {
                        "type": "FeatureCollection",
                        "features": [
                            {
                                "type": "Feature",
                                "properties": {
                                    "OBJECTID": 5,
                                    "Evac_Map": "Alpha Beach",
                                    "Location": "Upland Park",
                                },
                                "geometry": {"type": "Point", "coordinates": [-10.03, 20.04]},
                            }
                        ],
                    }
                ),
                encoding="utf-8",
            )

            cfg = settings_from_dict(
                {
                    "region": "Synthetic Alpha, Oregon",
                    "state": "OR",
                    "domain": list(SYNTH_BOUNDS),
                    "assemblyMap": ["Alpha Beach"],
                    "paths": {
                        "dogami_zones": str(zones_path),
                        "dogami_assembly_areas": str(points_path),
                    },
                    "sources": _sample_or_sources(include_routes=False),
                },
                root=root,
            )
            summary = run_oregon_prep(cfg, output_dir=out_dir)
            self.assertTrue(summary["routesSkipped"])
            self.assertIsNone(summary["routes"])
            self.assertTrue((out_dir / "zones.geojson").is_file())
            self.assertTrue((out_dir / "safe-points.geojson").is_file())
            self.assertTrue((out_dir / "sources.json").is_file())
            self.assertFalse((out_dir / "routes.geojson").exists())

            # Verify sources.json describes exact emitted bytes and pinned input hashes
            sources_bytes = (out_dir / "sources.json").read_bytes()
            self.assertEqual(summary["sources"]["sha256"], sha256_bytes(sources_bytes))
            self.assertEqual(summary["sources"]["bytes"], len(sources_bytes))

            sources_doc = json.loads(sources_bytes.decode("utf-8"))
            self.assertEqual(sources_doc["disclaimerSet"], "dogami-or")
            self.assertEqual(sources_doc["zoneSemantics"], "evacuation-zone")
            self.assertEqual(sorted(sources_doc["inputs"].keys()), ["safe-points.geojson", "zones.geojson"])

            emitted_zones = (out_dir / "zones.geojson").read_bytes()
            emitted_points = (out_dir / "safe-points.geojson").read_bytes()
            raw_zones_sha, raw_zones_bytes = sha256_file(zones_path)
            raw_points_sha, raw_points_bytes = sha256_file(points_path)

            z_entry = sources_doc["inputs"]["zones.geojson"]
            self.assertEqual(z_entry["sha256"], sha256_bytes(emitted_zones))
            self.assertEqual(z_entry["bytes"], len(emitted_zones))
            self.assertEqual(z_entry["archiveSha256"], DUMMY_ZONES_ARCHIVE_SHA)
            self.assertEqual(z_entry["archiveBytes"], 4096)
            self.assertEqual(z_entry["extractedInput"]["fromArchivePath"], "archives/otgc1-l12.geojson")
            self.assertEqual(z_entry["extractedInput"]["sha256"], raw_zones_sha)
            self.assertEqual(z_entry["extractedInput"]["bytes"], raw_zones_bytes)
            self.assertEqual(z_entry["disclaimerSet"], "dogami-or")
            self.assertEqual(z_entry["zoneSemantics"], "evacuation-zone")

            p_entry = sources_doc["inputs"]["safe-points.geojson"]
            self.assertEqual(p_entry["sha256"], sha256_bytes(emitted_points))
            self.assertEqual(p_entry["bytes"], len(emitted_points))
            self.assertEqual(p_entry["archiveSha256"], DUMMY_POINTS_ARCHIVE_SHA)
            self.assertEqual(p_entry["archiveBytes"], 8192)
            self.assertEqual(p_entry["extractedInput"]["fromArchivePath"], "archives/o1319.zip")
            self.assertEqual(p_entry["extractedInput"]["sha256"], raw_points_sha)
            self.assertEqual(p_entry["extractedInput"]["bytes"], raw_points_bytes)

            # Missing sources metadata must fail loudly
            cfg_no_sources = settings_from_dict(
                {
                    "region": "Synthetic Alpha, Oregon",
                    "domain": list(SYNTH_BOUNDS),
                    "assemblyMap": ["Alpha Beach"],
                    "paths": {
                        "dogami_zones": str(zones_path),
                        "dogami_assembly_areas": str(points_path),
                    },
                },
                root=root,
            )
            with self.assertRaises(ConfigError):
                run_oregon_prep(cfg_no_sources, output_dir=root / "out2")

    def test_cli_oregon_end_to_end_with_routes_writes_deterministic_sources_json(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            zones_path = root / "zones.geojson"
            points_path = root / "points.geojson"
            routes_path = root / "routes.json"
            cfg_path = root / "or-config.json"
            out_a = root / "out-a"
            out_b = root / "out-b"

            zones_path.write_text(
                json.dumps(
                    {
                        "type": "FeatureCollection",
                        "features": [
                            {
                                "type": "Feature",
                                "properties": {
                                    "OBJECTID": 10,
                                    "Tsunami_Region": "Local Tsunami Evacuation Zone",
                                },
                                "geometry": _rect_poly(-10.08, 20.02, -10.04, 20.06),
                            }
                        ],
                    }
                ),
                encoding="utf-8",
            )
            points_path.write_text(
                json.dumps(
                    {
                        "type": "FeatureCollection",
                        "features": [
                            {
                                "type": "Feature",
                                "properties": {
                                    "OBJECTID": 11,
                                    "Evac_Map": "Alpha Beach",
                                    "Location": "Hilltop Park",
                                },
                                "geometry": {"type": "Point", "coordinates": [-10.03, 20.04]},
                            }
                        ],
                    }
                ),
                encoding="utf-8",
            )
            routes_path.write_text(
                json.dumps(
                    {
                        "scenarios": {
                            "XXL1-all-bridges-intact-low-res": {
                                "type": "FeatureCollection",
                                "features": [
                                    {
                                        "type": "Feature",
                                        "properties": {"OBJECTID": 42},
                                        "geometry": {
                                            "type": "LineString",
                                            "coordinates": [[-10.12, 20.05], [-10.05, 20.05]],
                                        },
                                    }
                                ],
                            }
                        }
                    }
                ),
                encoding="utf-8",
            )
            cfg_path.write_text(
                json.dumps(
                    {
                        "region": "Synthetic Alpha, Oregon",
                        "state": "OR",
                        "domain": list(SYNTH_BOUNDS),
                        "assemblyMap": ["Alpha Beach"],
                        "paths": {
                            "dogami_zones": str(zones_path),
                            "dogami_assembly_areas": str(points_path),
                            "o1502_routes_gdb": str(routes_path),
                        },
                        "sources": _sample_or_sources(include_routes=True),
                    }
                ),
                encoding="utf-8",
            )

            buf = io.StringIO()
            with redirect_stdout(buf):
                rc_a = main(["oregon", "--config", str(cfg_path), "--out", str(out_a)])
            self.assertEqual(rc_a, 0)
            payload_a = json.loads(buf.getvalue())
            self.assertFalse(payload_a["routesSkipped"])

            buf_b = io.StringIO()
            with redirect_stdout(buf_b):
                rc_b = main(["oregon", "--config", str(cfg_path), "--out", str(out_b)])
            self.assertEqual(rc_b, 0)

            # Exact byte determinism for sources.json across runs
            src_a = (out_a / "sources.json").read_bytes()
            src_b = (out_b / "sources.json").read_bytes()
            self.assertEqual(src_a, src_b)

            parsed = json.loads(src_a.decode("utf-8"))
            self.assertEqual(
                sorted(parsed["inputs"].keys()),
                ["routes.geojson", "safe-points.geojson", "zones.geojson"],
            )
            routes_bytes = (out_a / "routes.geojson").read_bytes()
            self.assertEqual(parsed["inputs"]["routes.geojson"]["sha256"], sha256_bytes(routes_bytes))
            self.assertEqual(parsed["inputs"]["routes.geojson"]["bytes"], len(routes_bytes))

    def test_routes_included_when_configured_and_sources_hashed(self) -> None:
        routes_fc = prepare_oregon_routes(
            {
                "XXL1-all-bridges-intact-low-res": {
                    "type": "FeatureCollection",
                    "features": [
                        {
                            "type": "Feature",
                            "properties": {"OBJECTID": 42},
                            "geometry": {
                                "type": "LineString",
                                "coordinates": [[-10.12, 20.05], [-10.05, 20.05]],
                            },
                        }
                    ],
                }
            },
            SYNTH_BOUNDS,
        )
        assert routes_fc is not None
        self.assertEqual(len(routes_fc["features"]), 1)
        self.assertEqual(
            routes_fc["features"][0],
            {
                "type": "Feature",
                "id": "o1502-XXL1-all-bridges-intact-low-res-42",
                "geometry": {"type": "LineString", "coordinates": [[-10.1, 20.05], [-10.05, 20.05]]},
                "properties": {
                    "scenario": "XXL1-all-bridges-intact-low-res",
                    "origin": "dogami",
                },
            },
        )

        z_bytes = canonical_json_bytes({"type": "FeatureCollection", "features": []})
        p_bytes = canonical_json_bytes({"type": "FeatureCollection", "features": []})
        r_bytes = canonical_json_bytes(routes_fc)
        sample = _sample_or_sources(include_routes=True)
        sources = build_oregon_sources(
            zones_bytes=z_bytes,
            safe_points_bytes=p_bytes,
            routes_bytes=r_bytes,
            retrieved_at=sample["retrievedAt"],
            zones_meta=sample["zones"],
            safe_points_meta=sample["safePoints"],
            routes_meta=sample["routes"],
        )
        self.assertEqual(sorted(sources.keys()), ["routes.geojson", "safe-points.geojson", "zones.geojson"])
        self.assertEqual(sources["routes.geojson"]["sha256"], sha256_bytes(r_bytes))
        self.assertEqual(sources["zones.geojson"]["disclaimerSet"], "dogami-or")

    def test_archive_and_extracted_input_pins_stay_separate_and_cover_shapefile_and_gdb(self) -> None:
        # Finding 2: Archive pins must hash the archive artifact actually named by archivePath,
        # never an extracted file; multifile shapefiles (.shp + .dbf) and .gdb directories require
        # complete archive/extraction provenance.
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            archives_dir = root / "archives"
            inputs_dir = root / "inputs"
            archives_dir.mkdir()
            inputs_dir.mkdir()

            zones_path = inputs_dir / "zones.geojson"
            points_path = inputs_dir / "points.geojson"
            points_zip = archives_dir / "o1319.zip"

            zones_path.write_text(
                json.dumps(
                    {
                        "type": "FeatureCollection",
                        "features": [
                            {
                                "type": "Feature",
                                "properties": {
                                    "OBJECTID": 1,
                                    "Tsunami_Region": "Local Tsunami Evacuation Zone",
                                },
                                "geometry": _rect_poly(-10.08, 20.02, -10.04, 20.06),
                            }
                        ],
                    }
                ),
                encoding="utf-8",
            )
            points_path.write_text(
                json.dumps(
                    {
                        "type": "FeatureCollection",
                        "features": [
                            {
                                "type": "Feature",
                                "properties": {
                                    "OBJECTID": 5,
                                    "Evac_Map": "Alpha Beach",
                                    "Location": "Upland Park",
                                },
                                "geometry": {"type": "Point", "coordinates": [-10.03, 20.04]},
                            }
                        ],
                    }
                ),
                encoding="utf-8",
            )
            points_zip.write_bytes(b"PK\x03\x04synthetic-o1319-zip-archive-contents")

            zip_sha, zip_bytes = sha256_file(points_zip)
            pts_sha, pts_bytes = sha256_file(points_path)
            self.assertNotEqual(zip_sha, pts_sha)

            # 1) Extracted file whose archivePath points to an actual ZIP on disk:
            # archiveSha256 MUST equal the ZIP's sha256, while extractedInput records points.geojson.
            sources_cfg = _sample_or_sources(include_routes=False)
            sources_cfg["zones"]["archivePath"] = "inputs/zones.geojson"
            sources_cfg["zones"].pop("archiveSha256")
            sources_cfg["zones"].pop("archiveBytes")
            sources_cfg["safePoints"]["archivePath"] = "archives/o1319.zip"
            sources_cfg["safePoints"].pop("archiveSha256")
            sources_cfg["safePoints"].pop("archiveBytes")

            out_dir = root / "out-separate"
            run_oregon_prep(
                settings_from_dict(
                    {
                        "region": "Synthetic Alpha, Oregon",
                        "state": "OR",
                        "domain": list(SYNTH_BOUNDS),
                        "assemblyMap": ["Alpha Beach"],
                        "paths": {
                            "dogami_zones": "inputs/zones.geojson",
                            "dogami_assembly_areas": "inputs/points.geojson",
                        },
                        "sources": sources_cfg,
                    },
                    root=root,
                ),
                output_dir=out_dir,
            )
            doc = json.loads((out_dir / "sources.json").read_text(encoding="utf-8"))
            p_entry = doc["inputs"]["safe-points.geojson"]
            self.assertEqual(p_entry["archivePath"], "archives/o1319.zip")
            self.assertEqual(p_entry["archiveSha256"], zip_sha)
            self.assertEqual(p_entry["archiveBytes"], zip_bytes)
            self.assertEqual(
                p_entry["extractedInput"],
                {
                    "fromArchivePath": "archives/o1319.zip",
                    "fromArchiveSha256": zip_sha,
                    "fromArchiveBytes": zip_bytes,
                    "path": "inputs/points.geojson",
                    "sha256": pts_sha,
                    "bytes": pts_bytes,
                },
            )

            # 2) Extracted file whose archivePath differs and is missing on disk without explicit
            # archiveSha256/archiveBytes MUST fail before creating any output.
            bad_sources = _sample_or_sources(include_routes=False)
            bad_sources["safePoints"].pop("archiveSha256")
            bad_sources["safePoints"].pop("archiveBytes")
            bad_sources["safePoints"]["archivePath"] = "archives/missing-o1319.zip"
            out_bad = root / "out-missing-archive-pin"
            with self.assertRaises(ConfigError):
                run_oregon_prep(
                    settings_from_dict(
                        {
                            "region": "Synthetic Alpha, Oregon",
                            "state": "OR",
                            "domain": list(SYNTH_BOUNDS),
                            "assemblyMap": ["Alpha Beach"],
                            "paths": {
                                "dogami_zones": str(zones_path),
                                "dogami_assembly_areas": str(points_path),
                            },
                            "sources": bad_sources,
                        },
                        root=root,
                    ),
                    output_dir=out_bad,
                )
            self.assertFalse(out_bad.exists())

            # 3) Multi-file shapefile (.shp + .dbf + .shx): cannot use .shp as archivePath,
            # requires .dbf sidecar, and hashes all components into extractedInput.componentFiles.
            shp_dir = inputs_dir / "o1319"
            shp_dir.mkdir()
            shp_file = shp_dir / "Assembly_Areas.shp"
            dbf_file = shp_dir / "Assembly_Areas.dbf"
            shx_file = shp_dir / "Assembly_Areas.shx"
            shp_file.write_bytes(b"synthetic-shp-geometry")
            shx_file.write_bytes(b"synthetic-shx-index")

            with self.assertRaises(ConfigError):
                resolve_archive_pin(
                    {"archivePath": "inputs/o1319/Assembly_Areas.shp"},
                    root=root,
                    label="safePoints",
                    src_path=shp_file,
                )
            # Missing .dbf fails extracted-input pin check
            with self.assertRaises(ConfigError):
                build_extracted_input_pin(
                    shp_file,
                    root=root,
                    archive_path="archives/o1319.zip",
                    archive_sha256=zip_sha,
                    archive_bytes=zip_bytes,
                )
            # With .dbf present, componentFiles includes .dbf, .shp, .shx hashes
            dbf_file.write_bytes(b"synthetic-dbf-attributes")
            shp_pin = build_extracted_input_pin(
                shp_file,
                root=root,
                archive_path="archives/o1319.zip",
                archive_sha256=zip_sha,
                archive_bytes=zip_bytes,
            )
            self.assertEqual(shp_pin["format"], "shapefile")
            self.assertEqual(shp_pin["fromArchivePath"], "archives/o1319.zip")
            self.assertEqual(
                shp_pin["componentFiles"],
                [
                    {
                        "name": "Assembly_Areas.dbf",
                        "sha256": sha256_file(dbf_file)[0],
                        "bytes": sha256_file(dbf_file)[1],
                    },
                    {
                        "name": "Assembly_Areas.shp",
                        "sha256": sha256_file(shp_file)[0],
                        "bytes": sha256_file(shp_file)[1],
                    },
                    {
                        "name": "Assembly_Areas.shx",
                        "sha256": sha256_file(shx_file)[0],
                        "bytes": sha256_file(shx_file)[1],
                    },
                ],
            )

            # 4) Unpinned .gdb directory for O-15-02 routes MUST fail before any output is written.
            routes_gdb = inputs_dir / "o1502_routes.gdb"
            routes_gdb.mkdir()
            gdb_sources = _sample_or_sources(include_routes=True)
            gdb_sources["routes"].pop("archiveSha256")
            gdb_sources["routes"].pop("archiveBytes")
            out_gdb_unpinned = root / "out-gdb-unpinned"
            with self.assertRaises(ConfigError):
                run_oregon_prep(
                    settings_from_dict(
                        {
                            "region": "Synthetic Alpha, Oregon",
                            "state": "OR",
                            "domain": list(SYNTH_BOUNDS),
                            "assemblyMap": ["Alpha Beach"],
                            "paths": {
                                "dogami_zones": str(zones_path),
                                "dogami_assembly_areas": str(points_path),
                                "o1502_routes_gdb": str(routes_gdb),
                            },
                            "sources": gdb_sources,
                        },
                        root=root,
                    ),
                    output_dir=out_gdb_unpinned,
                )
            self.assertFalse(out_gdb_unpinned.exists())

    def test_real_data_oregon_verifier_enforces_counts_ids_geometry_and_archive_mode(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            zones_path = root / "zones.geojson"
            points_path = root / "points.geojson"
            out_dir = root / "prepared"
            zones_path.write_text(
                json.dumps(
                    {
                        "type": "FeatureCollection",
                        "features": [
                            {
                                "type": "Feature",
                                "properties": {
                                    "OBJECTID": 10,
                                    "Tsunami_Region": "Local Tsunami Evacuation Zone",
                                },
                                "geometry": _rect_poly(-10.08, 20.02, -10.04, 20.06),
                            }
                        ],
                    }
                ),
                encoding="utf-8",
            )
            points_path.write_text(
                json.dumps(
                    {
                        "type": "FeatureCollection",
                        "features": [
                            {
                                "type": "Feature",
                                "properties": {
                                    "OBJECTID": 7,
                                    "Evac_Map": "Alpha Beach",
                                    "Location": "Ridge Lot",
                                },
                                "geometry": {"type": "Point", "coordinates": [-10.05, 20.04]},
                            }
                        ],
                    }
                ),
                encoding="utf-8",
            )
            cfg = settings_from_dict(
                {
                    "region": "Synthetic Alpha, Oregon",
                    "state": "OR",
                    "domain": list(SYNTH_BOUNDS),
                    "assemblyMap": ["Alpha Beach"],
                    "paths": {
                        "dogami_zones": str(zones_path),
                        "dogami_assembly_areas": str(points_path),
                    },
                    "sources": _sample_or_sources(include_routes=False),
                },
                root=root,
            )
            summary = run_oregon_prep(cfg, output_dir=out_dir)

            # Default archive-input mode expects .shp -> fails when configured with .geojson!
            with self.assertRaises(AssertionError):
                _verify_oregon_real_data_outputs(
                    self, cfg=cfg, summary=summary, out_dir=out_dir, expectations={}
                )

            # Wrong expected ID fails
            with self.assertRaises(AssertionError):
                _verify_oregon_real_data_outputs(
                    self,
                    cfg=cfg,
                    summary=summary,
                    out_dir=out_dir,
                    expectations={
                        "expectedPointsExtension": ".geojson",
                        "expectedSafePointIds": ["o1319-asm-999"],
                    },
                )

            # Exact pinned expectations pass
            _verify_oregon_real_data_outputs(
                self,
                cfg=cfg,
                summary=summary,
                out_dir=out_dir,
                expectations={
                    "expectedPointsExtension": ".geojson",
                    "expectedZoneCount": 1,
                    "expectedSafePointCount": 1,
                    "expectedZoneIds": ["otgc1-z10"],
                    "expectedSafePointIds": ["o1319-asm-7"],
                    "expectedZoneChecks": [
                        {"id": "otgc1-z10", "tsunamiSource": "local", "geometryType": "Polygon"}
                    ],
                    "expectedSafePointSamples": [
                        {"id": "o1319-asm-7", "name": "Ridge Lot", "coordinates": [-10.05, 20.04]}
                    ],
                },
            )

            # Empty zones FeatureCollection MUST fail
            (out_dir / "zones.geojson").write_text(
                json.dumps({"type": "FeatureCollection", "features": []}), encoding="utf-8"
            )
            with self.assertRaises(AssertionError):
                _verify_oregon_real_data_outputs(
                    self,
                    cfg=cfg,
                    summary=summary,
                    out_dir=out_dir,
                    expectations={"expectedPointsExtension": ".geojson"},
                )

    @unittest.skipUnless(
        os.environ.get("EVACUP_REAL_PREP_CONFIG"),
        "Real-data Oregon prep test skipped when EVACUP_REAL_PREP_CONFIG is unset",
    )
    def test_real_data_oregon_prep_end_to_end(self) -> None:
        cfg_path = os.environ["EVACUP_REAL_PREP_CONFIG"]
        cfg = load_settings(cfg_path)
        if cfg.state is not None and cfg.state != "OR":
            self.skipTest(f"EVACUP_REAL_PREP_CONFIG targets state {cfg.state!r}, not 'OR'")
        expectations = (cfg.extra or {}).get("realDataExpectations")
        self.assertIsInstance(
            expectations,
            dict,
            "Real-data Oregon config must pin literal fixture assertions in 'realDataExpectations'",
        )
        assert isinstance(expectations, dict)
        with tempfile.TemporaryDirectory() as tmp:
            out_dir = Path(tmp) / "prepared-or"
            summary = run_oregon_prep(cfg, output_dir=out_dir)
            _verify_oregon_real_data_outputs(
                self,
                cfg=cfg,
                summary=summary,
                out_dir=out_dir,
                expectations=expectations,
            )


if __name__ == "__main__":
    unittest.main()
