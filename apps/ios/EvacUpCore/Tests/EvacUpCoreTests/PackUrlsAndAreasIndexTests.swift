// Copyright 2026 RidgetopWalker LLC. Licensed under the Apache License, Version 2.0.

import Foundation
import XCTest
import EvacUpCore

final class PackUrlsAndAreasIndexTests: XCTestCase {
    private let baseURL = URL(string: "https://example.com/site/")!
    private let areaId = "wa-0123456789ab"

    private func parseArea(dir: Any?, state: String = "WA", disclaimer: String = "wadnr-wa") throws -> AreaIndexEntry {
        var area: [String: Any] = [
            "areaId": "\(state.lowercased())-0123456789ab",
            "state": state, "name": "Test area", "region": "Coast",
            "bounds": [-124.1, 46.3, -124.0, 46.4],
            "pickablePlaces": [], "labelOnlyPlaces": [],
            "counts": ["far": 0, "bridgeDependent": 0, "tightTiming": 0],
            "zoneSemantics": "evacuation-zone", "disclaimerSet": disclaimer,
            "alerts": ["nwsAreas": [state], "alertZones": [], "ntwcSegments": []],
            "bytes": 1024
        ]
        area["dir"] = dir
        let data = try JSONSerialization.data(withJSONObject: ["version": 3, "areas": [area]])
        return try XCTUnwrap(AreasIndexParser.parse(data)?.areas.first)
    }

    func testCatalogDirectoriesAndDisclaimers() throws {
        for dir in ["packs/long-beach-wa/", "long-beach-wa"] {
            let area = try parseArea(dir: dir)
            XCTAssertEqual(area.dir, dir)
            XCTAssertEqual(area.disclaimerSet, "wadnr-wa")
            let url = try PackUrls.packBaseURL(baseURL: baseURL, area: area)
            XCTAssertEqual(url.absoluteString, "https://example.com/site/packs/long-beach-wa")
        }
        let oregon = try parseArea(dir: nil, state: "OR", disclaimer: "dogami-or")
        XCTAssertEqual(oregon.disclaimerSet, "dogami-or")
        XCTAssertNil(oregon.dir)
        XCTAssertNil(try parseArea(dir: NSNull()).dir)
    }

    func testDirectoryFormsAndManifest() throws {
        for dir in ["packs/long-beach-wa/", "/packs/long-beach-wa", "long-beach-wa/", "long-beach-wa"] {
            let url = try PackUrls.packBaseURL(baseURL: baseURL, areaId: areaId, dir: dir)
            XCTAssertEqual(url.absoluteString, "https://example.com/site/packs/long-beach-wa", dir)
            XCTAssertEqual(PackUrls.manifestURL(packBaseURL: url).absoluteString,
                           "https://example.com/site/packs/long-beach-wa/manifest.json", dir)
        }
    }

    func testMissingAndBlankDirectoryFallBackToAreaId() throws {
        for dir: String? in [nil, "", "   ", "\t\n"] {
            let url = try PackUrls.packBaseURL(baseURL: baseURL, areaId: areaId, dir: dir)
            XCTAssertEqual(url.absoluteString, "https://example.com/site/packs/\(areaId)")
        }
    }

    func testUnsafeDirectories() {
        for dir in ["packs/", "/", "../etc", "https://evil.example/x", "a\\b",
                    "long-beach-wa/../other", "a/./b", "packs//other", "a//b"] {
            XCTAssertThrowsError(try PackUrls.packBaseURL(baseURL: baseURL, areaId: areaId, dir: dir), dir)
        }
    }

    func testGlyphSpacesAreEncodedOnce() throws {
        let pack = try PackUrls.packBaseURL(baseURL: baseURL, areaId: areaId)
        let url = try PackUrls.fileURL(packBaseURL: pack, relativePath: "glyphs/Noto Sans Regular/0-255.pbf")
        XCTAssertTrue(url.absoluteString.contains("glyphs/Noto%20Sans%20Regular/0-255.pbf"))
        XCTAssertFalse(url.absoluteString.contains("%2520"))
    }

    func testPreliminaryDownloadsNeverRewriteTheManifest() {
        XCTAssertTrue(PackUrls.isPreliminaryPackFile("zones.json"))
        XCTAssertFalse(PackUrls.isPreliminaryPackFile("manifest.json"))
        XCTAssertFalse(PackUrls.isPreliminaryPackFile("Manifest.json"))
        XCTAssertFalse(PackUrls.isPreliminaryPackFile(""))
    }

    func testUnsafeFilePaths() {
        for path in ["../secret", "a\\b", "/abs", "", ".", "..", "a/./b", "a/../b",
                     "a//b", "a/", "https://evil.example/x"] {
            XCTAssertThrowsError(try PackUrls.fileURL(packBaseURL: baseURL, relativePath: path), path)
        }
    }
}
