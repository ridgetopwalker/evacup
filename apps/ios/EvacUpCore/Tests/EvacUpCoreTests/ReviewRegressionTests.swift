// Copyright 2026 RidgetopWalker LLC. Licensed under the Apache License, Version 2.0.

import Foundation
import XCTest
import Crypto
@testable import EvacUpCore

final class ReviewRegressionTests: XCTestCase {
    private static var fixturesURL: URL {
        URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .appendingPathComponent("fixtures")
    }

    func testHybridVerifierImportsSwiftCryptoAndRejectsDuplicateKeyIds() throws {
        let data = try Data(contentsOf: Self.fixturesURL.appendingPathComponent("vectors/pack-manifest-v3.v1.json"))
        let root = try JSONSerialization.jsonObject(with: data) as! [String: Any]
        let trusted = root["trustedKey"] as! [String: Any]
        let key = TrustedHybridKey(
            keyId: trusted["keyId"] as! String,
            keys: (trusted["keys"] as! [[String: String]]).map {
                TrustedAlgorithmKey(alg: $0["alg"]!, publicKey: $0["publicKey"]!)
            }
        )
        let valid = (root["cases"] as! [[String: Any]]).first { $0["id"] as! String == "v3-hybrid-valid" }!
        let manifestData = try JSONSerialization.data(withJSONObject: (valid["input"] as! [String: Any])["manifest"]!)
        let manifest = try JSONDecoder().decode(PackManifest.self, from: manifestData)
        let payload = PackCrypto.signaturePayload(for: manifest)
        XCTAssertTrue(HybridPackVerifier(trustedKeys: [key]).verify(payload: payload, manifest: manifest))
        XCTAssertFalse(HybridPackVerifier(trustedKeys: [key, key]).verify(payload: payload, manifest: manifest))
        XCTAssertTrue(CryptoMlDsa65Verifier().verify(
            publicKey: Data(base64Encoded: key.keys.first { $0.alg == "ML-DSA-65" }!.publicKey)!,
            payload: payload,
            signature: Data(base64Encoded: manifest.signatures!.first { $0.alg == "ML-DSA-65" }!.value)!
        ))
    }

    func testCatalogBindingsAndManifestHashes() throws {
        let directory = Data("directory-bytes".utf8)
        let revocations = Data("revocation-bytes".utf8)
        let catalog: [String: Any] = [
            "directory": [
                "version": 1,
                "sha256": PackCrypto.sha256Hex(directory),
                "bytes": directory.count
            ],
            "revocations": [
                "version": 2,
                "sha256": PackCrypto.sha256Hex(revocations),
                "bytes": revocations.count
            ]
        ]
        let verifier = TrustVerifier()
        try verifier.assertCatalogBindings(
            catalog: catalog,
            directoryBytes: directory,
            directoryVersion: 1,
            revocationBytes: revocations,
            revocationVersion: 2
        )
        XCTAssertThrowsError(
            try verifier.assertCatalogBindings(
                catalog: catalog,
                directoryBytes: Data("tampered".utf8),
                directoryVersion: 1,
                revocationBytes: revocations,
                revocationVersion: 2
            )
        ) { error in
            XCTAssertEqual((error as? TrustError)?.code, "catalog-directory")
        }
        let manifest = Data("manifest-bytes".utf8)
        let area: [String: Any] = [
            "manifest": ["sha256": PackCrypto.sha256Hex(manifest), "bytes": manifest.count]
        ]
        try verifier.assertCatalogManifest(area, manifestBytes: manifest)
        XCTAssertThrowsError(try verifier.assertCatalogManifest(area, manifestBytes: Data("other".utf8))) { error in
            XCTAssertEqual((error as? TrustError)?.code, "catalog-manifest")
        }
    }

