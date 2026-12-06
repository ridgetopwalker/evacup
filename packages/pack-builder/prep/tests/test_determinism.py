"""Determinism and polygon-validity/clipping tests (Finding 4 + Check 3/6)."""

from __future__ import annotations

import unittest

from evacup_prep import (
    InvalidGeometryError,
    canonical_json_bytes,
    clip_area_to_bounds,
    prepare_oregon_routes,
    prepare_oregon_safe_points,
    prepare_oregon_zones,
    prepare_wa_routes,
    prepare_wa_safe_points,
    prepare_wa_zones,
    quantize_coord,
    sha256_bytes,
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


if __name__ == "__main__":
    unittest.main()
