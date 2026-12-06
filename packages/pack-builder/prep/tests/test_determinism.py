"""Determinism tests: shuffled input order produces byte-identical outputs."""

from __future__ import annotations

import unittest

from evacup_prep import (
    canonical_json_bytes,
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

    def test_quantize_normalizes_negative_zero(self) -> None:
        self.assertEqual(canonical_json_bytes(quantize_coord(-0.00000001, -0.0)), b"[0.0,0.0]\n")


if __name__ == "__main__":
    unittest.main()
