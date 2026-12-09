"""Unit tests for v3 §9 candidate review checks and Amendment A1/A2 verdict rules."""

from __future__ import annotations

import math
import unittest

from evacup_prep.candidate_review import (
    CallableDemAccessor,
    GridDemAccessor,
    build_rejected_geocode_review,
    evaluate_candidate_review,
    extract_polygons_from_geojson,
    load_candidate_check_params,
    signed_distance_to_hz_edge,
)
from evacup_prep.osm_geocode import (
    EARTH_RADIUS_M,
    GeocodeResult,
    OsmDataset,
    OsmNode,
    OsmWay,
    to_local_xy_m,
)

# Synthetic square Hz polygon at equator [0.0..0.002] x [0.0..0.002]
# At lat=0, 1 deg = pi/180 * EARTH_RADIUS_M = 111195.07973463208 m; 0.001 deg = 111.19508 m
DEG_PER_M_EQ = 1.0 / ((math.pi / 180.0) * EARTH_RADIUS_M)

SYNTHETIC_SQUARE_HZ = extract_polygons_from_geojson(
    {
        "type": "FeatureCollection",
        "features": [
            {
                "type": "Feature",
                "id": "hz-sq",
                "properties": {"zoneSemantics": "modeled-inundation"},
                "geometry": {
                    "type": "Polygon",
                    "coordinates": [
                        [
                            [0.0, 0.0],
                            [0.002, 0.0],
                            [0.002, 0.002],
                            [0.0, 0.002],
                            [0.0, 0.0],
                        ]
                    ],
                },
            }
        ],
    }
)


def _clean_intersection_setup(lon: float, lat: float, *, uncertainty_m: float = 10.0):
    ds = OsmDataset(
        nodes={
            1: OsmNode(1, lon, lat),
            2: OsmNode(2, lon + 0.001, lat),
            3: OsmNode(3, lon, lat + 0.001),
        },
        ways={
            10: OsmWay(10, (1, 2), {"highway": "residential", "name": "Alpha Rd"}),
            11: OsmWay(11, (1, 3), {"highway": "residential", "name": "Beta Rd"}),
        },
    )
    geo = GeocodeResult(
        geocode_method="osm-intersection",
        point=[round(lon, 7), round(lat, 7)],
        extent=None,
        osm_ids=("n1", "w10", "w11"),
        uncertainty_m=uncertainty_m,
        matched_names=("Alpha Rd", "Beta Rd"),
        snapped_way_ids=(10, 11),
        snapped_node_id=1,
        snap_distance_m=0.0,
        matched_feature_ids=("w10", "w11"),
    )
    return ds, geo


