// Copyright 2026 RidgetopWalker LLC. Licensed under the Apache License, Version 2.0.
//
// Unit tests for Ed25519 manifest signature verification, SHA-256 tamper detection,
// rollback floor protection, and live RouteProgressTracker hysteresis / arrival latching.

import XCTest
#if canImport(CryptoKit)
import CryptoKit
#else
import Crypto
#endif
@testable import EvacUpCore

final class PackAndProgressTests: XCTestCase {
    private actor MemoryPackSource: PackSource {
        private var files: [String: Data]
        init(_ files: [String: Data]) { self.files = files }
        func getBytes(path: String) async throws -> Data {
            guard let data = files[path] else {
                throw PackError.fileVerificationFailed(path: path, reason: .unreadable)
            }
            return data
        }
    }

    func testEd25519ManifestSignatureAndTamperDetection() async throws {
        // Generate an ephemeral Ed25519 key pair in memory for this test only.
        let privateKey = Curve25519.Signing.PrivateKey()
        let keyId = "test-key-1"
        let verifier = try Ed25519PackVerifier(rawPublicKeys: [keyId: privateKey.publicKey.rawRepresentation])

        let zonesBytes = Data(#"{"zones":[]}"#.utf8)
        let zonesHash = PackCrypto.sha256Hex(zonesBytes)

        let unsignedManifest = PackManifest(
            schemaVersion: 1,
            packId: "test-pack",
            region: "Test Coast, OR",
            builtAt: "2026-12-20T12:00:00Z",
            sources: [
                PackDatasetSource(
                    id: "src-1", dataset: "Test", version: "1", license: "CC0", attribution: "Test",
                    retrievedAt: nil, licenseUrl: nil, offer: nil, databaseType: nil, disclaimer: nil,
                    disclaimerKey: nil, assemblyLimitsKey: nil, assemblyLimitsKeys: nil,
                    disclaimerSet: nil, attributionKey: nil, zoneSemantics: nil, zoneSemanticsKey: nil, input: nil
                )
            ],
            files: [
                PackFileEntry(
                    path: "zones.json", sha256: zonesHash, bytes: zonesBytes.count,
                    fileClass: nil, sourceId: nil, license: nil, attribution: nil, licenseUrl: nil,
                    offer: nil, databaseType: nil, disclaimer: nil, disclaimerKey: nil,
                    assemblyLimitsKey: nil, assemblyLimitsKeys: nil, landcoverDetected: nil
                )
            ],
            safetyInventory: nil, areaNames: nil, packVersion: nil, bounds: nil,
            distribution: nil, license: nil, attribution: nil,
            signature: PackSignature(algorithm: "Ed25519", keyId: keyId, value: "")
        )

        let payload = PackCrypto.signaturePayload(for: unsignedManifest)
        let sigData = try privateKey.signature(for: payload)
        let signedManifest = PackManifest(
            schemaVersion: unsignedManifest.schemaVersion,
            packId: unsignedManifest.packId,
            region: unsignedManifest.region,
            builtAt: unsignedManifest.builtAt,
            sources: unsignedManifest.sources,
            files: unsignedManifest.files,
            safetyInventory: nil, areaNames: nil, packVersion: nil, bounds: nil,
            distribution: nil, license: nil, attribution: nil,
            signature: PackSignature(algorithm: "Ed25519", keyId: keyId, value: sigData.base64EncodedString())
        )
        let manifestBytes = try JSONEncoder().encode(signedManifest)

        // 1. Valid signed pack passes signature, file SHA-256, and records rollback floor.
        let rollbackStore = InMemoryRollbackStore()
        let goodSource = MemoryPackSource(["manifest.json": manifestBytes, "zones.json": zonesBytes])
        let reader = PackReader(
            source: goodSource,
            options: PackReaderOptions(verifier: verifier, allowUnsigned: false, rollbackStore: rollbackStore)
        )
        let loadedZones = try await reader.loadZones()
        XCTAssertTrue(loadedZones.zones.isEmpty)
        let floor = await rollbackStore.getMinimumBuiltAt(packId: "test-pack")
        XCTAssertEqual(floor, "2026-12-20T12:00:00Z")

        // 2. Tampered zones.json fails closed with hash-mismatch.
        let tamperedBytes = Data(#"{"zones":  }"#.utf8) // different content, exact same length (12 bytes)
        let tamperedSource = MemoryPackSource(["manifest.json": manifestBytes, "zones.json": tamperedBytes])
        let tamperedReader = PackReader(source: tamperedSource, options: PackReaderOptions(verifier: verifier))
        do {
            _ = try await tamperedReader.loadZones()
            XCTFail("Expected tampered zones.json to throw")
        } catch let error as PackError {
            XCTAssertEqual(error, .fileVerificationFailed(path: "zones.json", reason: .hashMismatch))
        }
    }

    func testRouteProgressTrackerOffRouteAndLatchedArrival() throws {
        let route = ComputedRoute(
            targetSafePointId: "sp-1",
            pathNodeIds: ["n1", "n2"],
            coordinates: [LngLat(-124.0, 46.0), LngLat(-124.0, 46.001)],
            distanceM: 111.19,
            etaSeconds: 100,
            snapDistanceM: 0,
            steps: [
                RouteStep(maneuver: .start, coordinates: LngLat(-124.0, 46.0), coordinateIndex: 0, distanceM: 111.19, instruction: "Follow the route."),
                RouteStep(maneuver: .arrive, coordinates: LngLat(-124.0, 46.001), coordinateIndex: 1, distanceM: 0, instruction: "Arrive at the evacuation point.")
            ]
        )
        let tracker = try RouteProgressTracker(route: route)

        // Three fixes 50m east with 5m accuracy trigger off-route (> 30m + 5m).
        var snap = try tracker.update(fix: NavigationFix(lat: 46.0005, lon: -123.9993, accuracyM: 5))
        XCTAssertFalse(snap.offRoute)
        snap = try tracker.update(fix: NavigationFix(lat: 46.0005, lon: -123.9993, accuracyM: 5))
        XCTAssertFalse(snap.offRoute)
        snap = try tracker.update(fix: NavigationFix(lat: 46.0005, lon: -123.9993, accuracyM: 5))
        XCTAssertTrue(snap.offRoute)

        // Reaching destination within arrival radius latches arrived = true and clears offRoute.
        snap = try tracker.update(fix: NavigationFix(lat: 46.001, lon: -124.0, accuracyM: 5))
        XCTAssertTrue(snap.arrived)
        XCTAssertFalse(snap.offRoute)
        XCTAssertEqual(snap.distanceRemainingM, 0, accuracy: 1e-6)

        // Moving away after arrival stays latched as arrived.
        snap = try tracker.update(fix: NavigationFix(lat: 46.0, lon: -124.0, accuracyM: 5))
        XCTAssertTrue(snap.arrived)
    }
}
