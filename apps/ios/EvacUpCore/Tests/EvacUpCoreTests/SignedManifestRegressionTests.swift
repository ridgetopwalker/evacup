// Copyright 2026 RidgetopWalker LLC. Licensed under the Apache License, Version 2.0.

import Foundation
import XCTest
import EvacUpCore

final class SignedManifestRegressionTests: XCTestCase {
    func testLongBeachManifestWithURLsVerifiesWithProductionKey() async throws {
        let directory = try XCTUnwrap(Bundle.module.resourceURL)
            .appendingPathComponent("Fixtures/long-beach-wa", isDirectory: true)
        let reader = PackReader(
            source: DirectoryPackSource(directoryURL: directory),
            options: .init(verifier: try Ed25519PackVerifier.bundledProductionVerifier())
        )

        let manifest = try await reader.readManifest()
        XCTAssertEqual(manifest.signature?.keyId, "evacup-pack-b77d1125a099")
        XCTAssertTrue(manifest.sources.contains { $0.licenseUrl == "https://geo.wa.gov/" })
    }
}
