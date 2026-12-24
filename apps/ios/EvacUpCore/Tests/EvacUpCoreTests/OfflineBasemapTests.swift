// Copyright 2026 RidgetopWalker LLC. Licensed under the Apache License, Version 2.0.

import Foundation
import XCTest
import EvacUpCore

final class OfflineBasemapTests: XCTestCase {
    private typealias Object = [String: Any]

    private func directory() throws -> URL {
        let url = FileManager.default.temporaryDirectory
            .appendingPathComponent("Pack \(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
        addTeardownBlock { try FileManager.default.removeItem(at: url) }
        return url
    }

    private func object(_ data: Data) throws -> Object {
        try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? Object)
    }

    private func features(_ data: Data) throws -> [Object] {
        let collection = try object(data)
        XCTAssertEqual(collection["type"] as? String, "FeatureCollection")
        let items = try XCTUnwrap(collection["features"] as? [Object])
        for item in items {
            XCTAssertEqual(item["type"] as? String, "Feature")
            XCTAssertNotNil(item["properties"] as? Object)
        }
        return items
    }

    func testLayersAndLocalResources() throws {
        let dir = try directory()
        let archive = dir.appendingPathComponent("basemap.pmtiles")
        try Data().write(to: archive)
        let json = try OfflineMapStyle.build(packDirectoryURL: dir)
        let style = try object(Data(json.utf8))
        let sources = try XCTUnwrap(style["sources"] as? [String: Object])
        let layers = try XCTUnwrap(style["layers"] as? [Object])
        let ids = try layers.map { try XCTUnwrap($0["id"] as? String) }
        let base = OfflineMapStyle.basemapLayerIds
        let overlays = OfflineMapStyle.overlayLayerIds
        XCTAssertEqual(base.count, 28)
        XCTAssertEqual(overlays.count, 6)
        var expected = Array(base.prefix(20))
        expected += overlays.prefix(4)
        expected += base.dropFirst(20)
        expected += overlays.suffix(2)
        XCTAssertEqual(ids, expected)
        XCTAssertEqual(Set(ids).count, 34)
        XCTAssertEqual(ids.last, "evacup-points-circle")
        for layer in layers where layer["type"] as? String != "background" {
            let source = try XCTUnwrap(layer["source"] as? String)
            XCTAssertNotNil(sources[source])
        }
        let fill = try XCTUnwrap(ids.firstIndex(of: "evacup-zones-fill"))
        XCTAssertLessThan(try XCTUnwrap(ids.firstIndex(of: "roads-highway")), fill)
        XCTAssertLessThan(fill, try XCTUnwrap(ids.firstIndex(of: "place-labels")))
        let line = try XCTUnwrap(ids.firstIndex(of: "evacup-evac-routes-line"))
        let paint = try XCTUnwrap(layers[line]["paint"] as? Object)
        XCTAssertEqual(paint["line-color"] as? String, "#0f766e")
        XCTAssertEqual(paint["line-dasharray"] as? [Double], [2, 1.2])

        XCTAssertEqual(sources["basemap"]?["url"] as? String, "pmtiles://" + archive.absoluteString)
        XCTAssertNil(sources["basemap"]?["tiles"])
        XCTAssertEqual(style["glyphs"] as? String, dir.absoluteString + "glyphs/{fontstack}/{range}.pbf")
        XCTAssertEqual(style["sprite"] as? String, dir.absoluteString + "sprites/light")
        XCTAssertFalse(json.contains("http://"))
        XCTAssertFalse(json.contains("https://"))
        for value in json.split(separator: "\"") where value.contains("://") {
            XCTAssertTrue(value.hasPrefix("file://") || value.hasPrefix("pmtiles://file://"))
        }
    }

    func testFallbackAndRemoteRejection() throws {
        let dir = try directory()
        for url in [nil, dir] as [URL?] {
            let plain = try OfflineMapStyle.build(packDirectoryURL: url)
            let layers = try XCTUnwrap(object(Data(plain.utf8))["layers"] as? [Object])
            XCTAssertEqual(layers.compactMap { $0["id"] as? String }, ["background"])
            let map = try OfflineMapStyle.buildForMap(packDirectoryURL: url)
            let rendered = try XCTUnwrap(object(Data(map.utf8))["layers"] as? [Object])
            XCTAssertEqual(rendered.compactMap { $0["id"] as? String }, ["background"] + OfflineMapStyle.overlayLayerIds)
        }
        let remote = try XCTUnwrap(URL(string: "https://example.org/pack"))
        XCTAssertThrowsError(try OfflineMapStyle.build(packDirectoryURL: remote))
    }

