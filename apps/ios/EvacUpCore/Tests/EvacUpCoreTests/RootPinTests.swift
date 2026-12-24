// Copyright 2026 RidgetopWalker LLC. Licensed under the Apache License, Version 2.0.

import Foundation
import XCTest
import EvacUpCore

final class RootPinTests: XCTestCase {
    func testMissingPinFailsClosed() {
        XCTAssertThrowsError(try RootPin.requireConfigured(nil)) { error in
            XCTAssertEqual((error as? TrustError)?.code, "root-unpinned")
        }
        XCTAssertThrowsError(try RootPin.requireConfigured("  ")) { error in
            XCTAssertEqual((error as? TrustError)?.code, "root-unpinned")
        }
    }

    func testPinMustMatchRootBytes() throws {
        let bytes = Data("{\"_type\":\"evacup-root\"}".utf8)
        let pin = PackCrypto.sha256Hex(bytes)
        try RootPin.assertPinned(bytes, pin: "sha256:\(pin)")
        XCTAssertThrowsError(try RootPin.assertPinned(bytes, pin: String(repeating: "0", count: 64))) { error in
            XCTAssertEqual((error as? TrustError)?.code, "root-pin")
        }
    }

    func testDiscoveryWalksThroughNinetyNineAndRejectsRootOneHundred() throws {
        let versions = try RootPin.discoverVersions { version in
            version <= 99 ? Data("root-\(version)".utf8) : nil
        }
        XCTAssertEqual(versions, Array(1...99))
        XCTAssertThrowsError(try RootPin.discoverVersions { version in
            version <= 100 ? Data("root-\(version)".utf8) : nil
        }) { error in
            XCTAssertEqual((error as? TrustError)?.code, "root-truncated")
        }
    }
}
