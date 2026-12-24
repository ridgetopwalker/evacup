// Copyright 2026 RidgetopWalker LLC. Licensed under the Apache License, Version 2.0.

import Foundation
import XCTest
import EvacUpCore

final class OfficialPointHazardTests: XCTestCase {
    private func square(_ x: Double, _ y: Double, _ size: Double) -> LinearRing {
        [LngLat(x, y), LngLat(x + size, y), LngLat(x + size, y + size), LngLat(x, y + size), LngLat(x, y)]
    }

    private func zone(_ geometry: AreaGeometry) -> HazardZone {
        HazardZone(id: "test", hazard: .tsunami, sourceId: "test", geometry: geometry)
    }

    func testInclusiveBorder() throws {
        XCTAssertEqual(OfficialPointHazard.borderToleranceM, 10)
        let zones = ZoneSet(zones: [zone(.polygon([square(0, 0, 1)]))])
        let index = HazardIndex(zones: zones)
        XCTAssertFalse(index.isEmpty)
        func check(_ metres: Double) -> OfficialPointHazard.Check {
            let point = LngLat(0.5, metres / 110_946)
            let result = index.classify(point)
            XCTAssertEqual(result, OfficialPointHazard.classify(point, zones: zones))
            XCTAssertEqual(index.classify(point, toleranceM: 5),
                           OfficialPointHazard.classify(point, zones: zones, toleranceM: 5))
            return result
        }
        XCTAssertEqual(check(-1).placement, .safe)
        XCTAssertFalse(check(-1).insideHazard)
        XCTAssertNil(check(-1).boundaryDistanceM)
        XCTAssertEqual(check(0).placement, .border)
        XCTAssertEqual(check(7).placement, .border)
        XCTAssertEqual(check(10).placement, .border)
        XCTAssertTrue(check(10).insideHazard)
        XCTAssertEqual(try XCTUnwrap(check(10).boundaryDistanceM), 10, accuracy: 1e-8)
        XCTAssertEqual(check(10.5).placement, .danger)
        XCTAssertEqual(check(400).placement, .danger)
    }

    func testUnknownKeepsAllPoints() {
        let points = ["b", "a"].map { SafePoint(id: $0, kind: .assemblyArea, coordinates: LngLat(0.5, 0.5)) }
        let outside = HazardZone(id: "outside", hazard: .tsunami, sourceId: "test", outsideHazard: true,
                                 geometry: .polygon([square(0, 0, 1)]))
        let inputs: [ZoneSet?] = [nil, ZoneSet(zones: []), ZoneSet(zones: [outside])]
        for zones in inputs {
            let check = OfficialPointHazard.classify(points[0].coordinates, zones: zones)
            let index = HazardIndex(zones: zones)
            XCTAssertTrue(index.isEmpty)
            XCTAssertEqual(index.classify(points[0].coordinates), check)
            XCTAssertEqual(check.placement, .unknown)
            XCTAssertFalse(check.insideHazard)
            XCTAssertNil(check.boundaryDistanceM)
            XCTAssertEqual(OfficialPointHazard.autoAddedOfficialPoints(points, zones: zones), points)
        }
    }

    func testOverlapSeamIsNotSafeGround() throws {
        let zones = ZoneSet(zones: [zone(.polygon([square(0, 0, 1)])), zone(.polygon([square(0.5, 0, 1)]))])
        let point = LngLat(0.5 + 5 / (111_319.49 * cos(0.5 * Double.pi / 180)), 0.5)
        let check = OfficialPointHazard.classify(point, zones: zones)
        XCTAssertEqual(HazardIndex(zones: zones).classify(point), check)
        XCTAssertEqual(check.placement, .danger)
        XCTAssertGreaterThan(try XCTUnwrap(check.boundaryDistanceM), 1000)
    }

    func testHoleFacesSafeGround() {
        let parts = [[square(2, 2, 1)], [square(0, 0, 1), square(0.25, 0.25, 0.5)]]
        let zones = ZoneSet(zones: [zone(.multiPolygon(parts))])
        XCTAssertEqual(OfficialPointHazard.classify(LngLat(0.5, 0.5), zones: zones).placement, .safe)
        XCTAssertTrue(OfficialPointHazard.isBorderPoint(LngLat(0.5, 0.25 - 5.0 / 110_946), zones: zones))
    }

    private func fixture(_ name: String) throws -> Data {
        let url = try XCTUnwrap(Bundle.module.resourceURL).appendingPathComponent("Fixtures/long-beach-wa/" + name)
        return try Data(contentsOf: url)
    }

    func testLongBeachKeepsAllExceptUStreetInPackOrder() throws {
        struct Wrapper: Decodable { let safePoints: [SafePoint] }
        let zones = try JSONDecoder().decode(ZoneSet.self, from: fixture("zones.json"))
        let points = try JSONDecoder().decode(Wrapper.self, from: fixture("safe-points.json")).safePoints
        XCTAssertEqual(points.count, 11)
        let checks = Dictionary(uniqueKeysWithValues: points.map {
            ($0.displayName, OfficialPointHazard.classify($0.coordinates, zones: zones))
        })
        let index = HazardIndex(zones: zones)
        for point in points {
            XCTAssertEqual(index.classify(point.coordinates), checks[point.displayName], point.displayName)
        }
        for name in ["Long Beach Assembly Area", "North Head Rd #2", "Willapa Wildlife Refuge HQ",
                     "School Hill", "North Head Rd #3", "North Head Rd #1", "China Hill"] {
            XCTAssertEqual(checks[name]?.placement, .safe, name)
        }
        for name in ["Surfside Inn and Golf Course parking areas", "Douglas Drive", "Oysterville Road and Stackpole Road"] {
            XCTAssertEqual(checks[name]?.placement, .border, name)
        }
        let excluded = "U Street south of Bay Avenue"
        XCTAssertEqual(checks[excluded]?.placement, .danger)
        XCTAssertGreaterThan(try XCTUnwrap(checks[excluded]?.boundaryDistanceM), 400)
        let kept = OfficialPointHazard.autoAddedOfficialPoints(points, zones: zones)
        XCTAssertEqual(kept.count, 10)
        XCTAssertEqual(kept, points.filter { $0.name != excluded })
    }

    func testLongBeachCustomCoordinates() throws {
        let zones = try JSONDecoder().decode(ZoneSet.self, from: fixture("zones.json"))
        for point in [LngLat(-124.032892, 46.538917), LngLat(-124.054232, 46.530759)] {
            XCTAssertTrue(OfficialPointHazard.isBorderPoint(point, zones: zones))
            XCTAssertFalse(OfficialPointHazard.isDeepInsideDangerZone(point, zones: zones))
        }
        XCTAssertTrue(OfficialPointHazard.isDeepInsideDangerZone(LngLat(-124.044574, 46.47903), zones: zones))
        XCTAssertEqual(OfficialPointHazard.classify(LngLat(-124.038983, 46.311321), zones: zones).placement, .safe)
    }
}