    func testZoneFilterAndRings() throws {
        let outer = [LngLat(0, 0), LngLat(8, 0), LngLat(0, 8), LngLat(0, 0)]
        let hole = [LngLat(1, 1), LngLat(1, 2), LngLat(2, 1), LngLat(1, 1)]
        let polygon = AreaGeometry.polygon([outer, hole])
        let multi = AreaGeometry.multiPolygon([[outer, hole]])
        let zones = ZoneSet(zones: [
            HazardZone(id: "a", hazard: .tsunami, sourceId: "s", geometry: polygon),
            HazardZone(id: "b", hazard: .tsunami, sourceId: "s", geometry: multi),
            HazardZone(id: "c", hazard: .tsunami, sourceId: "s", outsideHazard: true, geometry: polygon),
            HazardZone(id: "d", hazard: .flood, sourceId: "s", geometry: polygon)
        ])
        let items = try features(PackOverlayGeoJSON.zonesGeoJSON(from: zones))
        let geometries = try items.map { item -> AreaGeometry in
            let geometry = try XCTUnwrap(item["geometry"] as? Object)
            return try JSONDecoder().decode(AreaGeometry.self, from: JSONSerialization.data(withJSONObject: geometry))
        }
        XCTAssertEqual(geometries, [polygon, multi])
    }

    func testPackRoutes() throws {
        let dir = try directory()
        XCTAssertTrue(try features(PackOverlayGeoJSON.officialRoutesGeoJSON(from: dir)).isEmpty)
        let data = Data("""
        {"_license":{},"features":[
          {"id":"a","sourceId":"s","geometry":{"type":"LineString","coordinates":[[1,2],[3,4]]}},
          {"id":"b","geometry":{"type":"MultiLineString","coordinates":[[[1,2],[3,4]]]}},
          {"geometry":{"type":"Point","coordinates":[1,2]}}
        ]}
        """.utf8)
        try data.write(to: dir.appendingPathComponent("routes.json"))
        let result = PackOverlayGeoJSON.officialRoutesGeoJSON(from: dir)
        let items = try features(result)
        XCTAssertEqual(items.compactMap { ($0["geometry"] as? Object)?["type"] as? String },
                       ["LineString", "MultiLineString"])
        XCTAssertEqual(PackOverlayGeoJSON.officialRoutesGeoJSON(fromRoutesData: result), result)
        XCTAssertTrue(try features(PackOverlayGeoJSON.officialRoutesGeoJSON(fromRoutesData: Data())).isEmpty)
    }

    func testRouteAndPoints() throws {
        let a = LngLat(-124, 46)
        let b = LngLat(-123, 47)
        XCTAssertTrue(try features(PackOverlayGeoJSON.activeRouteGeoJSON(coordinates: [a])).isEmpty)
        let route = try object(PackOverlayGeoJSON.activeRouteGeoJSON(coordinates: [a, b]))
        XCTAssertEqual(route["type"] as? String, "Feature")
        let geometry = try XCTUnwrap(route["geometry"] as? Object)
        XCTAssertEqual(geometry["type"] as? String, "LineString")
        XCTAssertEqual(geometry["coordinates"] as? [[Double]], [[-124, 46], [-123, 47]])
        let points = try features(PackOverlayGeoJSON.pointsGeoJSON(
            officialPoints: [SafePoint(id: "a", kind: .assemblyArea, coordinates: a)],
            extraPoints: [("Home", b, true)]
        ))
        let shapes = points.compactMap { $0["geometry"] as? Object }
        XCTAssertEqual(shapes.compactMap { $0["type"] as? String }, ["Point", "Point"])
        XCTAssertEqual(shapes.compactMap { $0["coordinates"] as? [Double] }, [[-124, 46], [-123, 47]])
        XCTAssertEqual((points.last?["properties"] as? Object)?["inHazardZone"] as? Bool, true)
    }
}
