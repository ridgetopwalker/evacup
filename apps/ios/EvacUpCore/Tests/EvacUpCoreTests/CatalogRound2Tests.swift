// Copyright 2026 RidgetopWalker LLC. Licensed under the Apache License, Version 2.0.

import Foundation
import XCTest
@testable import EvacUpCore

final class CatalogRound2Tests: XCTestCase {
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

    func testOfflineReloadSucceedsAfterCachedCatalogExpires() async throws {
        let fixture = try installedPack()
        defer { try? FileManager.default.removeItem(at: fixture.packDir) }
        let expiredNow = "2027-03-09T00:00:00Z"
        XCTAssertThrowsError(
            try fixture.trust.verifyCatalog(
                fixture.signedCatalog, root: fixture.root, now: expiredNow, minimumVersion: nil, allowExpired: false
            )
        ) { error in
            XCTAssertEqual((error as? TrustError)?.code, "catalog-expired")
        }
        try fixture.trust.verifyCatalog(
            fixture.signedCatalog, root: fixture.root, now: expiredNow, minimumVersion: nil, allowExpired: true
        )
        try await reloadInstalled(fixture, catalog: fixture.signedCatalog, offline: true, now: expiredNow)
    }

    func testAreaAReloadsOfflineAfterAreaBCatalogOverwrite() async throws {
        let fixture = try installedPack()
        defer { try? FileManager.default.removeItem(at: fixture.packDir) }
        try await reloadInstalled(fixture, catalog: fixture.catalogV1, offline: false, now: fixture.now)
        do {
            try await reloadInstalled(fixture, catalog: fixture.catalogV2Omitted, offline: false, now: fixture.now)
            XCTFail("Online authorize should reject a catalog that omits Area A")
        } catch {
            XCTAssertEqual((error as? TrustError)?.code, "catalog-pack")
        }
        try await reloadInstalled(fixture, catalog: fixture.catalogV2Omitted, offline: true, now: fixture.now)
        do {
            try await reloadInstalled(fixture, catalog: fixture.catalogV2Bumped, offline: false, now: fixture.now)
            XCTFail("Online authorize should reject a catalog that bumped Area A sequence")
        } catch {
            XCTAssertEqual((error as? TrustError)?.code, "catalog-sequence")
        }
        try await reloadInstalled(fixture, catalog: fixture.catalogV2Bumped, offline: true, now: fixture.now)
    }

    func testOnlineDownloadRejectsOlderCatalogVersion() throws {
        let fixture = try installedPack()
        defer { try? FileManager.default.removeItem(at: fixture.packDir) }
        XCTAssertThrowsError(
            try fixture.trust.verifyCatalog(
                fixture.signedCatalog, root: fixture.root, now: fixture.now,
                minimumVersion: V3CatalogPolicy.minimumVersion(offline: false, stored: 3),
                allowExpired: false
            )
        ) { error in
            XCTAssertEqual((error as? TrustError)?.code, "catalog-rollback")
        }
        try fixture.trust.verifyCatalog(
            fixture.signedCatalog, root: fixture.root, now: fixture.now,
            minimumVersion: V3CatalogPolicy.minimumVersion(offline: false, stored: 2),
            allowExpired: false
        )
        XCTAssertEqual(try V3CatalogPolicy.acceptVersion(stored: 2, next: 3), 3)
        XCTAssertThrowsError(try V3CatalogPolicy.acceptVersion(stored: 3, next: 2)) { error in
            XCTAssertEqual((error as? TrustError)?.code, "catalog-rollback")
        }
    }

    private func reloadInstalled(
        _ fixture: InstalledPack,
        catalog: [String: Any],
        offline: Bool,
        now: String
    ) async throws {
        let reader = PackReader(
            source: DirectoryPackSource(directoryURL: fixture.packDir),
            options: .init(hybridVerifier: fixture.hybrid)
        )
        let manifest = try await reader.readManifest()
        let verified = await reader.verifyFiles(manifest)
        XCTAssertTrue(verified.ok)
        let manifestBytes = try Data(contentsOf: fixture.packDir.appendingPathComponent("manifest.json"))
        try V3CatalogPolicy.authorize(
            trust: fixture.trust,
            manifest: manifest,
            directory: fixture.directory,
            revocations: fixture.revocations,
            root: fixture.root,
            catalog: catalog,
            manifestBytes: manifestBytes,
            zones: ZoneSet(zones: []),
            points: [
                SafePoint(
                    id: "safe-1",
                    kind: .assemblyArea,
                    coordinates: LngLat(lng: -124.05, lat: 46.35),
                    sourceId: "src"
                )
            ],
            now: now,
            areaId: "vector-pack",
            lineage: nil,
            offline: offline
        )
    }

