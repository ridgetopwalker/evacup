// Copyright 2026 RidgetopWalker LLC. Licensed under the Apache License, Version 2.0.

import Foundation
import XCTest
@testable import EvacUpCore

final class TrustVectorsTests: XCTestCase {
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

    func testLongBeachV2ManifestStillVerifies() async throws {
        let directory = try XCTUnwrap(Bundle.module.resourceURL)
            .appendingPathComponent("Fixtures/long-beach-wa", isDirectory: true)
        let reader = PackReader(
            source: DirectoryPackSource(directoryURL: directory),
            options: .init(verifier: try Ed25519PackVerifier.bundledProductionVerifier())
        )
        let manifest = try await reader.readManifest()
        XCTAssertEqual(manifest.packId, "long-beach-wa")
        XCTAssertEqual(manifest.schemaVersion, 2)
    }

    func testPackManifestV3Vectors() throws {
        let data = try Data(contentsOf: Self.fixturesURL.appendingPathComponent("vectors/pack-manifest-v3.v1.json"))
        let root = try JSONSerialization.jsonObject(with: data) as! [String: Any]
        let trusted = root["trustedKey"] as! [String: Any]
        let key = TrustedHybridKey(
            keyId: trusted["keyId"] as! String,
            keys: (trusted["keys"] as! [[String: String]]).map {
                TrustedAlgorithmKey(alg: $0["alg"]!, publicKey: $0["publicKey"]!)
            }
        )
        let verifier = HybridPackVerifier(trustedKeys: [key], mlDsa: UnavailableMlDsa65Verifier())
        for entry in root["cases"] as! [[String: Any]] {
            let input = entry["input"] as! [String: Any]
            let expected = (entry["expected"] as! [String: Any])["ok"] as! Bool
            let manifestData = try JSONSerialization.data(withJSONObject: input["manifest"]!)
            let manifest = try JSONDecoder().decode(PackManifest.self, from: manifestData)
            var ok = verifier.verify(payload: PackCrypto.signaturePayload(for: manifest), manifest: manifest)
            if let minimum = input["minimumSequence"] as? Int, let sequence = manifest.sequence, sequence < minimum {
                ok = false
            }
            if input["keyId"] != nil { ok = false }
            XCTAssertEqual(ok, expected, entry["id"] as! String)
        }
    }
}
