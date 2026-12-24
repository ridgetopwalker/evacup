// Copyright 2026 RidgetopWalker LLC. Licensed under the Apache License, Version 2.0.
//
// Compiles against EvacUpCore's public API without @testable import, matching
// the iOS app target.

import Foundation
import XCTest
import EvacUpCore

final class PublicAPICompileTests: XCTestCase {
    func testPublicTrustAndHybridTypesAreConstructible() throws {
        let algorithm = TrustedAlgorithmKey(alg: "Ed25519", publicKey: "abc")
        let hybrid = TrustedHybridKey(keyId: "publisher-1", keys: [algorithm])
        let signature = PackMultiSignature(alg: "Ed25519", keyId: "publisher-1", value: "sig")
        let provenance = PackBuildProvenance(builderVersion: "1.0.0", reproducible: true)
        let error = TrustError(code: "policy", message: "Root policy is required")
        let check = OfficialPointHazard.Check(placement: .safe, insideHazard: false, boundaryDistanceM: nil)
        _ = HybridPackVerifier(trustedKeys: [hybrid])
        _ = TrustVerifier()
        XCTAssertEqual(algorithm.alg, "Ed25519")
        XCTAssertEqual(hybrid.keyId, "publisher-1")
        XCTAssertEqual(signature.keyId, "publisher-1")
        XCTAssertEqual(provenance.builderVersion, "1.0.0")
        XCTAssertEqual(error.code, "policy")
        XCTAssertEqual(check.placement, .safe)
        XCTAssertTrue(PackUrls.isPreliminaryPackFile("zones.json"))
        XCTAssertFalse(PackUrls.isPreliminaryPackFile("manifest.json"))
        XCTAssertEqual(RootPin.discoveryLimit, 99)
        XCTAssertEqual(PackIdentity.longBeachAreaId, "wa-7f4c2b8a91e0")
        XCTAssertEqual(PackIdentity.longBeachPackId, "long-beach-wa")
    }
}