    private func installedPack() throws -> InstalledPack {
        let trustData = try Data(contentsOf: Self.fixturesURL.appendingPathComponent("vectors/trust.v1.json"))
        let trustRoot = try JSONSerialization.jsonObject(with: trustData) as! [String: Any]
        let cases = trustRoot["cases"] as! [[String: Any]]
        let catalogCase = cases.first { $0["id"] as! String == "catalog-valid" }!
        let catalogInput = catalogCase["input"] as! [String: Any]
        let revocationCase = cases.first { $0["id"] as! String == "revocations-valid" }!
        let revocationInput = revocationCase["input"] as! [String: Any]
        let packData = try Data(contentsOf: Self.fixturesURL.appendingPathComponent("vectors/pack-manifest-v3.v1.json"))
        let packRoot = try JSONSerialization.jsonObject(with: packData) as! [String: Any]
        let trusted = packRoot["trustedKey"] as! [String: Any]
        let hybridKey = TrustedHybridKey(
            keyId: trusted["keyId"] as! String,
            keys: (trusted["keys"] as! [[String: String]]).map {
                TrustedAlgorithmKey(alg: $0["alg"]!, publicKey: $0["publicKey"]!)
            }
        )
        let valid = (packRoot["cases"] as! [[String: Any]]).first { $0["id"] as! String == "v3-hybrid-valid" }!
        let manifestObject = (valid["input"] as! [String: Any])["manifest"]!
        let manifestBytes = try JSONSerialization.data(withJSONObject: manifestObject)
        let packDir = FileManager.default.temporaryDirectory.appendingPathComponent("evacup-v3-a-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: packDir, withIntermediateDirectories: true)
        try manifestBytes.write(to: packDir.appendingPathComponent("manifest.json"))
        try Data("{}".utf8).write(to: packDir.appendingPathComponent("safety-inventory.json"))
        let directory: [String: Any] = [
            "publishers": [[
                "publisherId": "ridgetopwalker",
                "status": "active",
                "witnessRequired": false,
                "capabilities": ["pack"],
                "keys": [[
                    "keyId": hybridKey.keyId,
                    "notBefore": "2027-01-01T00:00:00Z",
                    "notAfter": "2027-12-31T00:00:00Z",
                    "keys": hybridKey.keys.map { ["alg": $0.alg, "publicKey": $0.publicKey] }
                ]],
                "scopes": [["type": "bbox", "bounds": [-124.2, 46.2, -123.4, 46.8]]]
            ]]
        ]
        return InstalledPack(
            packDir: packDir,
            trust: TrustVerifier(),
            hybrid: HybridPackVerifier(trustedKeys: [hybridKey]),
            directory: directory,
            revocations: revocationInput["document"] as! [String: Any],
            root: catalogInput["root"] as! [String: Any],
            signedCatalog: catalogInput["document"] as! [String: Any],
            catalogV1: catalog(manifestBytes, sequence: 4, includeAreaA: true),
            catalogV2Omitted: catalog(manifestBytes, sequence: 4, includeAreaA: false),
            catalogV2Bumped: catalog(manifestBytes, sequence: 9, includeAreaA: true),
            now: trustRoot["now"] as! String
        )
    }

    private func catalog(_ manifestBytes: Data, sequence: Int, includeAreaA: Bool) -> [String: Any] {
        let area: [String: Any] = includeAreaA
            ? [
                "areaId": "vector-pack",
                "packId": "vector-pack",
                "publisherId": "ridgetopwalker",
                "sequence": sequence,
                "manifest": ["sha256": PackCrypto.sha256Hex(manifestBytes), "bytes": manifestBytes.count]
            ]
            : [
                "areaId": "area-b",
                "packId": "area-b",
                "publisherId": "ridgetopwalker",
                "sequence": 1,
                "manifest": ["sha256": PackCrypto.sha256Hex(manifestBytes), "bytes": manifestBytes.count]
            ]
        return ["version": 2, "areas": [area]]
    }

    private struct InstalledPack {
        let packDir: URL
        let trust: TrustVerifier
        let hybrid: HybridPackVerifier
        let directory: [String: Any]
        let revocations: [String: Any]
        let root: [String: Any]
        let signedCatalog: [String: Any]
        let catalogV1: [String: Any]
        let catalogV2Omitted: [String: Any]
        let catalogV2Bumped: [String: Any]
        let now: String
    }
}
