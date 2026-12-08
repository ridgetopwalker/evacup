"""Unit tests for OSM geocoding methods and search-bounds resolution (v3 §4.2)."""

from __future__ import annotations

import math
import sys
import unittest
from pathlib import Path

from evacup_prep.osm_geocode import (
    EARTH_RADIUS_M,
    GeocodeError,
    GeocodeParams,
    OsmDataset,
    OsmNode,
    OsmRelation,
    OsmRelationMember,
    OsmWay,
    geocode_osm_feature_centroid,
    geocode_osm_intersection,
    geocode_osm_way_extent,
    load_osm_fixture_json,
    normalize_street_name,
    resolve_search_bounds,
)

FIXTURE_DIR = Path(__file__).resolve().parent / "fixtures" / "published_local"
SYNTHETIC_OSM_PATH = FIXTURE_DIR / "synthetic_osm_ocean_park.json"
DEFAULT_BOUNDS = (-10.02, -0.02, -9.98, 0.04)


class TestOsmGeocode(unittest.TestCase):
    def test_stdlib_only_no_osmium_or_rasterio_imported(self) -> None:
        self.assertNotIn("osmium", sys.modules)
        self.assertNotIn("rasterio", sys.modules)

    def test_street_name_normalization_and_suffix_equivalence(self) -> None:
        self.assertEqual(normalize_street_name("  Oysterville   Rd. "), "oysterville road")
        self.assertEqual(normalize_street_name("OYSTERVILLE ROAD"), "oysterville road")
        self.assertEqual(normalize_street_name("Douglas Dr"), "douglas drive")
        self.assertEqual(normalize_street_name("Douglas   DRIVE"), "douglas drive")
        self.assertEqual(normalize_street_name("U St"), "u street")
        self.assertEqual(normalize_street_name("U Street"), "u street")
        self.assertEqual(normalize_street_name("Bay Ave."), "bay avenue")
        self.assertEqual(normalize_street_name("227th Pl"), "227th place")
        self.assertEqual(normalize_street_name("Beach Ln"), "beach lane")

    def test_resolve_search_bounds_disambiguates_distant_same_name_place(self) -> None:
        ds = load_osm_fixture_json(SYNTHETIC_OSM_PATH)
        spec = {
            "strategy": "osm-places-bbox",
            "places": [
                {"name": "Ocean Park", "tags": {"place": "*"}, "required": True},
                {"name": "Oysterville", "tags": {"place": "*"}, "required": True},
                {"name": "Surfside", "tags": {"place": "*"}, "required": False},
            ],
        }
        resolved = resolve_search_bounds(ds, spec, params=GeocodeParams(search_bounds_buffer_m=1000.0))
        # Distant Surfside node n99 at (-12, 2) must be excluded; n1, n2, n3 selected
        self.assertEqual([p["id"] for p in resolved.matched_places], ["n1", "n2", "n3"])
        # Expected buffer in degrees at mid_lat 0.01: ~0.0089932 deg
        west, south, east, north = resolved.bounds
        self.assertAlmostEqual(west, -10.0089932, places=6)
        self.assertAlmostEqual(east, -9.9910068, places=6)
        self.assertAlmostEqual(south, -0.0089932, places=6)
        self.assertAlmostEqual(north, 0.0289932, places=6)

        # Missing required place raises GeocodeError
        bad_spec = {
            "strategy": "osm-places-bbox",
            "places": [{"name": "Nonexistent Town", "tags": {"place": "*"}, "required": True}],
        }
        with self.assertRaises(GeocodeError):
            resolve_search_bounds(ds, bad_spec)

    # -----------------------------------------------------------------------
    # osm-intersection
    # -----------------------------------------------------------------------

    def test_intersection_exact_match_and_suffix_equivalence(self) -> None:
        ds = load_osm_fixture_json(SYNTHETIC_OSM_PATH)
        res = geocode_osm_intersection(
            ds,
            DEFAULT_BOUNDS,
            {"wayNames": ["Oysterville Road", "Stackpole Rd"]},
        )
        self.assertEqual(res.geocode_method, "osm-intersection")
        self.assertEqual(res.point, [-10.0, 0.02])
        self.assertIsNone(res.extent)
        self.assertEqual(res.uncertainty_m, 10.0)
        self.assertEqual(res.osm_ids, ("n101", "w1001", "w1002"))
        self.assertEqual(res.matched_names, ("Oysterville Rd", "Stackpole Road"))

    def test_intersection_ignores_non_highway_ways_and_alt_name_default_off(self) -> None:
        nodes = {
            1: OsmNode(1, -10.0, 0.0),
            2: OsmNode(2, -10.001, 0.0),
            3: OsmNode(3, -10.0, 0.001),
        }
        # Non-highway waterway named Oysterville Road must NOT match
        ds_non_hw = OsmDataset(
            nodes=nodes,
            ways={
                10: OsmWay(10, (2, 1), {"waterway": "ditch", "name": "Oysterville Road"}),
                20: OsmWay(20, (3, 1), {"highway": "residential", "name": "Stackpole Road"}),
            },
        )
        with self.assertRaises(GeocodeError):
            geocode_osm_intersection(ds_non_hw, DEFAULT_BOUNDS, {"wayNames": ["Oysterville Road", "Stackpole Road"]})

        # alt_name is off by default, succeeds only when allow_alt_name_match=True
        ds_alt = OsmDataset(
            nodes=nodes,
            ways={
                10: OsmWay(10, (2, 1), {"highway": "residential", "name": "County Rd 1", "alt_name": "Oysterville Rd"}),
                20: OsmWay(20, (3, 1), {"highway": "residential", "name": "Stackpole Road"}),
            },
        )
        with self.assertRaises(GeocodeError):
            geocode_osm_intersection(ds_alt, DEFAULT_BOUNDS, {"wayNames": ["Oysterville Road", "Stackpole Road"]})
        res = geocode_osm_intersection(
            ds_alt,
            DEFAULT_BOUNDS,
            {"wayNames": ["Oysterville Road", "Stackpole Road"]},
            params=GeocodeParams(allow_alt_name_match=True),
        )
        self.assertEqual(res.point, [-10.0, 0.0])

    def test_intersection_zero_matches_cluster_and_far_apart_ambiguity(self) -> None:
        # Zero shared nodes (parallel roads)
        ds_zero = OsmDataset(
            nodes={
                1: OsmNode(1, -10.0, 0.0),
                2: OsmNode(2, -10.001, 0.0),
                3: OsmNode(3, -10.0, 0.001),
                4: OsmNode(4, -10.001, 0.001),
            },
            ways={
                10: OsmWay(10, (1, 2), {"highway": "residential", "name": "Alpha Rd"}),
                20: OsmWay(20, (3, 4), {"highway": "residential", "name": "Beta Rd"}),
            },
        )
        with self.assertRaises(GeocodeError):
            geocode_osm_intersection(ds_zero, DEFAULT_BOUNDS, {"wayNames": ["Alpha Rd", "Beta Rd"]})

        # Two shared nodes ~11.12 m apart (<= 25 m) -> picks smaller node ID (50 < 60)
        ds_cluster = OsmDataset(
            nodes={
                50: OsmNode(50, -10.0, 0.0),
                60: OsmNode(60, -10.0001, 0.0),
                70: OsmNode(70, -10.0, 0.001),
            },
            ways={
                10: OsmWay(10, (60, 50), {"highway": "residential", "name": "Alpha Rd"}),
                20: OsmWay(20, (70, 60, 50), {"highway": "residential", "name": "Beta Rd"}),
            },
        )
        res = geocode_osm_intersection(ds_cluster, DEFAULT_BOUNDS, {"wayNames": ["Alpha Rd", "Beta Rd"]})
        self.assertEqual(res.point, [-10.0, 0.0])
        self.assertEqual(res.snapped_node_id, 50)
        self.assertEqual(res.clustered_node_ids, ("n50", "n60"))
        self.assertAlmostEqual(res.cluster_spread_m or 0.0, 11.1195, places=2)

        # Two shared nodes ~111.2 m apart (> 25 m) -> ambiguous GeocodeError
        ds_far = OsmDataset(
            nodes={
                50: OsmNode(50, -10.0, 0.0),
                60: OsmNode(60, -10.001, 0.0),
                70: OsmNode(70, -10.0, 0.001),
            },
            ways={
                10: OsmWay(10, (50, 60), {"highway": "residential", "name": "Alpha Rd"}),
                20: OsmWay(20, (70, 50, 60), {"highway": "residential", "name": "Beta Rd"}),
            },
        )
        with self.assertRaises(GeocodeError):
            geocode_osm_intersection(ds_far, DEFAULT_BOUNDS, {"wayNames": ["Alpha Rd", "Beta Rd"]})

    # -----------------------------------------------------------------------
    # osm-way-extent
    # -----------------------------------------------------------------------

    def test_way_extent_douglas_midpoint_exact_literal(self) -> None:
        ds = load_osm_fixture_json(SYNTHETIC_OSM_PATH)
        res = geocode_osm_way_extent(
            ds,
            DEFAULT_BOUNDS,
            {"wayName": "Douglas Drive", "limit": {"kind": "full-way"}},
        )
        self.assertEqual(res.geocode_method, "osm-way-extent")
        self.assertEqual(res.point, [-10.0, 0.015])
        self.assertEqual(
            res.extent,
            {
                "type": "LineString",
                "coordinates": [[-10.0, 0.014], [-10.0, 0.015], [-10.0, 0.016]],
            },
        )
        self.assertEqual(res.osm_ids, ("w2001", "w2002"))
        self.assertEqual(res.uncertainty_m, 10.0)
        expected_len = 0.002 * (math.pi / 180.0) * EARTH_RADIUS_M
        self.assertAlmostEqual(res.stretch_length_m or 0.0, expected_len, places=2)

    def test_way_extent_u_st_south_side_selection_and_error_cases(self) -> None:
        ds = load_osm_fixture_json(SYNTHETIC_OSM_PATH)
        query = {
            "wayName": "U Street",
            "limit": {
                "kind": "from-intersection-direction",
                "fromWayName": "Bay Avenue",
                "direction": "south",
            },
        }
        res = geocode_osm_way_extent(ds, DEFAULT_BOUNDS, query)
        self.assertEqual(res.point, [-10.002, -0.001])
        # South stretch from n301 (lat 0.0) through n302 (-0.001) to n303 (-0.002); n301 < n303
        self.assertEqual(
            res.extent,
            {
                "type": "LineString",
                "coordinates": [[-10.002, 0.0], [-10.002, -0.001], [-10.002, -0.002]],
            },
        )
        self.assertEqual(res.osm_ids, ("n301", "w3001", "w3002", "w3003"))

        # Missing Bay Avenue intersection -> GeocodeError
        with self.assertRaises(GeocodeError):
            geocode_osm_way_extent(
                ds,
                DEFAULT_BOUNDS,
                {
                    "wayName": "Douglas Drive",
                    "limit": {
                        "kind": "from-intersection-direction",
                        "fromWayName": "Bay Avenue",
                        "direction": "south",
                    },
                },
            )

        # Street only north of Bay Ave (no south side) -> GeocodeError
        ds_north_only = OsmDataset(
            nodes={
                1: OsmNode(1, -10.0, 0.0),
                2: OsmNode(2, -10.0, 0.002),
                3: OsmNode(3, -10.001, 0.0),
                4: OsmNode(4, -9.999, 0.0),
            },
            ways={
                10: OsmWay(10, (1, 2), {"highway": "residential", "name": "U Street"}),
                20: OsmWay(20, (3, 1, 4), {"highway": "secondary", "name": "Bay Avenue"}),
            },
        )
        with self.assertRaises(GeocodeError):
            geocode_osm_way_extent(ds_north_only, DEFAULT_BOUNDS, query)

    def test_way_extent_rejects_zero_matches_and_two_separate_same_named_roads(self) -> None:
        ds_empty = OsmDataset(nodes={}, ways={})
        with self.assertRaises(GeocodeError):
            geocode_osm_way_extent(ds_empty, DEFAULT_BOUNDS, {"wayName": "Missing Dr"})

        # Two disconnected roads both named Douglas Drive -> GeocodeError
        ds_two = OsmDataset(
            nodes={
                1: OsmNode(1, -10.0, 0.0),
                2: OsmNode(2, -10.0, 0.001),
                3: OsmNode(3, -10.005, 0.0),
                4: OsmNode(4, -10.005, 0.001),
            },
            ways={
                10: OsmWay(10, (1, 2), {"highway": "residential", "name": "Douglas Drive"}),
                11: OsmWay(11, (3, 4), {"highway": "residential", "name": "Douglas Dr"}),
            },
        )
        with self.assertRaises(GeocodeError):
            geocode_osm_way_extent(ds_two, DEFAULT_BOUNDS, {"wayName": "Douglas Drive"})

    # -----------------------------------------------------------------------
    # osm-feature-centroid (Surfside parking)
    # -----------------------------------------------------------------------

    def test_feature_centroid_surfside_chooses_parking_over_golf_course_and_snaps_public(self) -> None:
        ds = load_osm_fixture_json(SYNTHETIC_OSM_PATH)
        query = {
            "targetTag": {"amenity": "parking"},
            "anchors": [
                {"name": "Surfside Golf Course", "tags": {"leisure": "golf_course"}},
                {"name": "Surfside Inn", "tags": {}},
            ],
        }
        res = geocode_osm_feature_centroid(ds, DEFAULT_BOUNDS, query)
        self.assertEqual(res.geocode_method, "osm-feature-centroid")
        # Golf course centroid is (-10.003, 0.01); Main parking centroid is (-10.0006, 0.01).
        # Private Cart Path node n434 is at (-10.0006, 0.01) -> MUST be skipped!
        # Public node n430 is at (-10.0005, 0.01) (~11.12 m away, <= 30 m) -> snapped!
        self.assertEqual(res.point, [-10.0005, 0.01])
        self.assertNotEqual(res.point, [-10.003, 0.01])
        self.assertEqual(res.selected_parking_id, "w4002")
        self.assertEqual(res.snapped_node_id, 430)
        self.assertEqual(res.snapped_way_ids, (4004, 4005))
        self.assertEqual(res.extent["type"], "MultiPolygon")
        self.assertEqual(len(res.extent["coordinates"]), 2)
        self.assertEqual(res.osm_ids, ("n430", "w4002", "w4003", "w4004", "w4005"))
        self.assertEqual(
            res.matched_anchors,
            ({"id": "w4001", "name": "Surfside Golf Course", "queryName": "Surfside Golf Course"},),
        )
        # Uncertainty = max distance from (-10.0005, 0.01) to corners of w4002 [-10.0008..-10.0004] x [0.0098..0.0102]
        # Farthest corner is (-10.0008, 0.0102): dx=0.0003 deg, dy=0.0002 deg -> hypot(33.3585, 22.2390) = 40.09 m
        self.assertAlmostEqual(res.uncertainty_m, 40.09, places=1)

    def test_feature_centroid_largest_lot_tie_break_and_no_parking_fallback_error(self) -> None:
        # Two equal-area parking lots: w900 and w80 -> w80 must win (smaller numeric OSM id)
        nodes = {
            1: OsmNode(1, -10.0, 0.0, {"leisure": "golf_course", "name": "Surfside Golf Course"}),
            # Lot A (w900): [-10.0003..-10.0001] x [0.0000..0.0002]
            10: OsmNode(10, -10.0003, 0.0),
            11: OsmNode(11, -10.0001, 0.0),
            12: OsmNode(12, -10.0001, 0.0002),
            13: OsmNode(13, -10.0003, 0.0002),
            # Lot B (w80): [ -9.9999.. -9.9997] x [0.0000..0.0002]
            20: OsmNode(20, -9.9999, 0.0),
            21: OsmNode(21, -9.9997, 0.0),
            22: OsmNode(22, -9.9997, 0.0002),
            23: OsmNode(23, -9.9999, 0.0002),
            # Access road node right at Lot B centroid
            30: OsmNode(30, -9.9998, 0.0001),
            31: OsmNode(31, -9.9995, 0.0001),
        }
        ds_tie = OsmDataset(
            nodes=nodes,
            ways={
                900: OsmWay(900, (10, 11, 12, 13, 10), {"amenity": "parking"}),
                80: OsmWay(80, (20, 21, 22, 23, 20), {"amenity": "parking"}),
                500: OsmWay(500, (30, 31), {"highway": "service"}),
            },
        )
        query = {
            "targetTag": {"amenity": "parking"},
            "anchors": [{"name": "Surfside Golf Course", "tags": {"leisure": "golf_course"}}],
        }
        res = geocode_osm_feature_centroid(ds_tie, DEFAULT_BOUNDS, query)
        self.assertEqual(res.selected_parking_id, "w80")
        self.assertEqual(res.point, [-9.9998, 0.0001])

        # Zero parking matches -> MUST raise GeocodeError (never fall back to golf course centroid!)
        ds_no_parking = OsmDataset(
            nodes={
                1: OsmNode(1, -10.002, 0.0),
                2: OsmNode(2, -10.001, 0.0),
                3: OsmNode(3, -10.001, 0.001),
                4: OsmNode(4, -10.002, 0.001),
            },
            ways={
                10: OsmWay(10, (1, 2, 3, 4, 1), {"leisure": "golf_course", "name": "Surfside Golf Course"}),
            },
        )
        with self.assertRaises(GeocodeError) as ctx:
            geocode_osm_feature_centroid(ds_no_parking, DEFAULT_BOUNDS, query)
        self.assertIn("parking", str(ctx.exception).lower())

    def test_feature_centroid_supports_multipolygon_parking_relation(self) -> None:
        nodes = {
            1: OsmNode(1, -10.0, 0.0, {"leisure": "golf_course", "name": "Surfside Golf Course"}),
            10: OsmNode(10, -10.0001, 0.0),
            11: OsmNode(11, -9.9997, 0.0),
            12: OsmNode(12, -9.9997, 0.0004),
            13: OsmNode(13, -10.0001, 0.0004),
            20: OsmNode(20, -9.9999, 0.0002),
            21: OsmNode(21, -9.9995, 0.0002),
        }
        ds_mp = OsmDataset(
            nodes=nodes,
            ways={
                100: OsmWay(100, (10, 11, 12), {}),
                101: OsmWay(101, (12, 13, 10), {}),
                200: OsmWay(200, (20, 21), {"highway": "service"}),
            },
            relations={
                77: OsmRelation(
                    77,
                    (
                        OsmRelationMember("w", 100, "outer"),
                        OsmRelationMember("w", 101, "outer"),
                    ),
                    {"type": "multipolygon", "amenity": "parking", "name": "Golf Lot"},
                )
            },
        )
        res = geocode_osm_feature_centroid(
            ds_mp,
            DEFAULT_BOUNDS,
            {
                "targetTag": {"amenity": "parking"},
                "anchors": [{"name": "Surfside Golf Course", "tags": {"leisure": "golf_course"}}],
            },
        )
        self.assertEqual(res.selected_parking_id, "r77")
        self.assertEqual(res.point, [-9.9999, 0.0002])
        self.assertIn("r77", res.osm_ids)

    def test_feature_centroid_keeps_point_on_parking_lot_when_only_off_lot_road_within_30m(self) -> None:
        # Lot centered at (-10.0, 0.0) of size ~22 m x 22 m; road node is ~16.7 m from centroid
        # (<= 30 m) but OUTSIDE the lot polygon -> routing point stays at the lot centroid on the lot.
        nodes = {
            1: OsmNode(1, -10.0003, 0.0, {"leisure": "golf_course", "name": "Surfside Golf Course"}),
            10: OsmNode(10, -10.0001, -0.0001),
            11: OsmNode(11, -9.9999, -0.0001),
            12: OsmNode(12, -9.9999, 0.0001),
            13: OsmNode(13, -10.0001, 0.0001),
            # Road running 5.5 m east of the lot boundary (16.7 m east of centroid)
            20: OsmNode(20, -9.99985, 0.0),
            21: OsmNode(21, -9.99985, 0.0003),
        }
        ds = OsmDataset(
            nodes=nodes,
            ways={
                100: OsmWay(100, (10, 11, 12, 13, 10), {"amenity": "parking"}),
                200: OsmWay(200, (20, 21), {"highway": "residential", "name": "Clubhouse Rd"}),
            },
        )
        res = geocode_osm_feature_centroid(
            ds,
            DEFAULT_BOUNDS,
            {
                "targetTag": {"amenity": "parking"},
                "anchors": [{"name": "Surfside Golf Course", "tags": {"leisure": "golf_course"}}],
            },
        )
        self.assertEqual(res.selected_parking_id, "w100")
        self.assertIsNone(res.snapped_node_id)
        self.assertEqual(res.snapped_way_ids, ())
        self.assertEqual(res.point, [-10.0, 0.0])


if __name__ == "__main__":
    unittest.main()