    func testOverlayForwardsFipsAndRejectsDuplicatePointIds() throws {
        var overlay = try overlayValid()
        let now = try trustNow()
        let verifier = TrustVerifier()
        _ = try verifier.verifyOverlay(overlay, now: now)

        var directory = overlay["directory"] as! [String: Any]
        var publishers = directory["publishers"] as! [[String: Any]]
        var scopes = publishers[0]["scopes"] as! [[String: Any]]
        scopes.append(["type": "fips", "codes": ["53049"]])
        publishers[0]["scopes"] = scopes
        directory["publishers"] = publishers
        overlay["directory"] = directory
        XCTAssertThrowsError(try verifier.verifyOverlay(overlay, now: now)) { error in
            XCTAssertEqual((error as? TrustError)?.code, "out-of-scope")
        }
        overlay["fips"] = ["53049"]
        _ = try verifier.verifyOverlay(overlay, now: now)

        overlay["basePoints"] = [
            ["id": "safe-1", "coordinates": [-124.05, 46.35]],
            ["id": "safe-1", "coordinates": [-124.05, 46.35]]
        ]
        XCTAssertThrowsError(try verifier.verifyOverlay(overlay, now: now)) { error in
            XCTAssertEqual((error as? TrustError)?.code, "overlay-invalid")
        }
    }

    func testRevokedChecksEveryMatchingKeyId() throws {
        var overlay = try overlayValid()
        var revocations = overlay["revocations"] as! [String: Any]
        revocations["revoked"] = [
            [
                "keyId": "pcem-2027-a",
                "revokedAt": "2027-04-01T00:00:00Z",
                "reason": "later",
                "invalidatesSignedAfter": "2028-01-01T00:00:00Z"
            ],
            [
                "keyId": "pcem-2027-a",
                "revokedAt": "2027-02-01T00:00:00Z",
                "reason": "now"
            ]
        ]
        overlay["revocations"] = revocations
        XCTAssertThrowsError(try TrustVerifier().verifyOverlay(overlay, now: try trustNow())) { error in
            XCTAssertEqual((error as? TrustError)?.code, "overlay-revoked")
        }
    }

    func testLineageFloorRejectsLegacyDowngrade() async throws {
        let store = InMemoryRollbackStore()
        let accepted = await store.acceptFloors(packId: "wa-7f4c2b8a91e0", builtAt: "2026-12-20T00:00:00Z", sequence: 4)
        XCTAssertTrue(accepted)
        let directory = try XCTUnwrap(Bundle.module.resourceURL)
            .appendingPathComponent("Fixtures/long-beach-wa", isDirectory: true)
        let reader = PackReader(
            source: DirectoryPackSource(directoryURL: directory),
            options: .init(
                verifier: try Ed25519PackVerifier.bundledProductionVerifier(),
                rollbackStore: store,
                rollbackIds: PackRollbackFloors.ids(
                    packId: "long-beach-wa", areaId: "wa-7f4c2b8a91e0", lineage: "long-beach-wa"
                )
            )
        )
        do {
            _ = try await reader.readManifest()
            XCTFail("Legacy pack must be rejected after a v3 sequence floor exists on the areaId")
        } catch let error as PackError {
            guard case .rollbackRejected = error else {
                return XCTFail("Expected rollback rejection, got \(error)")
            }
        }
    }

    func testUnpinnedRootIsNotAMirrorIntegrityFailure() {
        XCTAssertFalse(
            PackIntegrity.isMirrorIntegrityFailure(
                TrustError(code: "root-unpinned", message: "Production v3 ingestion requires a pinned root fingerprint")
            )
        )
        XCTAssertTrue(
            PackIntegrity.isMirrorIntegrityFailure(
                TrustError(code: "root-pin", message: "Root pin does not match root/1.json")
            )
        )
    }

    private func overlayValid() throws -> [String: Any] {
        let data = try Data(contentsOf: Self.fixturesURL.appendingPathComponent("vectors/trust.v1.json"))
        let root = try JSONSerialization.jsonObject(with: data) as! [String: Any]
        let entry = (root["cases"] as! [[String: Any]]).first { $0["id"] as! String == "overlay-valid" }!
        return entry["input"] as! [String: Any]
    }

    private func trustNow() throws -> String {
        let data = try Data(contentsOf: Self.fixturesURL.appendingPathComponent("vectors/trust.v1.json"))
        let root = try JSONSerialization.jsonObject(with: data) as! [String: Any]
        return root["now"] as! String
    }
}
