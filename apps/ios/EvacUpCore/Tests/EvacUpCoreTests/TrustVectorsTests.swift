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
        let verifier = HybridPackVerifier(trustedKeys: [key])
        for entry in root["cases"] as! [[String: Any]] {
            let input = entry["input"] as! [String: Any]
            let expected = (entry["expected"] as! [String: Any])["ok"] as! Bool
            let manifestData = try JSONSerialization.data(withJSONObject: input["manifest"]!)
            let manifest = try JSONDecoder().decode(PackManifest.self, from: manifestData)
            let used: HybridPackVerifier
            if let keyId = input["keyId"] as? String {
                used = HybridPackVerifier(trustedKeys: [TrustedHybridKey(keyId: keyId, keys: key.keys)])
            } else {
                used = verifier
            }
            var ok = used.verify(payload: PackCrypto.signaturePayload(for: manifest), manifest: manifest)
            if let minimum = input["minimumSequence"] as? Int, let sequence = manifest.sequence, sequence < Int64(minimum) {
                ok = false
            }
            XCTAssertEqual(ok, expected, entry["id"] as! String)
        }
    }

    func testTrustVectorsMatchExpectedOutcomes() throws {
        let data = try Data(contentsOf: Self.fixturesURL.appendingPathComponent("vectors/trust.v1.json"))
        let root = try JSONSerialization.jsonObject(with: data) as! [String: Any]
        let now = root["now"] as! String
        let verifier = TrustVerifier()
        for entry in root["cases"] as! [[String: Any]] {
            let expected = (entry["expected"] as! [String: Any])["ok"] as! Bool
            let ok = verifier.evaluate(entry["input"] as! [String: Any], now: now)
            XCTAssertEqual(ok, expected, entry["id"] as! String)
        }
    }
}
