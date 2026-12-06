"""Determinism and polygon-validity/clipping tests (Findings 3, 4, 6)."""

from __future__ import annotations

import json
import sys
import tempfile
import types
import unittest
from pathlib import Path
from unittest import mock

from evacup_prep import (
    InvalidGeometryError,
    canonical_json_bytes,
    clip_area_to_bounds,
    make_valid_quantized_geometry,
    prepare_oregon_routes,
    prepare_oregon_safe_points,
    prepare_oregon_zones,
    prepare_wa_routes,
    prepare_wa_safe_points,
    prepare_wa_zones,
    quantize_coord,
    quantize_geometry,
    run_oregon_prep,
    settings_from_dict,
    sha256_bytes,
    sha256_file,
    validate_quantized_area_geometry,
)

BOUNDS = (-10.10, 20.00, -10.00, 20.10)


class TestDeterminism(unittest.TestCase):
    def test_oregon_shuffled_inputs_produce_identical_bytes(self) -> None:
        z_feats = [
            {
                "type": "Feature",
                "properties": {"OBJECTID": oid, "Tsunami_Region": reg},
                "geometry": {
                    "type": "Polygon",
                    "coordinates": [
                        [
                            [-10.09 + i * 0.01, 20.01],
                            [-10.085 + i * 0.01, 20.01],
                            [-10.085 + i * 0.01, 20.05],
                            [-10.09 + i * 0.01, 20.05],
                            [-10.09 + i * 0.01, 20.01],
                        ]
                    ],
                },
            }
            for i, (oid, reg) in enumerate(
                [
                    (30, "Local Tsunami Evacuation Zone"),
                    (5, "Distant Tsunami Evacuation Zone"),
                    (12, "Outside Hazard Area"),
                ]
            )
        ]
        z1, _ = prepare_oregon_zones({"type": "FeatureCollection", "features": z_feats}, BOUNDS)
        z2, _ = prepare_oregon_zones(
            {"type": "FeatureCollection", "features": list(reversed(z_feats))}, BOUNDS
        )
        b1 = canonical_json_bytes(z1)
        b2 = canonical_json_bytes(z2)
        self.assertEqual(b1, b2)
        self.assertEqual(sha256_bytes(b1), sha256_bytes(b2))

        p_feats = [
            {
                "type": "Feature",
                "properties": {"OBJECTID": oid, "Evac_Map": "Synthetic", "Location": f"Site {oid}"},
                "geometry": {"type": "Point", "coordinates": [-10.05 + i * 0.01, 20.05]},
            }
            for i, oid in enumerate((99, 2, 17, 4))
        ]
        p1, n1 = prepare_oregon_safe_points({"type": "FeatureCollection", "features": p_feats}, BOUNDS, "*")
        p2, n2 = prepare_oregon_safe_points(
            {"type": "FeatureCollection", "features": [p_feats[2], p_feats[0], p_feats[3], p_feats[1]]},
            BOUNDS,
            "*",
        )
        self.assertEqual(canonical_json_bytes(p1), canonical_json_bytes(p2))
        self.assertEqual(canonical_json_bytes(n1), canonical_json_bytes(n2))

        r_a = {
            "scen-b": {
                "type": "FeatureCollection",
                "features": [
                    {
                        "type": "Feature",
                        "properties": {"OBJECTID": 2},
                        "geometry": {"type": "LineString", "coordinates": [[-10.08, 20.02], [-10.03, 20.02]]},
                    }
                ],
            },
            "scen-a": {
                "type": "FeatureCollection",
                "features": [
                    {
                        "type": "Feature",
                        "properties": {"OBJECTID": 1},
                        "geometry": {"type": "LineString", "coordinates": [[-10.07, 20.03], [-10.02, 20.03]]},
                    }
                ],
            },
        }
        r_b = {"scen-a": r_a["scen-a"], "scen-b": r_a["scen-b"]}
        self.assertEqual(
            canonical_json_bytes(prepare_oregon_routes(r_a, BOUNDS)),
            canonical_json_bytes(prepare_oregon_routes(r_b, BOUNDS)),
        )

    def test_washington_shuffled_inputs_produce_identical_bytes(self) -> None:
        l29_feats = [
            {
                "type": "Feature",
                "properties": {"OBJECTID": oid},
                "geometry": {
                    "type": "Polygon",
                    "coordinates": [
                        [
                            [-10.09 + i * 0.02, 20.02],
                            [-10.08 + i * 0.02, 20.02],
                            [-10.08 + i * 0.02, 20.06],
                            [-10.09 + i * 0.02, 20.06],
                            [-10.09 + i * 0.02, 20.02],
                        ]
                    ],
                },
            }
            for i, oid in enumerate((500, 12, 88))
        ]
        l28_feats = [
            {
                "type": "Feature",
                "properties": {"OBJECTID": oid},
                "geometry": {
                    "type": "Polygon",
                    "coordinates": [
                        [
                            [-10.06 + i * 0.02, 20.01],
                            [-10.05 + i * 0.02, 20.01],
                            [-10.05 + i * 0.02, 20.03],
                            [-10.06 + i * 0.02, 20.03],
                            [-10.06 + i * 0.02, 20.01],
                        ]
                    ],
                },
            }
            for i, oid in enumerate((77, 3))
        ]
        z1 = prepare_wa_zones(
            {"type": "FeatureCollection", "features": l29_feats},
            {"type": "FeatureCollection", "features": l28_feats},
            BOUNDS,
        )
        z2 = prepare_wa_zones(
            {"type": "FeatureCollection", "features": list(reversed(l29_feats))},
            {"type": "FeatureCollection", "features": list(reversed(l28_feats))},
            BOUNDS,
        )
        self.assertEqual(canonical_json_bytes(z1), canonical_json_bytes(z2))

        l26_feats = [
            {
                "type": "Feature",
                "properties": {
                    "OBJECTID": oid,
                    "SITE_TYPE": "Post-tsunami assembly area",
                    "SITE_NAME": f"WA Site {oid}",
                },
                "geometry": {"type": "Point", "coordinates": [-10.05 + i * 0.01, 20.04]},
            }
            for i, oid in enumerate((300, 15, 42))
        ]
        p1 = prepare_wa_safe_points({"type": "FeatureCollection", "features": l26_feats}, BOUNDS)
        p2 = prepare_wa_safe_points(
            {"type": "FeatureCollection", "features": [l26_feats[1], l26_feats[2], l26_feats[0]]},
            BOUNDS,
        )
        self.assertEqual(canonical_json_bytes(p1), canonical_json_bytes(p2))

        l20_feats = [
            {
                "type": "Feature",
                "properties": {"OBJECTID": oid},
                "geometry": {"type": "LineString", "coordinates": [[-10.08, 20.02 + i * 0.01], [-10.02, 20.02 + i * 0.01]]},
            }
            for i, oid in enumerate((9, 2))
        ]
        r1 = prepare_wa_routes({"type": "FeatureCollection", "features": l20_feats}, BOUNDS)
        r2 = prepare_wa_routes({"type": "FeatureCollection", "features": list(reversed(l20_feats))}, BOUNDS)
        self.assertEqual(canonical_json_bytes(r1), canonical_json_bytes(r2))

    def test_canonical_equivalence_under_ring_rotation_winding_reversal_and_part_reordering(self) -> None:
        part_a = [
            [[-10.09, 20.01], [-10.06, 20.01], [-10.06, 20.04], [-10.09, 20.04], [-10.09, 20.01]],
            [[-10.08, 20.02], [-10.08, 20.03], [-10.07, 20.03], [-10.07, 20.02], [-10.08, 20.02]],
        ]
        part_b = [
            [[-10.04, 20.05], [-10.01, 20.05], [-10.01, 20.09], [-10.04, 20.09], [-10.04, 20.05]],
        ]
        # Rotated starting vertices, reversed winding directions, and reversed part order
        part_a_permuted = [
            [[-10.06, 20.04], [-10.06, 20.01], [-10.09, 20.01], [-10.09, 20.04], [-10.06, 20.04]],
            [[-10.07, 20.02], [-10.07, 20.03], [-10.08, 20.03], [-10.08, 20.02], [-10.07, 20.02]],
        ]
        part_b_permuted = [
            [[-10.01, 20.09], [-10.01, 20.05], [-10.04, 20.05], [-10.04, 20.09], [-10.01, 20.09]],
        ]

        g1 = clip_area_to_bounds({"type": "MultiPolygon", "coordinates": [part_a, part_b]}, BOUNDS)
        g2 = clip_area_to_bounds(
            {"type": "MultiPolygon", "coordinates": [part_b_permuted, part_a_permuted]}, BOUNDS
        )
        self.assertIsNotNone(g1)
        self.assertEqual(canonical_json_bytes(g1), canonical_json_bytes(g2))

    def test_quantize_normalizes_negative_zero(self) -> None:
        self.assertEqual(canonical_json_bytes(quantize_coord(-0.00000001, -0.0)), b"[0.0,0.0]\n")

    def test_canonical_equivalence_on_boundary_clipped_rotated_reversed_multipolygon(self) -> None:
        # Both parts cross BOUNDS; rotating/reversing rings and reordering parts yields identical output.
        part_a = [
            [[-10.12, 20.01], [-10.06, 20.01], [-10.06, 20.04], [-10.12, 20.04], [-10.12, 20.01]],
        ]
        part_b = [
            [[-10.04, 20.06], [-9.98, 20.06], [-9.98, 20.09], [-10.04, 20.09], [-10.04, 20.06]],
        ]
        part_a_rev = [
            [[-10.06, 20.04], [-10.06, 20.01], [-10.12, 20.01], [-10.12, 20.04], [-10.06, 20.04]],
        ]
        part_b_rev = [
            [[-9.98, 20.09], [-9.98, 20.06], [-10.04, 20.06], [-10.04, 20.09], [-9.98, 20.09]],
        ]
        g1 = clip_area_to_bounds({"type": "MultiPolygon", "coordinates": [part_a, part_b]}, BOUNDS)
        g2 = clip_area_to_bounds({"type": "MultiPolygon", "coordinates": [part_b_rev, part_a_rev]}, BOUNDS)
        self.assertEqual(
            g1,
            {
                "type": "MultiPolygon",
                "coordinates": [
                    [[[-10.1, 20.01], [-10.06, 20.01], [-10.06, 20.04], [-10.1, 20.04], [-10.1, 20.01]]],
                    [[[-10.04, 20.06], [-10.0, 20.06], [-10.0, 20.09], [-10.04, 20.09], [-10.04, 20.06]]],
                ],
            },
        )
        self.assertEqual(canonical_json_bytes(g1), canonical_json_bytes(g2))

    def test_canonical_prepared_geometry_invariance_vs_sources_json_raw_hash_change(self) -> None:
        # Distinguishes:
        # 1) Provenance determinism: identical pinned input bytes -> byte-identical GeoJSON AND sources.json.
        # 2) Prepared-geometry invariance: shuffled/rotated input bytes -> byte-identical prepared GeoJSON
        #    while sources.json legitimately records the changed raw input SHA-256.
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            zones_a = root / "zones-a.geojson"
            zones_b = root / "zones-b.geojson"
            points_path = root / "points.geojson"
            points_zip = root / "archives" / "o1319.zip"
            points_zip.parent.mkdir(parents=True, exist_ok=True)
            points_zip.write_bytes(b"pinned-o1319-archive-bytes")

            feat_1 = {
                "type": "Feature",
                "properties": {"OBJECTID": 1, "Tsunami_Region": "Local Tsunami Evacuation Zone"},
                "geometry": {
                    "type": "Polygon",
                    "coordinates": [
                        [[-10.09, 20.01], [-10.06, 20.01], [-10.06, 20.04], [-10.09, 20.04], [-10.09, 20.01]]
                    ],
                },
            }
            feat_2 = {
                "type": "Feature",
                "properties": {"OBJECTID": 2, "Tsunami_Region": "Distant Tsunami Evacuation Zone"},
                "geometry": {
                    "type": "Polygon",
                    "coordinates": [
                        [[-10.04, 20.05], [-10.01, 20.05], [-10.01, 20.08], [-10.04, 20.08], [-10.04, 20.05]]
                    ],
                },
            }
            feat_1_rotated_reversed = {
                "type": "Feature",
                "properties": {"OBJECTID": 1, "Tsunami_Region": "Local Tsunami Evacuation Zone"},
                "geometry": {
                    "type": "Polygon",
                    "coordinates": [
                        [[-10.06, 20.04], [-10.06, 20.01], [-10.09, 20.01], [-10.09, 20.04], [-10.06, 20.04]]
                    ],
                },
            }

            zones_a.write_text(
                json.dumps({"type": "FeatureCollection", "features": [feat_1, feat_2]}),
                encoding="utf-8",
            )
            zones_b.write_text(
                json.dumps({"type": "FeatureCollection", "features": [feat_2, feat_1_rotated_reversed]}),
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
                                    "Evac_Map": "Synthetic",
                                    "Location": "Ridge Lot",
                                },
                                "geometry": {"type": "Point", "coordinates": [-10.05, 20.05]},
                            }
                        ],
                    }
                ),
                encoding="utf-8",
            )
            self.assertNotEqual(sha256_file(zones_a)[0], sha256_file(zones_b)[0])

            def _cfg_for(zpath: Path, z_archive_rel: str) -> dict:
                return {
                    "region": "Synthetic Coast, Oregon",
                    "state": "OR",
                    "domain": list(BOUNDS),
                    "assemblyMap": "*",
                    "paths": {
                        "dogami_zones": str(zpath),
                        "dogami_assembly_areas": str(points_path),
                    },
                    "sources": {
                        "retrievedAt": "2026-12-05T00:00:00Z",
                        "zones": {
                            "id": "dogami-otgc1-l12",
                            "dataset": "DOGAMI OTGC-1.0 layer 12",
                            "version": "1.0",
                            "license": "Public Domain",
                            "attribution": "DOGAMI",
                            "pinnedUrl": "https://example.org/otgc1-l12.geojson",
                            "archivePath": z_archive_rel,
                        },
                        "safePoints": {
                            "id": "dogami-o1319",
                            "dataset": "DOGAMI O-13-19",
                            "version": "2013",
                            "license": "Public Domain",
                            "attribution": "DOGAMI",
                            "pinnedUrl": "https://example.org/o1319.zip",
                            "archivePath": "archives/o1319.zip",
                        },
                    },
                }

            out_1 = root / "out-1"
            out_2 = root / "out-2"
            out_3 = root / "out-3"
            run_oregon_prep(settings_from_dict(_cfg_for(zones_a, "zones-a.geojson"), root=root), output_dir=out_1)
            run_oregon_prep(settings_from_dict(_cfg_for(zones_a, "zones-a.geojson"), root=root), output_dir=out_2)
            run_oregon_prep(settings_from_dict(_cfg_for(zones_b, "zones-b.geojson"), root=root), output_dir=out_3)

            # Identical pinned inputs -> both prepared geometry AND sources.json are byte-identical
            self.assertEqual((out_1 / "zones.geojson").read_bytes(), (out_2 / "zones.geojson").read_bytes())
            self.assertEqual((out_1 / "sources.json").read_bytes(), (out_2 / "sources.json").read_bytes())

            # Shuffled/rotated input -> prepared zones.geojson is byte-identical,
            # while sources.json legitimately reflects the changed raw input SHA-256.
            self.assertEqual((out_1 / "zones.geojson").read_bytes(), (out_3 / "zones.geojson").read_bytes())
            self.assertNotEqual((out_1 / "sources.json").read_bytes(), (out_3 / "sources.json").read_bytes())

            src_1 = json.loads((out_1 / "sources.json").read_text(encoding="utf-8"))
            src_3 = json.loads((out_3 / "sources.json").read_text(encoding="utf-8"))
            self.assertEqual(
                src_1["inputs"]["zones.geojson"]["sha256"],
                src_3["inputs"]["zones.geojson"]["sha256"],
            )
            self.assertEqual(src_1["inputs"]["zones.geojson"]["archiveSha256"], sha256_file(zones_a)[0])
            self.assertEqual(src_3["inputs"]["zones.geojson"]["archiveSha256"], sha256_file(zones_b)[0])
            self.assertNotEqual(
                src_1["inputs"]["zones.geojson"]["archiveSha256"],
                src_3["inputs"]["zones.geojson"]["archiveSha256"],
            )


