// Copyright 2026 RidgetopWalker LLC. Licensed under the Apache License, Version 2.0.

import Foundation
import XCTest
import EvacUpCore

/// Joy Lane (OSM way 6083286), Nahcotta, Pacific County, WA.
///
/// Why: Sean reported (Dec 21, 2026) that the in-zone double-check fired for a point on the north
/// end of Joy Lane. The lane lies inside a safe island (an interior ring) of the local Cascadia
/// zone, about 60 m from the nearest hazard edge at its north end, so the zone data says outside.
final class JoyLaneZoneTests: XCTestCase {
    private let joyLane: [LngLat] = [
        LngLat(lng: -124.0281997, lat: 46.5162073), // north end
        LngLat(lng: -124.0280918, lat: 46.5161775),
        LngLat(lng: -124.0280106, lat: 46.5161194),
        LngLat(lng: -124.0279028, lat: 46.5159699),
        LngLat(lng: -124.027845, lat: 46.5158478),
        LngLat(lng: -124.0278033, lat: 46.5156511),
        LngLat(lng: -124.0277454, lat: 46.5151854),
        LngLat(lng: -124.0277232, lat: 46.5147583),
        LngLat(lng: -124.0277219, lat: 46.5143318),
        LngLat(lng: -124.0277493, lat: 46.514216),
    ]

    private func zones() throws -> ZoneSet {
        let url = try XCTUnwrap(Bundle.module.resourceURL)
            .appendingPathComponent("Fixtures/long-beach-wa/zones.json")
        return try JSONDecoder().decode(ZoneSet.self, from: Data(contentsOf: url))
    }

    /// Same rule the custom-point flow uses: inside any tsunami hazard polygon (holes excluded).
    private func insideHazard(_ point: LngLat, _ zones: ZoneSet) -> Bool {
        zones.zones.contains { $0.hazard == .tsunami && $0.outsideHazard != true && GeoMath.pointInPolygon(point, $0.geometry) }
    }

    func testJoyLaneIsOutsideTheHazardZones() throws {
        let z = try zones()
        for p in joyLane {
            XCTAssertFalse(insideHazard(p, z), "\(p) should be outside")
        }
    }

    func testSpotWestOfJoyLaneNorthEndIsInside() throws {
        let north = joyLane[0]
        let west = LngLat(lng: north.lng - 120 / (111_320 * cos(46.516 * .pi / 180)), lat: north.lat)
        XCTAssertTrue(insideHazard(west, try zones()))
    }
}
