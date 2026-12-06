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
    build_oregon_sources,
    canonical_json_bytes,
    load_settings,
    prepare_oregon_routes,
    prepare_oregon_safe_points,
    prepare_oregon_zones,
    run_oregon_prep,
    settings_from_dict,
    sha256_bytes,
    sha256_file,
)
from evacup_prep.__main__ import main

SYNTH_BOUNDS = (-10.10, 20.00, -10.00, 20.10)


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
        },
        "safePoints": {
            "id": "dogami-o1319",
            "dataset": "DOGAMI O-13-19",
            "version": "2013",
            "license": "Public Domain",
            "attribution": "DOGAMI",
            "pinnedUrl": "https://example.org/o1319-2013.zip",
            "archivePath": "archives/o1319.zip",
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
        }
    return sources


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
            self.assertEqual(z_entry["archiveSha256"], raw_zones_sha)
            self.assertEqual(z_entry["archiveBytes"], raw_zones_bytes)
            self.assertEqual(z_entry["disclaimerSet"], "dogami-or")
            self.assertEqual(z_entry["zoneSemantics"], "evacuation-zone")

            p_entry = sources_doc["inputs"]["safe-points.geojson"]
            self.assertEqual(p_entry["sha256"], sha256_bytes(emitted_points))
            self.assertEqual(p_entry["bytes"], len(emitted_points))
            self.assertEqual(p_entry["archiveSha256"], raw_points_sha)
            self.assertEqual(p_entry["archiveBytes"], raw_points_bytes)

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

    @unittest.skipUnless(
        os.environ.get("EVACUP_REAL_PREP_CONFIG"),
        "Real-data Oregon prep test skipped when EVACUP_REAL_PREP_CONFIG is unset",
    )
    def test_real_data_oregon_prep_end_to_end(self) -> None:
        cfg_path = os.environ["EVACUP_REAL_PREP_CONFIG"]
        cfg = load_settings(cfg_path)
        if cfg.state is not None and cfg.state != "OR":
            self.skipTest(f"EVACUP_REAL_PREP_CONFIG targets state {cfg.state!r}, not 'OR'")
        with tempfile.TemporaryDirectory() as tmp:
            out_dir = Path(tmp) / "prepared-or"
            summary = run_oregon_prep(cfg, output_dir=out_dir)
            self.assertEqual(summary["disclaimerSet"], "dogami-or")
            for filename in ("zones.geojson", "safe-points.geojson", "sources.json"):
                self.assertTrue((out_dir / filename).is_file(), f"Missing {filename}")
            sources_doc = json.loads((out_dir / "sources.json").read_text(encoding="utf-8"))
            self.assertEqual(
                sources_doc["inputs"]["zones.geojson"]["sha256"],
                sha256_bytes((out_dir / "zones.geojson").read_bytes()),
            )
            self.assertEqual(
                sources_doc["inputs"]["safe-points.geojson"]["sha256"],
                sha256_bytes((out_dir / "safe-points.geojson").read_bytes()),
            )


if __name__ == "__main__":
    unittest.main()
