// Copyright 2026 RidgetopWalker LLC. Licensed under the Apache License, Version 2.0.

import XCTest
import EvacUpCore

final class PointsOrderTests: XCTestCase {
    private let points = [
        SafePoint(id: "b", name: "Beta", kind: .assemblyArea, coordinates: LngLat(-124, 46.55)),
        SafePoint(id: "south", name: "South", kind: .custom, coordinates: LngLat(-124, 46.30)),
        SafePoint(id: "a1", name: "alpha", kind: .custom, coordinates: LngLat(-124, 46.55)),
        SafePoint(id: "mid", name: "Middle", kind: .assemblyArea, coordinates: LngLat(-124, 46.40)),
        SafePoint(id: "a2", name: "Alpha", kind: .assemblyArea, coordinates: LngLat(-124.2, 46.55))
    ]

    func testNearestFirstPreservesEqualDistances() {
        let sorted = PointsOrder.sort(points, from: LngLat(-124, 46.31))
        XCTAssertEqual(sorted.map(\.id), ["south", "mid", "b", "a1", "a2"])
    }

    func testNoFixUsesLatitudeThenCaseInsensitiveNameThenInputOrder() {
        XCTAssertEqual(PointsOrder.sort(points, from: nil).map(\.id), ["a1", "a2", "b", "mid", "south"])
    }

    func testTownOriginDoesNotChangeNoFixDisplayOrder() {
        let town = LngLat(-124, 46.31)
        let displayed = PointsOrder.sort(points, from: nil)
        XCTAssertEqual(displayed.map(\.id), ["a1", "a2", "b", "mid", "south"])
        XCTAssertEqual(NearestPoint.nearestOfficial(points, to: town) { _ in false }?.id, "mid")
        XCTAssertEqual(NearestPoint.nearestOfficial(displayed, to: nil) { _ in false }?.id, "a2")
        XCTAssertEqual(NearestPoint.nearestOfficial(displayed, to: nil) { $0.id == "a2" }?.id, "b")
        XCTAssertEqual(NearestPoint.nearestOfficial(points, to: town) { $0.id == "mid" }?.id, "b")
        XCTAssertNil(NearestPoint.nearestOfficial(points, to: town) { _ in true })
    }

    func testUnnamedPointsUseIDForDisplayAndInputOrderForDistanceTies() {
        let town = LngLat(-124, 46.31)
        let unnamed = ["Z", "a", "A"].map { SafePoint(id: $0, kind: .assemblyArea, coordinates: town) }
        XCTAssertEqual(PointsOrder.sort(unnamed, from: nil).map(\.id), ["a", "A", "Z"])
        XCTAssertEqual(NearestPoint.nearestOfficial(unnamed, to: town) { _ in false }?.id, "Z")
    }
}
