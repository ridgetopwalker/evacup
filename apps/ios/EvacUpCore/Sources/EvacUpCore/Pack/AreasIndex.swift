// Copyright 2026 RidgetopWalker LLC. Licensed under the Apache License, Version 2.0.
//
// Version 3 downloadable area catalog (areas-index.json / packs/index.json).
//
// Privacy rule: Every area entry carries its bounding box and place coordinates
// locally so the app can match a coarse on-device CLLocation to the nearest area
// without EVER sending user GPS coordinates over the network.

import Foundation

public struct AreaIndexPlace: Equatable, Hashable, Sendable, Codable, Identifiable {
    public let placeId: String
    public let name: String
    public let coordinates: LngLat?

    public var id: String { placeId }
}

public struct AreaIndexAlerts: Equatable, Hashable, Sendable, Codable {
    public let nwsAreas: [String]
    /// NWS forecast-zone and county Universal Geographic Codes (e.g. ORZ001, WAC049).
    public let alertZones: [String]
    /// Text-pattern groups for matching National Tsunami Warning Center (NTWC) coastal segments.
    public let ntwcSegments: [[String]]
}

public struct AreaIndexCounts: Equatable, Hashable, Sendable, Codable {
    public let far: Int
    public let bridgeDependent: Int
    public let tightTiming: Int
}

public struct AreaIndexEntry: Equatable, Hashable, Sendable, Codable, Identifiable {
    public let areaId: String
    public let name: String
    public let region: String
    public let state: String
    public let bounds: BBox
    public let pickablePlaces: [AreaIndexPlace]
    public let labelOnlyPlaces: [AreaIndexPlace]
    public let counts: AreaIndexCounts
    public let zoneSemantics: ZoneSemantics
    public let disclaimerSet: String
    public let alerts: AreaIndexAlerts
    public let lineage: String?
    public let bytes: Int
    public let dir: String?

    public init(
        areaId: String,
        name: String,
        region: String,
        state: String,
        bounds: BBox,
        pickablePlaces: [AreaIndexPlace],
        labelOnlyPlaces: [AreaIndexPlace],
        counts: AreaIndexCounts,
        zoneSemantics: ZoneSemantics,
        disclaimerSet: String,
        alerts: AreaIndexAlerts,
        lineage: String?,
        bytes: Int,
        dir: String? = nil
    ) {
        self.areaId = areaId
        self.name = name
        self.region = region
        self.state = state
        self.bounds = bounds
        self.pickablePlaces = pickablePlaces
        self.labelOnlyPlaces = labelOnlyPlaces
        self.counts = counts
        self.zoneSemantics = zoneSemantics
        self.disclaimerSet = disclaimerSet
        self.alerts = alerts
        self.lineage = lineage
        self.bytes = bytes
        self.dir = dir
    }

    public var id: String { areaId }
}

public struct AreasIndex: Equatable, Sendable, Codable {
    public let version: Int
    public let areas: [AreaIndexEntry]
}

public struct AreaMatchResult: Equatable, Sendable {
    public let area: AreaIndexEntry
    public let place: AreaIndexPlace?
    public let distanceM: Double
}

public enum AreasIndexParser {
    private static let areaIdRegex = try! NSRegularExpression(pattern: #"^[a-z]{2}-[0-9a-f]{12}$"#)
    private static let stateRegex = try! NSRegularExpression(pattern: #"^[A-Z]{2}$"#)
    private static let ugcRegex = try! NSRegularExpression(pattern: #"^[A-Z]{2}[CZ]\d{3}$"#)

    private static func matches(_ regex: NSRegularExpression, _ text: String) -> Bool {
        regex.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)) != nil
    }

    /// Parses and validates a version 3 AreasIndex JSON payload, returning nil on any structural error.
    public static func parse(_ data: Data) -> AreasIndex? {
        guard let index = try? JSONDecoder().decode(AreasIndex.self, from: data),
              index.version == 3 else {
            return nil
        }

        var seenAreaIds: Set<String> = []
        var seenPickableIds: Set<String> = []

        for area in index.areas {
            guard matches(stateRegex, area.state),
                  matches(areaIdRegex, area.areaId),
                  area.areaId.hasPrefix(area.state.lowercased() + "-"),
                  Validation.isNonEmpty(area.name),
                  Validation.isNonEmpty(area.region),
                  Validation.isBounds(area.bounds),
                  area.bounds.east - area.bounds.west < 180,
                  area.bytes > 0,
                  area.counts.far >= 0,
                  area.counts.bridgeDependent >= 0,
                  area.counts.tightTiming >= 0,
                  area.alerts.nwsAreas.allSatisfy({ matches(stateRegex, $0) }),
                  area.alerts.alertZones.allSatisfy({ matches(ugcRegex, $0) }),
                  seenAreaIds.insert(area.areaId).inserted else {
                return nil
            }

            var localPlaceIds: Set<String> = []
            for place in area.pickablePlaces {
                guard Validation.isNonEmpty(place.placeId),
                      Validation.isNonEmpty(place.name),
                      place.coordinates == nil || Validation.isLngLat(place.coordinates),
                      seenPickableIds.insert(place.placeId).inserted,
                      localPlaceIds.insert(place.placeId).inserted else {
                    return nil
                }
            }
            for place in area.labelOnlyPlaces {
                guard Validation.isNonEmpty(place.placeId),
                      Validation.isNonEmpty(place.name),
                      place.coordinates == nil || Validation.isLngLat(place.coordinates),
                      localPlaceIds.insert(place.placeId).inserted else {
                    return nil
                }
            }
        }
        return index
    }

    /// Matches a coarse on-device position to the area whose bounding box contains it
    /// (picking the nearest pickable place inside that area). Runs 100% locally.
    public static func matchArea(for point: LngLat, in index: AreasIndex) -> AreaMatchResult? {
        guard Validation.isLngLat(point) else { return nil }
        let containing = index.areas.filter { area in
            point.lng >= area.bounds.west && point.lng <= area.bounds.east
                && point.lat >= area.bounds.south && point.lat <= area.bounds.north
        }
        guard !containing.isEmpty else { return nil }

        var best: AreaMatchResult?
        for area in containing {
            let center = LngLat(
                (area.bounds.west + area.bounds.east) / 2.0,
                (area.bounds.south + area.bounds.north) / 2.0
            )
            var bestPlace: AreaIndexPlace?
            var bestDist = GeoMath.haversineDistance(point, center)
            for place in area.pickablePlaces {
                guard let coords = place.coordinates else { continue }
                let d = GeoMath.haversineDistance(point, coords)
                if bestPlace == nil || d < bestDist {
                    bestPlace = place
                    bestDist = d
                }
            }
            let candidate = AreaMatchResult(area: area, place: bestPlace, distanceM: bestDist)
            if best == nil || candidate.distanceM < best!.distanceM {
                best = candidate
            }
        }
        return best
    }
}