class TestCandidateReview(unittest.TestCase):
    def test_outside_hazard_distance_and_edge_ambiguous_literal_numbers(self) -> None:
        # 50 m east of east edge (lon=0.002) at lat=0.001
        lon_out = 0.002 + 50.0 * DEG_PER_M_EQ
        inside, signed_d, edge_pt = signed_distance_to_hz_edge(lon_out, 0.001, SYNTHETIC_SQUARE_HZ)
        self.assertFalse(inside)
        self.assertAlmostEqual(signed_d or 0.0, 50.0, places=2)
        self.assertIsNotNone(edge_pt)
        self.assertAlmostEqual(edge_pt[0], 0.002, places=6)
        self.assertAlmostEqual(edge_pt[1], 0.001, places=6)

        # Clean pass case: outside by 50 m, flat DEM at 20 m -> verdict == "accept"
        ds, geo = _clean_intersection_setup(lon_out, 0.001, uncertainty_m=10.0)
        dem = CallableDemAccessor(lambda _x, _y: 20.0)
        review, inside_hz, prop = evaluate_candidate_review(
            geo, hz_l29_polygons=SYNTHETIC_SQUARE_HZ, dem=dem, osm_dataset=ds
        )
        self.assertFalse(inside_hz)
        self.assertIsNone(prop)
        self.assertEqual(review["verdict"], "accept")
        self.assertEqual(review["reasons"], [])
        self.assertEqual(review["checks"]["outsideHazard"]["l28"], "not-provided")
        self.assertAlmostEqual(review["checks"]["outsideHazard"]["signedDistanceToEdgeM"], 50.0, places=1)
        self.assertFalse(review["checks"]["outsideHazard"]["edgeAmbiguous"])
        self.assertEqual(review["checks"]["ves"], "not-applicable")
        self.assertEqual(review["checks"]["walkAccess"]["status"], "pending-graph")
        self.assertEqual(review["checks"]["capacity"]["perEvacueeFlag"], "pending-cells")

        # Edge ambiguous: 5 m outside edge (< uncertainty 10 m) -> edgeAmbiguous=True, verdict="doubtful"
        lon_amb = 0.002 + 5.0 * DEG_PER_M_EQ
        ds_amb, geo_amb = _clean_intersection_setup(lon_amb, 0.001, uncertainty_m=10.0)
        rev_amb, _, _ = evaluate_candidate_review(
            geo_amb, hz_l29_polygons=SYNTHETIC_SQUARE_HZ, dem=dem, osm_dataset=ds_amb
        )
        self.assertTrue(rev_amb["checks"]["outsideHazard"]["edgeAmbiguous"])
        self.assertAlmostEqual(rev_amb["checks"]["outsideHazard"]["signedDistanceToEdgeM"], 5.0, places=1)
        self.assertEqual(rev_amb["verdict"], "doubtful")

        # Optional L28 provided: point outside L29 (+50 m) but inside L28 sets insideModeledHazard=True
        l28_sq = extract_polygons_from_geojson(
            {
                "type": "FeatureCollection",
                "features": [
                    {
                        "type": "Feature",
                        "id": "hz-l28",
                        "geometry": {
                            "type": "Polygon",
                            "coordinates": [[[0.002, 0.0], [0.004, 0.0], [0.004, 0.002], [0.002, 0.002], [0.002, 0.0]]],
                        },
                        "properties": {},
                    }
                ],
            }
        )
        rev_l28, inside_l28_combined, _ = evaluate_candidate_review(
            geo,
            hz_l29_polygons=SYNTHETIC_SQUARE_HZ,
            hz_l28_polygons=l28_sq,
            dem=dem,
            osm_dataset=ds,
        )
        self.assertTrue(inside_l28_combined)
        self.assertFalse(rev_l28["checks"]["outsideHazard"]["insideL29"])
        self.assertTrue(rev_l28["checks"]["outsideHazard"]["l28"]["inside"])
        self.assertEqual(rev_l28["verdict"], "doubtful")

    def test_verdict_a1_inside_extent_never_rejected_but_unreachable_is_rejected(self) -> None:
        # 50 m INSIDE the square: signed distance = -50.0 m; accessible road -> verdict MUST be "doubtful", NOT "reject" (A1)
        lon_in = 0.002 - 50.0 * DEG_PER_M_EQ
        ds_in, geo_in = _clean_intersection_setup(lon_in, 0.001)
        dem = CallableDemAccessor(lambda _x, _y: 20.0)
        rev_in, inside_hz, _ = evaluate_candidate_review(
            geo_in, hz_l29_polygons=SYNTHETIC_SQUARE_HZ, dem=dem, osm_dataset=ds_in
        )
        self.assertTrue(inside_hz)
        self.assertTrue(rev_in["checks"]["outsideHazard"]["insideModeledHazard"])
        self.assertAlmostEqual(rev_in["checks"]["outsideHazard"]["signedDistanceToEdgeM"], -50.0, places=1)
        self.assertEqual(rev_in["verdict"], "doubtful")

        # Unreachable point: snapped way has access=no (no walk AND no vehicle) -> verdict == "reject" (A1)
        ds_unreach = OsmDataset(
            nodes={1: OsmNode(1, 0.005, 0.001), 2: OsmNode(2, 0.006, 0.001)},
            ways={10: OsmWay(10, (1, 2), {"highway": "residential", "access": "no"})},
        )
        geo_unreach = GeocodeResult(
            geocode_method="osm-intersection",
            point=[0.005, 0.001],
            extent=None,
            osm_ids=("n1", "w10"),
            uncertainty_m=10.0,
            matched_names=("Closed Rd",),
            snapped_way_ids=(10,),
            snapped_node_id=1,
            matched_feature_ids=("w10",),
        )
        rev_unreach, _, _ = evaluate_candidate_review(
            geo_unreach, hz_l29_polygons=SYNTHETIC_SQUARE_HZ, dem=dem, osm_dataset=ds_unreach
        )
        self.assertFalse(rev_unreach["checks"]["walkAccess"]["snappedWayAllowsFoot"])
        self.assertFalse(rev_unreach["checks"]["walkAccess"]["snappedWayAllowsVehicle"])
        self.assertEqual(rev_unreach["verdict"], "reject")

        # Not-geocoded entry -> verdict == "reject"
        rev_fail = build_rejected_geocode_review("zero matches")
        self.assertEqual(rev_fail["verdict"], "reject")

    def test_elevation_margin_below_15m_unknown_dem_and_proposal_node(self) -> None:
        lon_out = 0.002 + 50.0 * DEG_PER_M_EQ
        ds, geo = _clean_intersection_setup(lon_out, 0.001)

        # Below 15 m ASL -> flagged below15mASL=True, diffAboveHzEdgeM = 12.0 - 8.0 = 4.0
        dem_low = CallableDemAccessor(lambda x, _y: 8.0 if x <= 0.00201 else 12.0)
        rev_low, _, _ = evaluate_candidate_review(
            geo, hz_l29_polygons=SYNTHETIC_SQUARE_HZ, dem=dem_low, osm_dataset=ds
        )
        em = rev_low["checks"]["elevationMargin"]
        self.assertEqual(em["pointElevM"], 12.0)
        self.assertEqual(em["nearestHzEdgeElevM"], 8.0)
        self.assertEqual(em["diffAboveHzEdgeM"], 4.0)
        self.assertTrue(em["below15mASL"])
        self.assertEqual(rev_low["verdict"], "doubtful")

        # Unknown DEM (None / nodata) -> status="unknown", pointElevM=None (NEVER 0!), verdict="doubtful"
        dem_none = CallableDemAccessor(lambda _x, _y: None)
        rev_unk, _, _ = evaluate_candidate_review(
            geo, hz_l29_polygons=SYNTHETIC_SQUARE_HZ, dem=dem_none, osm_dataset=ds
        )
        em_unk = rev_unk["checks"]["elevationMargin"]
        self.assertEqual(em_unk["status"], "unknown")
        self.assertIsNone(em_unk["pointElevM"])
        self.assertIsNone(em_unk["below15mASL"])
        self.assertEqual(rev_unk["verdict"], "doubtful")

        # GridDemAccessor out-of-raster returns None (never 0)
        grid = GridDemAccessor(
            origin_lon=0.0,
            origin_lat_top=0.002,
            step_lon=0.001,
            step_lat=0.001,
            rows=((10.0, 20.0), (10.0, 20.0)),
        )
        self.assertIsNone(grid.sample(5.0, 5.0))
        self.assertAlmostEqual(grid.sample(0.001, 0.001) or 0.0, 15.0, places=4)

        # Way-extent half inside / half outside square + rubric §5.3 proposal-only highest out-of-extent node
        ds_ext = OsmDataset(
            nodes={
                1: OsmNode(1, 0.001, 0.001),  # inside square (elev 25, ignored by proposal because inside Hz)
                2: OsmNode(2, 0.002, 0.001),  # on boundary (inside)
                3: OsmNode(3, 0.0025, 0.001),  # outside (elev 18)
                4: OsmNode(4, 0.003, 0.001),  # outside (elev 22 -> highest out-of-extent!)
                5: OsmNode(5, 0.001, 0.002),
                6: OsmNode(6, 0.003, 0.002),
            },
            ways={
                10: OsmWay(10, (1, 2, 3, 4), {"highway": "residential", "name": "Test Dr"}),
                11: OsmWay(11, (1, 5), {"highway": "residential"}),
                12: OsmWay(12, (4, 6), {"highway": "residential"}),
            },
        )
        geo_ext = GeocodeResult(
            geocode_method="osm-way-extent",
            point=[0.002, 0.001],
            extent={"type": "LineString", "coordinates": [[0.001, 0.001], [0.002, 0.001], [0.0025, 0.001], [0.003, 0.001]]},
            osm_ids=("w10",),
            uncertainty_m=10.0,
            matched_names=("Test Dr",),
            snapped_way_ids=(10,),
            stretch_node_ids=(1, 2, 3, 4),
            stretch_way_ids=(10,),
            stretch_length_m=222.39,
        )
        elev_map = {0.001: 25.0, 0.002: 10.0, 0.0025: 18.0, 0.003: 22.0}
        dem_ext = CallableDemAccessor(lambda x, _y: elev_map.get(round(x, 4), 16.0))
        rev_ext, _, proposal = evaluate_candidate_review(
            geo_ext, hz_l29_polygons=SYNTHETIC_SQUARE_HZ, dem=dem_ext, osm_dataset=ds_ext
        )
        self.assertAlmostEqual(rev_ext["checks"]["outsideHazard"]["extentFractionOutsideHz"], 0.5, places=3)
        self.assertIsNotNone(proposal)
        self.assertTrue(proposal["proposalOnly"])
        self.assertTrue(proposal["needsV3Amendment"])
        self.assertEqual(proposal["nodeId"], "n4")
        self.assertEqual(proposal["point"], [0.003, 0.001])
        self.assertEqual(proposal["elevationM"], 22.0)

    def test_ground_hazards_slope_water_wetland_and_power_line(self) -> None:
        lon_out = 0.005
        lat_out = 0.001
        ds, geo = _clean_intersection_setup(lon_out, lat_out)

        # Tilted plane: 35% slope eastward -> literal maxSlopePct == 35.0, slopeFlag == True
        def _tilted(x: float, y: float) -> float:
            mx, _ = to_local_xy_m(x, y, lon_out, lat_out)
            return 20.0 + 0.35 * mx

        rev_slope, _, _ = evaluate_candidate_review(
            geo,
            hz_l29_polygons=SYNTHETIC_SQUARE_HZ,
            dem=CallableDemAccessor(_tilted),
            osm_dataset=ds,
        )
        gh = rev_slope["checks"]["groundHazards"]
        self.assertAlmostEqual(gh["maxSlopePct"], 35.0, places=1)
        self.assertTrue(gh["slopeFlag"])
        self.assertEqual(rev_slope["verdict"], "doubtful")

        # Water within 100 m (60 m away) and power=line within 15 m (10 m away)
        ds_haz = OsmDataset(
            nodes={
                1: OsmNode(1, lon_out, lat_out),
                2: OsmNode(2, lon_out + 0.001, lat_out),
                3: OsmNode(3, lon_out, lat_out + 0.001),
                40: OsmNode(40, lon_out, lat_out + 60.0 * DEG_PER_M_EQ, {"natural": "wetland"}),
                50: OsmNode(50, lon_out - 0.001, lat_out + 10.0 * DEG_PER_M_EQ),
                51: OsmNode(51, lon_out + 0.001, lat_out + 10.0 * DEG_PER_M_EQ),
            },
            ways={
                10: OsmWay(10, (1, 2), {"highway": "residential", "name": "Alpha Rd"}),
                11: OsmWay(11, (1, 3), {"highway": "residential", "name": "Beta Rd"}),
                60: OsmWay(60, (50, 51), {"power": "line"}),
            },
        )
        rev_haz, _, _ = evaluate_candidate_review(
            geo,
            hz_l29_polygons=SYNTHETIC_SQUARE_HZ,
            dem=CallableDemAccessor(lambda _x, _y: 20.0),
            osm_dataset=ds_haz,
        )
        gh2 = rev_haz["checks"]["groundHazards"]
        self.assertTrue(gh2["waterFlag"])
        self.assertEqual(gh2["nearbyWaterIds"], ["n40"])
        self.assertAlmostEqual(gh2["nearestWaterM"], 60.0, places=1)
        self.assertTrue(gh2["powerLineFlag"])
        self.assertEqual(gh2["nearbyPowerLineIds"], ["w60"])
        self.assertAlmostEqual(gh2["nearestPowerLineM"], 10.0, places=1)

    def test_access_rights_private_and_customers_and_motorway_foot(self) -> None:
        lon_out = 0.005
        lat_out = 0.001
        dem = CallableDemAccessor(lambda _x, _y: 20.0)

        # access=customers on parking feature -> flagged with "permission may be needed"
        ds_cust = OsmDataset(
            nodes={
                1: OsmNode(1, lon_out, lat_out),
                2: OsmNode(2, lon_out + 0.0005, lat_out),
                3: OsmNode(3, lon_out, lat_out + 0.0005),
                10: OsmNode(10, lon_out, lat_out),
                11: OsmNode(11, lon_out + 0.0002, lat_out),
                12: OsmNode(12, lon_out + 0.0002, lat_out + 0.0002),
                13: OsmNode(13, lon_out, lat_out + 0.0002),
            },
            ways={
                100: OsmWay(100, (10, 11, 12, 13, 10), {"amenity": "parking", "access": "customers"}),
                200: OsmWay(200, (1, 2), {"highway": "service"}),
                201: OsmWay(201, (1, 3), {"highway": "residential"}),
            },
        )
        geo_cust = GeocodeResult(
            geocode_method="osm-feature-centroid",
            point=[lon_out, lat_out],
            extent={
                "type": "MultiPolygon",
                "coordinates": [[[[lon_out, lat_out], [lon_out + 0.0002, lat_out], [lon_out + 0.0002, lat_out + 0.0002], [lon_out, lat_out + 0.0002], [lon_out, lat_out]]]],
            },
            osm_ids=("n1", "w100", "w200", "w201"),
            uncertainty_m=20.0,
            matched_names=("Lot",),
            snapped_way_ids=(200, 201),
            snapped_node_id=1,
            matched_feature_ids=("w100",),
            parking_area_m2=494.57,
        )
        rev_cust, _, _ = evaluate_candidate_review(
            geo_cust, hz_l29_polygons=SYNTHETIC_SQUARE_HZ, dem=dem, osm_dataset=ds_cust
        )
        ar = rev_cust["checks"]["accessRights"]
        self.assertTrue(ar["flag"])
        self.assertEqual(ar["flaggedFeatures"][0]["access"], "customers")
        self.assertIn("permission may be needed", ar["flaggedFeatures"][0]["note"])
        self.assertIn("permission of the owner", ar["brochureNote"])
        self.assertEqual(rev_cust["checks"]["capacity"]["areaM2"], 494.57)
        self.assertEqual(rev_cust["verdict"], "doubtful")

        # access=private on road -> flagged accessRights + snappedWayAllowsFoot=False, NOT rejected (vehicle access exists)
        ds_priv = OsmDataset(
            nodes={1: OsmNode(1, lon_out, lat_out), 2: OsmNode(2, lon_out + 0.001, lat_out)},
            ways={10: OsmWay(10, (1, 2), {"highway": "residential", "access": "private"})},
        )
        geo_priv = GeocodeResult(
            geocode_method="osm-intersection",
            point=[lon_out, lat_out],
            extent=None,
            osm_ids=("n1", "w10"),
            uncertainty_m=10.0,
            matched_names=("Private Ln",),
            snapped_way_ids=(10,),
            snapped_node_id=1,
            matched_feature_ids=("w10",),
        )
        rev_priv, _, _ = evaluate_candidate_review(
            geo_priv, hz_l29_polygons=SYNTHETIC_SQUARE_HZ, dem=dem, osm_dataset=ds_priv
        )
        self.assertFalse(rev_priv["checks"]["walkAccess"]["snappedWayAllowsFoot"])
        self.assertTrue(rev_priv["checks"]["accessRights"]["flag"])
        self.assertEqual(rev_priv["verdict"], "doubtful")

        # highway=motorway -> snappedWayAllowsFoot=False, vehicle=True -> doubtful
        ds_mw = OsmDataset(
            nodes={1: OsmNode(1, lon_out, lat_out), 2: OsmNode(2, lon_out + 0.001, lat_out)},
            ways={10: OsmWay(10, (1, 2), {"highway": "motorway"})},
        )
        rev_mw, _, _ = evaluate_candidate_review(
            geo_priv, hz_l29_polygons=SYNTHETIC_SQUARE_HZ, dem=dem, osm_dataset=ds_mw
        )
        self.assertFalse(rev_mw["checks"]["walkAccess"]["snappedWayAllowsFoot"])
        self.assertTrue(rev_mw["checks"]["walkAccess"]["snappedWayAllowsVehicle"])
        self.assertEqual(rev_mw["verdict"], "doubtful")

    def test_emergency_access_dead_end_and_parking_highway_count(self) -> None:
        lon_out = 0.005
        lat_out = 0.001
        dem = CallableDemAccessor(lambda _x, _y: 20.0)

        # Dead-end road extent: n1 connects to w20, n2 connects to NOTHING -> deadEnd=True, flagged
        ds_dead = OsmDataset(
            nodes={
                1: OsmNode(1, lon_out, lat_out),
                2: OsmNode(2, lon_out + 0.001, lat_out),
                3: OsmNode(3, lon_out, lat_out + 0.001),
            },
            ways={
                10: OsmWay(10, (1, 2), {"highway": "residential", "name": "Dead End St"}),
                20: OsmWay(20, (1, 3), {"highway": "secondary", "name": "Main Ave"}),
            },
        )
        geo_dead = GeocodeResult(
            geocode_method="osm-way-extent",
            point=[lon_out + 0.0005, lat_out],
            extent={"type": "LineString", "coordinates": [[lon_out, lat_out], [lon_out + 0.001, lat_out]]},
            osm_ids=("w10",),
            uncertainty_m=10.0,
            matched_names=("Dead End St",),
            snapped_way_ids=(10,),
            stretch_node_ids=(1, 2),
            stretch_way_ids=(10,),
            stretch_length_m=111.2,
        )
        rev_dead, _, _ = evaluate_candidate_review(
            geo_dead, hz_l29_polygons=SYNTHETIC_SQUARE_HZ, dem=dem, osm_dataset=ds_dead
        )
        ea_dead = rev_dead["checks"]["emergencyAccess"]
        self.assertTrue(ea_dead["gatheringOnRoadway"])
        self.assertTrue(ea_dead["deadEnd"])
        self.assertEqual(ea_dead["deadEndNodeIds"], ["n2"])
        self.assertEqual(ea_dead["status"], "flag")
        self.assertEqual(rev_dead["checks"]["capacity"]["roadLengthM"], 111.2)

        # Parking lot with only 1 highway within 30 m -> flagged; with 2 highways -> pass
        lot_extent = {
            "type": "MultiPolygon",
            "coordinates": [[[[lon_out, lat_out], [lon_out + 0.0002, lat_out], [lon_out + 0.0002, lat_out + 0.0002], [lon_out, lat_out + 0.0002], [lon_out, lat_out]]]],
        }
        ds_p1 = OsmDataset(
            nodes={
                1: OsmNode(1, lon_out, lat_out),
                2: OsmNode(2, lon_out - 0.0005, lat_out),
                10: OsmNode(10, lon_out, lat_out),
                11: OsmNode(11, lon_out + 0.0002, lat_out),
                12: OsmNode(12, lon_out + 0.0002, lat_out + 0.0002),
                13: OsmNode(13, lon_out, lat_out + 0.0002),
            },
            ways={
                100: OsmWay(100, (10, 11, 12, 13, 10), {"amenity": "parking"}),
                200: OsmWay(200, (1, 2), {"highway": "service"}),
            },
        )
        geo_p = GeocodeResult(
            geocode_method="osm-feature-centroid",
            point=[lon_out, lat_out],
            extent=lot_extent,
            osm_ids=("n1", "w100", "w200"),
            uncertainty_m=20.0,
            matched_names=("Lot",),
            snapped_way_ids=(200,),
            snapped_node_id=1,
            matched_feature_ids=("w100",),
            parking_area_m2=494.57,
        )
        rev_p1, _, _ = evaluate_candidate_review(
            geo_p, hz_l29_polygons=SYNTHETIC_SQUARE_HZ, dem=dem, osm_dataset=ds_p1
        )
        self.assertEqual(rev_p1["checks"]["emergencyAccess"]["distinctHighwayWaysWithin30m"], 1)
        self.assertEqual(rev_p1["checks"]["emergencyAccess"]["status"], "flag")

        # Add second distinct highway within 30 m -> pass
        ds_p2 = OsmDataset(
            nodes={**ds_p1.nodes, 3: OsmNode(3, lon_out, lat_out + 0.0005)},
            ways={**ds_p1.ways, 201: OsmWay(201, (1, 3), {"highway": "residential"})},
        )
        rev_p2, _, _ = evaluate_candidate_review(
            geo_p, hz_l29_polygons=SYNTHETIC_SQUARE_HZ, dem=dem, osm_dataset=ds_p2
        )
        self.assertEqual(rev_p2["checks"]["emergencyAccess"]["distinctHighwayWaysWithin30m"], 2)
        self.assertEqual(rev_p2["checks"]["emergencyAccess"]["status"], "pass")
        self.assertEqual(rev_p2["verdict"], "accept")

    def test_params_file_loads_and_all_marked_proposed(self) -> None:
        params = load_candidate_check_params()
        self.assertEqual(params.params_id, "candidate-checks.v1")
        self.assertEqual(params.below_asl_m, 15.0)
        self.assertEqual(params.max_slope_pct, 30.0)
        self.assertEqual(params.water_buffer_m, 100.0)
        self.assertEqual(params.power_line_buffer_m, 15.0)
        self.assertEqual(params.geocode.intersection_cluster_m, 25.0)
        self.assertEqual(params.geocode.parking_near_m, 60.0)
        self.assertEqual(params.geocode.snap_max_m, 30.0)

    def test_parking_lot_more_than_30m_from_road_not_rejected(self) -> None:
        lon_out = 0.006
        lat_out = 0.001
        dem = CallableDemAccessor(lambda _x, _y: 20.0)

        # Case 1: Parking lot centroid & perimeter > 30 m from nearest road (60 m away)
        # -> NOT rejected for no access; access is unknown -> verdict == "doubtful"
        lot_half = 10.0 * DEG_PER_M_EQ
        road_lon = lon_out + 70.0 * DEG_PER_M_EQ  # 60 m east of east lot edge, 70 m from centroid
        ds_far = OsmDataset(
            nodes={
                10: OsmNode(10, lon_out - lot_half, lat_out - lot_half),
                11: OsmNode(11, lon_out + lot_half, lat_out - lot_half),
                12: OsmNode(12, lon_out + lot_half, lat_out + lot_half),
                13: OsmNode(13, lon_out - lot_half, lat_out + lot_half),
                20: OsmNode(20, road_lon, lat_out - 0.001),
                21: OsmNode(21, road_lon, lat_out + 0.001),
            },
            ways={
                100: OsmWay(100, (10, 11, 12, 13, 10), {"amenity": "parking"}),
                200: OsmWay(200, (20, 21), {"highway": "residential", "name": "Distant Rd"}),
            },
        )
        geo_far = GeocodeResult(
            geocode_method="osm-feature-centroid",
            point=[round(lon_out, 7), round(lat_out, 7)],
            extent={
                "type": "MultiPolygon",
                "coordinates": [
                    [
                        [
                            [lon_out - lot_half, lat_out - lot_half],
                            [lon_out + lot_half, lat_out - lot_half],
                            [lon_out + lot_half, lat_out + lot_half],
                            [lon_out - lot_half, lat_out + lot_half],
                            [lon_out - lot_half, lat_out - lot_half],
                        ]
                    ]
                ],
            },
            osm_ids=("w100",),
            uncertainty_m=14.14,
            matched_names=("Surfside Golf Course",),
            snapped_way_ids=(),
            snapped_node_id=None,
            matched_feature_ids=("w100",),
            parking_area_m2=400.0,
            selected_parking_id="w100",
        )
        rev_far, inside_far, _ = evaluate_candidate_review(
            geo_far, hz_l29_polygons=SYNTHETIC_SQUARE_HZ, dem=dem, osm_dataset=ds_far
        )
        self.assertFalse(inside_far)
        self.assertEqual(rev_far["verdict"], "doubtful")
        self.assertNotEqual(rev_far["verdict"], "reject")
        self.assertEqual(rev_far["checks"]["walkAccess"]["accessSource"], "unknown")
        self.assertIsNone(rev_far["checks"]["walkAccess"]["snappedWayAllowsFoot"])
        self.assertIsNone(rev_far["checks"]["walkAccess"]["snappedWayAllowsVehicle"])
        self.assertFalse(any("no-walk-or-vehicle-access" in r for r in rev_far["reasons"]))
        self.assertTrue(any("walk-access-unknown" in r for r in rev_far["reasons"]))

        # Case 2: Large parking lot (100 m x 100 m): centroid is 50 m from perimeter (> 30 m snap),
        # so snapped_way_ids is empty, but a service driveway and a residential road touch its edges
        # -> evaluates extent-nearby ways, allows foot+vehicle, verdict == "accept" (NOT rejected!)
        big_half = 50.0 * DEG_PER_M_EQ
        ds_big = OsmDataset(
            nodes={
                10: OsmNode(10, lon_out - big_half, lat_out - big_half),
                11: OsmNode(11, lon_out + big_half, lat_out - big_half),
                12: OsmNode(12, lon_out + big_half, lat_out + big_half),
                13: OsmNode(13, lon_out - big_half, lat_out + big_half),
                20: OsmNode(20, lon_out + big_half, lat_out - 0.001),
                21: OsmNode(21, lon_out + big_half, lat_out + 0.001),
                22: OsmNode(22, lon_out - big_half, lat_out),
                23: OsmNode(23, lon_out - big_half - 0.0005, lat_out),
            },
            ways={
                100: OsmWay(100, (10, 11, 12, 13, 10), {"amenity": "parking"}),
                200: OsmWay(200, (20, 21), {"highway": "residential", "name": "Edge Rd"}),
                201: OsmWay(201, (22, 23), {"highway": "service", "service": "driveway"}),
            },
        )
        geo_big = GeocodeResult(
            geocode_method="osm-feature-centroid",
            point=[round(lon_out, 7), round(lat_out, 7)],
            extent={
                "type": "MultiPolygon",
                "coordinates": [
                    [
                        [
                            [lon_out - big_half, lat_out - big_half],
                            [lon_out + big_half, lat_out - big_half],
                            [lon_out + big_half, lat_out + big_half],
                            [lon_out - big_half, lat_out + big_half],
                            [lon_out - big_half, lat_out - big_half],
                        ]
                    ]
                ],
            },
            osm_ids=("w100",),
            uncertainty_m=70.71,
            matched_names=("Surfside Golf Course",),
            snapped_way_ids=(),
            snapped_node_id=None,
            matched_feature_ids=("w100",),
            parking_area_m2=10000.0,
            selected_parking_id="w100",
        )
        rev_big, _, _ = evaluate_candidate_review(
            geo_big, hz_l29_polygons=SYNTHETIC_SQUARE_HZ, dem=dem, osm_dataset=ds_big
        )
        self.assertEqual(rev_big["verdict"], "accept")
        self.assertEqual(rev_big["checks"]["walkAccess"]["accessSource"], "extent-nearby-way")
        self.assertEqual(rev_big["checks"]["walkAccess"]["accessWayIds"], ["w200", "w201"])
        self.assertTrue(rev_big["checks"]["walkAccess"]["snappedWayAllowsFoot"])
        self.assertTrue(rev_big["checks"]["walkAccess"]["snappedWayAllowsVehicle"])

        # Case 3: Isolated parking lot explicitly tagged access=no (no foot or vehicle allowed)
        # -> explicitly unreachable under Amendment A1 -> verdict == "reject"
        ds_closed_lot = OsmDataset(
            nodes=ds_far.nodes,
            ways={
                100: OsmWay(100, (10, 11, 12, 13, 10), {"amenity": "parking", "access": "no"}),
                200: ds_far.ways[200],
            },
        )
        rev_closed, _, _ = evaluate_candidate_review(
            geo_far, hz_l29_polygons=SYNTHETIC_SQUARE_HZ, dem=dem, osm_dataset=ds_closed_lot
        )
        self.assertEqual(rev_closed["checks"]["walkAccess"]["accessSource"], "feature-tags")
        self.assertFalse(rev_closed["checks"]["walkAccess"]["snappedWayAllowsFoot"])
        self.assertFalse(rev_closed["checks"]["walkAccess"]["snappedWayAllowsVehicle"])
        self.assertEqual(rev_closed["verdict"], "reject")

    def test_no_hazard_polygons_fail_closed_as_unknown_never_false(self) -> None:
        lon_out = 0.005
        lat_out = 0.001
        # signed_distance_to_hz_edge must return None (NOT False) when no polygons load
        inside, signed_d, edge_pt = signed_distance_to_hz_edge(lon_out, lat_out, [])
        self.assertIsNone(inside)
        self.assertIsNone(signed_d)
        self.assertIsNone(edge_pt)

        # Degenerate/empty polygon GeoJSON extracts 0 usable polygons
        self.assertEqual(
            extract_polygons_from_geojson(
                {"type": "Feature", "geometry": {"type": "Polygon", "coordinates": [[]]}, "properties": {}}
            ),
            [],
        )

        # evaluate_candidate_review with empty Hz polygons must fail closed:
        # insideModeledHazard is None (not False), status == "unknown", verdict == "doubtful" (not "accept")
        ds, geo = _clean_intersection_setup(lon_out, lat_out)
        dem = CallableDemAccessor(lambda _x, _y: 20.0)
        review, inside_hz, _ = evaluate_candidate_review(
            geo, hz_l29_polygons=[], dem=dem, osm_dataset=ds
        )
        self.assertIsNone(inside_hz)
        oh = review["checks"]["outsideHazard"]
        self.assertIsNone(oh["insideModeledHazard"])
        self.assertIsNone(oh["insideL29"])
        self.assertIsNone(oh["edgeAmbiguous"])
        self.assertIsNone(oh["signedDistanceToEdgeM"])
        self.assertEqual(oh["status"], "unknown")
        self.assertEqual(review["verdict"], "doubtful")
        self.assertNotEqual(review["verdict"], "accept")

        # Way-extent proposal node must also fail closed when no Hz polygons load
        ds_ext = OsmDataset(
            nodes={1: OsmNode(1, 0.005, 0.001), 2: OsmNode(2, 0.006, 0.001)},
            ways={10: OsmWay(10, (1, 2), {"highway": "residential", "name": "Test Dr"})},
        )
        geo_ext = GeocodeResult(
            geocode_method="osm-way-extent",
            point=[0.0055, 0.001],
            extent={"type": "LineString", "coordinates": [[0.005, 0.001], [0.006, 0.001]]},
            osm_ids=("w10",),
            uncertainty_m=10.0,
            matched_names=("Test Dr",),
            snapped_way_ids=(10,),
            stretch_node_ids=(1, 2),
            stretch_way_ids=(10,),
            stretch_length_m=111.2,
        )
        _, inside_ext, proposal_ext = evaluate_candidate_review(
            geo_ext, hz_l29_polygons=[], dem=dem, osm_dataset=ds_ext
        )
        self.assertIsNone(inside_ext)
        self.assertIsNotNone(proposal_ext)
        self.assertIsNone(proposal_ext["nodeId"])
        self.assertIn("unknown", proposal_ext["note"].lower())

    def test_empty_l29_with_nonempty_l28_still_fails_closed_as_unknown(self) -> None:
        lon_out = 0.005
        lat_out = 0.001
        ds, geo = _clean_intersection_setup(lon_out, lat_out)
        dem = CallableDemAccessor(lambda _x, _y: 20.0)
        review, inside_hz, _ = evaluate_candidate_review(
            geo,
            hz_l29_polygons=[],
            hz_l28_polygons=SYNTHETIC_SQUARE_HZ,
            dem=dem,
            osm_dataset=ds,
        )
        self.assertIsNone(inside_hz)
        oh = review["checks"]["outsideHazard"]
        self.assertIsNone(oh["insideModeledHazard"])
        self.assertIsNone(oh["insideL29"])
        self.assertEqual(oh["status"], "unknown")
        self.assertEqual(review["verdict"], "doubtful")

    def test_projected_coordinates_passed_in_memory_fail_closed_as_unknown(self) -> None:
        ds, geo = _clean_intersection_setup(0.005, 0.001)
        dem = CallableDemAccessor(lambda _x, _y: 20.0)
        projected_poly = [[(725000.0, 560000.0), (726000.0, 560000.0), (726000.0, 561000.0), (725000.0, 560000.0)]]
        review, inside_hz, _ = evaluate_candidate_review(
            geo,
            hz_l29_polygons=[projected_poly],
            dem=dem,
            osm_dataset=ds,
        )
        self.assertIsNone(inside_hz)
        oh = review["checks"]["outsideHazard"]
        self.assertIsNone(oh["insideModeledHazard"])
        self.assertEqual(oh["status"], "unknown")
        self.assertEqual(review["verdict"], "doubtful")


if __name__ == "__main__":
    unittest.main()
