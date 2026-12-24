// Copyright 2026 RidgetopWalker LLC. Licensed under the Apache License, Version 2.0.

import Foundation
import XCTest
import EvacUpCore

final class PackIdentityTests: XCTestCase {
    func testPreUpgradeLongBeachDirectoryWithoutSidecarRemainsReadable() async throws {
        let packDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("wa-7f4c2b8a91e0-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: packDir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: packDir) }

        let fixture = try XCTUnwrap(Bundle.module.resourceURL)
            .appendingPathComponent("Fixtures/long-beach-wa", isDirectory: true)
        for name in ["manifest.json", "zones.json", "safe-points.json"] {
            try FileManager.default.copyItem(
                at: fixture.appendingPathComponent(name),
                to: packDir.appendingPathComponent(name)
            )
        }
        XCTAssertFalse(FileManager.default.fileExists(atPath: packDir.appendingPathComponent("pack-id.txt").path))

        let reader = PackReader(
            source: DirectoryPackSource(directoryURL: packDir),
            options: .init(verifier: try Ed25519PackVerifier.bundledProductionVerifier())
        )
        let manifest = try await reader.readManifest()
        XCTAssertEqual(manifest.packId, "long-beach-wa")
        XCTAssertEqual(manifest.schemaVersion, 2)
        XCTAssertTrue(
            PackIdentity.storedMatches(
                areaId: "wa-7f4c2b8a91e0",
                manifestPackId: manifest.packId,
                sidecarPackId: nil
            )
        )
        XCTAssertTrue(
            PackIdentity.matchesRequested(
                manifestPackId: manifest.packId, areaId: "wa-7f4c2b8a91e0", lineage: "long-beach-wa"
            )
        )
    }

    func testStoredIdentityRejectsUnrelatedPackWithoutSidecar() {
        XCTAssertFalse(
            PackIdentity.storedMatches(
                areaId: "wa-7f4c2b8a91e0", manifestPackId: "or-other-pack", sidecarPackId: nil
            )
        )
        XCTAssertFalse(
            PackIdentity.storedMatches(
                areaId: "or-aaaaaaaaaaaa", manifestPackId: "long-beach-wa", sidecarPackId: nil
            )
        )
    }
}