class TestGeometryValidityAndEdgeCases(unittest.TestCase):
    def test_self_intersecting_bowtie_raises_actionable_error_never_silently_dropped(self) -> None:
        # Exact symmetric bow-tie with signed area == 0 wholly inside bounds
        bowtie = {
            "type": "Polygon",
            "coordinates": [[[0.0, 0.0], [2.0, 2.0], [0.0, 2.0], [2.0, 0.0], [0.0, 0.0]]],
        }
        with self.assertRaises(InvalidGeometryError) as ctx:
            clip_area_to_bounds(bowtie, (-1.0, -1.0, 3.0, 3.0))
        self.assertIn("self-intersection", str(ctx.exception).lower())

    def test_self_touching_spike_and_sliver_rounding_collapse_raise_error(self) -> None:
        # Collinear spike retracing an edge
        spike = {
            "type": "Polygon",
            "coordinates": [
                [
                    [-10.08, 20.02],
                    [-10.04, 20.02],
                    [-10.02, 20.02],
                    [-10.04, 20.02],
                    [-10.04, 20.06],
                    [-10.08, 20.06],
                    [-10.08, 20.02],
                ]
            ],
        }
        with self.assertRaises(InvalidGeometryError):
            clip_area_to_bounds(spike, BOUNDS)

        # Thin 4e-8 deg sliver inside bounds that collapses to zero area under 1e-7 deg quantization
        sliver = {
            "type": "Polygon",
            "coordinates": [
                [
                    [-10.05, 20.02],
                    [-10.04999996, 20.02],
                    [-10.04999996, 20.06],
                    [-10.05, 20.06],
                    [-10.05, 20.02],
                ]
            ],
        }
        with self.assertRaises(InvalidGeometryError):
            clip_area_to_bounds(sliver, BOUNDS)

    def test_hole_rounding_onto_exterior_edge_under_quantization_raises_error(self) -> None:
        # Valid pre-quantization hole separated from exterior west edge by 0.00000004 deg (4e-8 deg).
        # Under 1e-7 deg quantization, -10.07999996 rounds to -10.08, colliding with exterior edge.
        hole_collides = {
            "type": "Polygon",
            "coordinates": [
                [
                    [-10.08, 20.02],
                    [-10.02, 20.02],
                    [-10.02, 20.08],
                    [-10.08, 20.08],
                    [-10.08, 20.02],
                ],
                [
                    [-10.07999996, 20.03],
                    [-10.07999996, 20.07],
                    [-10.05, 20.07],
                    [-10.05, 20.03],
                    [-10.07999996, 20.03],
                ],
            ],
        }
        with self.assertRaises(InvalidGeometryError) as ctx:
            clip_area_to_bounds(hole_collides, BOUNDS)
        self.assertIn("hole", str(ctx.exception).lower())

    def test_hole_crossing_clip_boundary_notches_exterior_cleanly(self) -> None:
        # Exterior coincides with bounds on east edge (-10.0) and extends east; hole crosses x = -10.0.
        poly_with_boundary_cut_hole = {
            "type": "Polygon",
            "coordinates": [
                [
                    [-10.10, 20.00],
                    [-9.95, 20.00],
                    [-9.95, 20.10],
                    [-10.10, 20.10],
                    [-10.10, 20.00],
                ],
                [
                    [-10.04, 20.04],
                    [-10.04, 20.06],
                    [-9.98, 20.06],
                    [-9.98, 20.04],
                    [-10.04, 20.04],
                ],
            ],
        }
        clipped = clip_area_to_bounds(poly_with_boundary_cut_hole, BOUNDS)
        self.assertIsNotNone(clipped)
        assert clipped is not None
        self.assertEqual(clipped["type"], "Polygon")
        # Notched C-shape: 1 exterior ring (no separate hole ring left)
        self.assertEqual(len(clipped["coordinates"]), 1)
        self.assertEqual(
            clipped["coordinates"][0],
            [
                [-10.1, 20.0],
                [-10.0, 20.0],
                [-10.0, 20.04],
                [-10.04, 20.04],
                [-10.04, 20.06],
                [-10.0, 20.06],
                [-10.0, 20.1],
                [-10.1, 20.1],
                [-10.1, 20.0],
            ],
        )

    def test_hole_touching_clip_boundary_at_single_vertex_preserves_valid_hole(self) -> None:
        # Exterior extends beyond east edge x = -10.0; triangular hole touches x = -10.0 at (-10.0, 20.05)
        poly_touching_hole = {
            "type": "Polygon",
            "coordinates": [
                [
                    [-10.10, 20.00],
                    [-9.95, 20.00],
                    [-9.95, 20.10],
                    [-10.10, 20.10],
                    [-10.10, 20.00],
                ],
                [
                    [-10.0, 20.05],
                    [-10.04, 20.03],
                    [-10.04, 20.07],
                    [-10.0, 20.05],
                ],
            ],
        }
        clipped = clip_area_to_bounds(poly_touching_hole, BOUNDS)
        self.assertIsNotNone(clipped)
        assert clipped is not None
        self.assertEqual(clipped["type"], "Polygon")
        self.assertEqual(len(clipped["coordinates"]), 2)
        # Exterior ring + triangular CW hole ring touching at (-10.0, 20.05)
        self.assertEqual(
            clipped["coordinates"][1],
            [
                [-10.04, 20.03],
                [-10.04, 20.07],
                [-10.0, 20.05],
                [-10.04, 20.03],
            ],
        )

    def test_hole_touching_clip_boundary_along_edge_notches_exterior_cleanly(self) -> None:
        # Exterior extends beyond east edge x = -10.0; hole touches x = -10.0 along edge y in [20.04, 20.06]
        poly_hole_edge_on_clip = {
            "type": "Polygon",
            "coordinates": [
                [
                    [-10.10, 20.00],
                    [-9.95, 20.00],
                    [-9.95, 20.10],
                    [-10.10, 20.10],
                    [-10.10, 20.00],
                ],
                [
                    [-10.04, 20.04],
                    [-10.04, 20.06],
                    [-10.00, 20.06],
                    [-10.00, 20.04],
                    [-10.04, 20.04],
                ],
            ],
        }
        clipped = clip_area_to_bounds(poly_hole_edge_on_clip, BOUNDS)
        self.assertIsNotNone(clipped)
        assert clipped is not None
        self.assertEqual(clipped["type"], "Polygon")
        self.assertEqual(len(clipped["coordinates"]), 1)
        self.assertEqual(
            clipped["coordinates"][0],
            [
                [-10.1, 20.0],
                [-10.0, 20.0],
                [-10.0, 20.04],
                [-10.04, 20.04],
                [-10.04, 20.06],
                [-10.0, 20.06],
                [-10.0, 20.1],
                [-10.1, 20.1],
                [-10.1, 20.0],
            ],
        )

    def test_disconnected_clipping_result_emits_sorted_multipolygon(self) -> None:
        # U-shaped polygon whose bridge lies west of BOUNDS (x < -10.10), splitting into 2 parts inside BOUNDS
        u_shape = {
            "type": "Polygon",
            "coordinates": [
                [
                    [-10.15, 20.01],
                    [-10.05, 20.01],
                    [-10.05, 20.03],
                    [-10.12, 20.03],
                    [-10.12, 20.07],
                    [-10.05, 20.07],
                    [-10.05, 20.09],
                    [-10.15, 20.09],
                    [-10.15, 20.01],
                ]
            ],
        }
        clipped = clip_area_to_bounds(u_shape, BOUNDS)
        self.assertIsNotNone(clipped)
        assert clipped is not None
        self.assertEqual(clipped["type"], "MultiPolygon")
        self.assertEqual(len(clipped["coordinates"]), 2)
        self.assertEqual(
            clipped["coordinates"],
            [
                [[[-10.1, 20.01], [-10.05, 20.01], [-10.05, 20.03], [-10.1, 20.03], [-10.1, 20.01]]],
                [[[-10.1, 20.07], [-10.05, 20.07], [-10.05, 20.09], [-10.1, 20.09], [-10.1, 20.07]]],
            ],
        )

    def test_outside_polygon_touching_bounds_edge_returns_none(self) -> None:
        adjacent_outside = {
            "type": "Polygon",
            "coordinates": [
                [[-10.20, 20.02], [-10.10, 20.02], [-10.10, 20.08], [-10.20, 20.08], [-10.20, 20.02]]
            ],
        }
        self.assertIsNone(clip_area_to_bounds(adjacent_outside, BOUNDS))

    def test_multipolygon_disjoint_rectangles_meeting_after_rounding_rejected_or_repaired_whole(
        self,
    ) -> None:
        # Exact review counterexample (Finding 3):
        # Two initially disjoint rectangles whose facing edges both round to x = 1.0 under 1e-7 deg quantization.
        mp_meeting = {
            "type": "MultiPolygon",
            "coordinates": [
                [[[0.0, 0.0], [1.00000001, 0.0], [1.00000001, 1.0], [0.0, 1.0], [0.0, 0.0]]],
                [[[1.00000004, 0.0], [2.0, 0.0], [2.0, 1.0], [1.00000004, 1.0], [1.00000004, 0.0]]],
            ],
        }
        bounds = (-1.0, -1.0, 3.0, 2.0)

        # Stdlib path validates the WHOLE quantized MultiPolygon and raises an actionable error.
        with self.assertRaises(InvalidGeometryError) as ctx:
            clip_area_to_bounds(mp_meeting, bounds)
        self.assertIn("collinear-overlap", str(ctx.exception).lower())

        with self.assertRaises(InvalidGeometryError):
            validate_quantized_area_geometry(quantize_geometry(mp_meeting))

        # With use_shapely_repair=True, make_valid receives the WHOLE MultiPolygon (not split Polygons)
        # and returns the dissolved valid Polygon.
        seen_inputs: list[dict] = []

        class _FakeGeom:
            def __init__(self, data: dict) -> None:
                self._data = data
                self.geom_type = data["type"]
                self.is_empty = False

        fake_shapely = types.ModuleType("shapely")
        fake_shapely_geom = types.ModuleType("shapely.geometry")
        fake_shapely_val = types.ModuleType("shapely.validation")
        fake_shapely_geom.shape = lambda data: _FakeGeom(data)  # type: ignore[attr-defined]
        fake_shapely_geom.mapping = lambda geom: geom._data  # type: ignore[attr-defined]

        def _fake_make_valid(geom: _FakeGeom) -> _FakeGeom:
            seen_inputs.append(geom._data)
            return _FakeGeom(
                {
                    "type": "Polygon",
                    "coordinates": [[[0.0, 0.0], [2.0, 0.0], [2.0, 1.0], [0.0, 1.0], [0.0, 0.0]]],
                }
            )

        fake_shapely_val.make_valid = _fake_make_valid  # type: ignore[attr-defined]
        fake_shapely.geometry = fake_shapely_geom  # type: ignore[attr-defined]
        fake_shapely.validation = fake_shapely_val  # type: ignore[attr-defined]

        with mock.patch.dict(
            sys.modules,
            {
                "shapely": fake_shapely,
                "shapely.geometry": fake_shapely_geom,
                "shapely.validation": fake_shapely_val,
            },
        ):
            repaired = clip_area_to_bounds(mp_meeting, bounds, use_shapely_repair=True)

        self.assertEqual(len(seen_inputs), 1)
        self.assertEqual(seen_inputs[0]["type"], "MultiPolygon")
        self.assertEqual(len(seen_inputs[0]["coordinates"]), 2)
        self.assertEqual(
            repaired,
            {
                "type": "Polygon",
                "coordinates": [[[0.0, 0.0], [2.0, 0.0], [2.0, 1.0], [0.0, 1.0], [0.0, 0.0]]],
            },
        )

    def test_multipolygon_overlapping_nested_and_valid_island_in_hole(self) -> None:
        bounds = (-1.0, -1.0, 5.0, 5.0)

        # Initially overlapping components must be rejected
        overlapping = {
            "type": "MultiPolygon",
            "coordinates": [
                [[[0.0, 0.0], [1.5, 0.0], [1.5, 1.0], [0.0, 1.0], [0.0, 0.0]]],
                [[[0.5, 0.0], [2.0, 0.0], [2.0, 1.0], [0.5, 1.0], [0.5, 0.0]]],
            ],
        }
        with self.assertRaises(InvalidGeometryError):
            clip_area_to_bounds(overlapping, bounds)

        # Nested component strictly inside another component's filled interior must be rejected
        nested = {
            "type": "MultiPolygon",
            "coordinates": [
                [[[0.0, 0.0], [2.0, 0.0], [2.0, 2.0], [0.0, 2.0], [0.0, 0.0]]],
                [[[0.5, 0.5], [1.5, 0.5], [1.5, 1.5], [0.5, 1.5], [0.5, 0.5]]],
            ],
        }
        with self.assertRaises(InvalidGeometryError) as nested_ctx:
            clip_area_to_bounds(nested, bounds)
        self.assertIn("nested", str(nested_ctx.exception).lower())

        # Inscribed diamond touching exterior at 4 midpoints (no crossing edges, interior overlaps) must be rejected
        inscribed = {
            "type": "MultiPolygon",
            "coordinates": [
                [[[0.0, 0.0], [2.0, 0.0], [2.0, 2.0], [0.0, 2.0], [0.0, 0.0]]],
                [[[1.0, 0.0], [2.0, 1.0], [1.0, 2.0], [0.0, 1.0], [1.0, 0.0]]],
            ],
        }
        with self.assertRaises(InvalidGeometryError):
            make_valid_quantized_geometry(inscribed)

        # Valid OGC MultiPolygon: island polygon cleanly inside a hole of another component
        island_in_hole = {
            "type": "MultiPolygon",
            "coordinates": [
                [
                    [[0.0, 0.0], [4.0, 0.0], [4.0, 4.0], [0.0, 4.0], [0.0, 0.0]],
                    [[1.0, 1.0], [1.0, 3.0], [3.0, 3.0], [3.0, 1.0], [1.0, 1.0]],
                ],
                [
                    [[1.5, 1.5], [2.5, 1.5], [2.5, 2.5], [1.5, 2.5], [1.5, 1.5]],
                ],
            ],
        }
        clipped_island = clip_area_to_bounds(island_in_hole, bounds)
        self.assertIsNotNone(clipped_island)
        assert clipped_island is not None
        self.assertEqual(clipped_island["type"], "MultiPolygon")
        self.assertEqual(len(clipped_island["coordinates"]), 2)

    def test_post_clip_multipolygon_collision_on_clip_boundary_raises_error(self) -> None:
        # Two strictly disjoint, valid quantized polygons whose clipped intersections on
        # x = 0.6 and x = 0.9 both round to y = 0.5 under 1e-7 deg quantization, causing the
        # clipped components to share the full edge (0.6, 0.5) -> (0.9, 0.5).
        mp_post_clip_collide = {
            "type": "MultiPolygon",
            "coordinates": [
                [[[-2.0, 0.0], [1.0, 0.0], [1.0, 0.5], [-2.0, 0.5000001], [-2.0, 0.0]]],
                [[[-1.0, 0.5000001], [2.0, 0.5], [2.0, 1.0], [-1.0, 1.0], [-1.0, 0.5000001]]],
            ],
        }
        # Valid as a whole BEFORE clipping!
        validate_quantized_area_geometry(mp_post_clip_collide)
        # After clipping to [0.6, -1.0, 0.9, 2.0] and quantizing to 1e-7 deg, the two clipped components
        # share the full edge y = 0.5 and post-clip whole-MultiPolygon validation MUST raise!
        with self.assertRaises(InvalidGeometryError) as ctx:
            clip_area_to_bounds(mp_post_clip_collide, (0.6, -1.0, 0.9, 2.0))
        self.assertIn("collinear-overlap", str(ctx.exception).lower())

    def test_small_scale_diamond_enclosing_clip_box_preserves_full_box_ring(self) -> None:
        # Exact review counterexample (Finding 4):
        # Valid quantized diamond completely enclosing a small clip box where floating-point cross
        # product has magnitude 2.5e-11 (< 1e-10). Exact rational rim classification MUST return the box.
        diamond = {
            "type": "Polygon",
            "coordinates": [
                [
                    [-0.000005, 0.0],
                    [0.0, -0.000005],
                    [0.000005, 0.0],
                    [0.0, 0.000005],
                    [-0.000005, 0.0],
                ]
            ],
        }
        clipped = clip_area_to_bounds(diamond, (-0.000002, -0.000002, 0.000002, 0.000002))
        self.assertIsNotNone(clipped)
        assert clipped is not None
        self.assertEqual(
            clipped,
            {
                "type": "Polygon",
                "coordinates": [
                    [
                        [-0.000002, -0.000002],
                        [0.000002, -0.000002],
                        [0.000002, 0.000002],
                        [-0.000002, 0.000002],
                        [-0.000002, -0.000002],
                    ]
                ],
            },
        )

    def test_small_scale_diagonal_diamond_partially_crossing_clip_box_emits_exact_octagon(
        self,
    ) -> None:
        # Second small-scale diagonal fixture (cross products ~9e-12 << 1e-10) where all 4 diagonal
        # edges cross the clip box AND all 4 box sides require exact rational rim segments.
        small_diamond = {
            "type": "Polygon",
            "coordinates": [
                [
                    [-0.000003, 0.0],
                    [0.0, -0.000003],
                    [0.000003, 0.0],
                    [0.0, 0.000003],
                    [-0.000003, 0.0],
                ]
            ],
        }
        clipped = clip_area_to_bounds(small_diamond, (-0.000002, -0.000002, 0.000002, 0.000002))
        self.assertIsNotNone(clipped)
        assert clipped is not None
        self.assertEqual(
            clipped,
            {
                "type": "Polygon",
                "coordinates": [
                    [
                        [-0.000002, -0.000001],
                        [-0.000001, -0.000002],
                        [0.000001, -0.000002],
                        [0.000002, -0.000001],
                        [0.000002, 0.000001],
                        [0.000001, 0.000002],
                        [-0.000001, 0.000002],
                        [-0.000002, 0.000001],
                        [-0.000002, -0.000001],
                    ]
                ],
            },
        )


if __name__ == "__main__":
    unittest.main()
