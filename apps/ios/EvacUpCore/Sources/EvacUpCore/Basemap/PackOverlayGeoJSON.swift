// Copyright 2026 RidgetopWalker LLC. Licensed under the Apache License, Version 2.0.

import Foundation

/// Convert pack data to the local shapes that MapLibre displays.
public enum PackOverlayGeoJSON {
    private static let empty = Data(#"{"type":"FeatureCollection","features":[]}"#.utf8)

    private struct Feature<Geometry: Encodable>: Encodable {
        let type = "Feature"
        let geometry: Geometry
        var properties: Properties = Properties()
    }

    private struct Properties: Encodable {
        var id: String?
        var sourceId: String?
        var name: String?
        var inHazardZone: Bool?
    }

    private struct Collection<Geometry: Encodable>: Encodable {
        let type = "FeatureCollection"
        let features: [Feature<Geometry>]
    }

    private struct Point: Encodable {
        let type = "Point"
        let coordinates: LngLat
    }

    private static func encode<T: Encodable>(_ value: T) -> Data {
        (try? JSONEncoder().encode(value)) ?? empty
    }

    public static func zonesGeoJSON(from zones: ZoneSet?) -> Data {
        // AreaGeometry keeps every ring, including holes and separate islands.
        let features = (zones?.zones ?? []).filter {
            $0.hazard == .tsunami && $0.outsideHazard != true
        }.map {
            Feature(geometry: $0.geometry, properties: Properties(id: $0.id, sourceId: $0.sourceId, name: $0.name))
        }
        return encode(Collection(features: features))
    }

    public static func officialRoutesGeoJSON(from packDirectoryURL: URL?) -> Data {
        guard let directory = packDirectoryURL, directory.isFileURL,
              let data = try? Data(contentsOf: directory.appendingPathComponent("routes.json"))
        else { return empty }
        return officialRoutesGeoJSON(fromRoutesData: data)
    }

    public static func officialRoutesGeoJSON(fromRoutesData data: Data) -> Data {
        guard let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let records = root["features"] as? [[String: Any]] else { return empty }
        if root["type"] as? String == "FeatureCollection" { return data }

        // Pack records store their metadata alongside the geometry.
        let features = records.compactMap { record -> Feature<LineGeometry>? in
            guard let geometry = record["geometry"] as? [String: Any],
                  let bytes = try? JSONSerialization.data(withJSONObject: geometry),
                  let line = try? JSONDecoder().decode(LineGeometry.self, from: bytes)
            else { return nil }
            return Feature(geometry: line, properties: Properties(
                id: record["id"] as? String, sourceId: record["sourceId"] as? String
            ))
        }
        return encode(Collection(features: features))
    }

    public static func activeRouteGeoJSON(coordinates: [LngLat]?) -> Data {
        guard let coordinates, coordinates.count >= 2 else { return empty }
        return encode(Feature(geometry: LineGeometry.lineString(coordinates)))
    }

    public static func pointsGeoJSON(
        officialPoints: [SafePoint],
        extraPoints: [(name: String, coordinates: LngLat, inHazardZone: Bool)] = []
    ) -> Data {
        var features = officialPoints.map {
            Feature(geometry: Point(coordinates: $0.coordinates),
                    properties: Properties(id: $0.id, name: $0.displayName))
        }
        for point in extraPoints {
            features.append(Feature(geometry: Point(coordinates: point.coordinates),
                                    properties: Properties(name: point.name, inHazardZone: point.inHazardZone)))
        }
        return encode(Collection(features: features))
    }
}
