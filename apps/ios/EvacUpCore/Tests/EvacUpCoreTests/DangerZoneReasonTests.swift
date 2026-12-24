// Copyright 2026 RidgetopWalker LLC. Licensed under the Apache License, Version 2.0.

import Foundation
import XCTest
import EvacUpCore

final class DangerZoneReasonTests: XCTestCase {
    func testMenuAndDisplayText() {
        XCTAssertEqual(DangerZoneReason.placeholder, "Select a reason…")
        XCTAssertEqual(DangerZoneReason.allCases.map(\.label), ["Evacuation Structure", "Evacuation Berms", "Map Is Incorrect"])
        XCTAssertEqual(DangerZoneReason.displayText(nil), "")
        for reason in DangerZoneReason.allCases {
            XCTAssertEqual(DangerZoneReason.displayText(reason), "Reason: " + reason.label)
        }
    }

    func testStorageStringsAndCodable() throws {
        XCTAssertEqual(DangerZoneReason.allCases.map(\.rawValue), ["evacuation-structure", "evacuation-berms", "map-incorrect"])
        for reason in DangerZoneReason.allCases {
            let data = try JSONEncoder().encode(reason)
            XCTAssertEqual(try JSONDecoder().decode(DangerZoneReason.self, from: data), reason)
            let raw = try JSONDecoder().decode(String.self, from: data)
            XCTAssertEqual(DangerZoneReason.fromStorage(raw), reason)
        }
        XCTAssertNil(DangerZoneReason.fromStorage(nil))
        XCTAssertNil(DangerZoneReason.fromStorage("future-reason"))
    }
}
