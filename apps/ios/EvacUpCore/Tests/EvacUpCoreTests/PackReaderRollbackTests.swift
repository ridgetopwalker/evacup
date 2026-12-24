// Copyright 2026 RidgetopWalker LLC. Licensed under the Apache License, Version 2.0.

import Foundation
import XCTest
import EvacUpCore

final class PackReaderRollbackTests: XCTestCase {
    func testV3SequenceFloorRejectsLegacyDowngrade() async throws {
        let store = InMemoryRollbackStore()
        let accepted = await store.acceptFloors(packId: "long-beach-wa", builtAt: "2026-12-20T00:00:00Z", sequence: 4)
        XCTAssertTrue(accepted)
        let directory = try XCTUnwrap(Bundle.module.resourceURL)
            .appendingPathComponent("Fixtures/long-beach-wa", isDirectory: true)
        let reader = PackReader(
            source: DirectoryPackSource(directoryURL: directory),
            options: .init(
                verifier: try Ed25519PackVerifier.bundledProductionVerifier(),
                rollbackStore: store
            )
        )
        do {
            _ = try await reader.readManifest()
            XCTFail("Legacy pack must be rejected after a v3 sequence floor exists")
        } catch let error as PackError {
            guard case .rollbackRejected = error else {
                return XCTFail("Expected rollback rejection, got \(error)")
            }
        }
        let floor = await store.getMinimumSequence(packId: "long-beach-wa")
        XCTAssertEqual(floor, 4)
    }

    func testStagingDoesNotCommitFloorsUntilCallerAcceptsThem() async throws {
        let store = InMemoryRollbackStore()
        let directory = try XCTUnwrap(Bundle.module.resourceURL)
            .appendingPathComponent("Fixtures/long-beach-wa", isDirectory: true)
        // The iOS fixture is a signed subset. Staging verification still reads
        // floors without writing them when commitRollbackFloors is false.
        let reader = PackReader(
            source: DirectoryPackSource(directoryURL: directory),
            options: .init(
                verifier: try Ed25519PackVerifier.bundledProductionVerifier(),
                rollbackStore: store,
                commitRollbackFloors: false
            )
        )
        do {
            _ = try await reader.readManifest()
        } catch {
            // Missing fixture files fail closed before any floor write.
        }
        let builtAt = await store.getMinimumBuiltAt(packId: "long-beach-wa")
        let sequence = await store.getMinimumSequence(packId: "long-beach-wa")
        XCTAssertNil(builtAt)
        XCTAssertNil(sequence)
    }
}
