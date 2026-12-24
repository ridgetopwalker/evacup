// Copyright 2026 RidgetopWalker LLC. Licensed under the Apache License, Version 2.0.
//
// Flash-flood low-lying terrain assessment.
// Determines whether the user's location is low enough that they should move to
// higher ground during a Flash Flood Warning, or whether positive evidence shows
// they can shelter in place.
//
// Safety rule: uncertainty ALWAYS resolves toward "low-lying" (move), never "stay".

import Foundation

public struct FloodAssessmentResult: Equatable, Sendable {
    public let lowLying: Bool
    public let reason: String
}

public enum FloodAssessment {
    /// Within 100 m of a mapped waterway line counts as low-lying.
    public static let waterwayDistanceM: Double = 100
    /// Radius for looking for nearby higher ground, and minimum pack extent on all four sides
    /// required before a "not low-lying" answer can be trusted.
    public static let terrainRadiusM: Double = 500
    /// The nearest routing node stands in for the user's own ground elevation, so it must be close.
    public static let nearestNodeLimitM: Double = 75
    /// Relief (highest nearby node minus user's nearest node) >= 5 m counts as low-lying.
    public static let elevationDifferenceM: Double = 5

    private static func insideBounds(_ point: LngLat, _ box: BBox) -> Bool {
        point.lng >= box.west && point.lng <= box.east && point.lat >= box.south && point.lat <= box.north
    }

    private static func hasLocalCoverage(_ point: LngLat, _ box: BBox) -> Bool {
        let sides = [
            LngLat(box.west, point.lat),
            LngLat(box.east, point.lat),
            LngLat(point.lng, box.south),
            LngLat(point.lng, box.north)
        ]
        return sides.allSatisfy { GeoMath.haversineDistance(point, $0) >= terrainRadiusM }
    }

    /// Computes local terrain relief using routing-graph DEM elevations.
    /// On an exact distance tie, the lower-elevation node is chosen as the user's, erring toward "low-lying".
    private static func localRelief(_ point: LngLat, nodes: [RoutingNode]) -> Double? {
        var closest: RoutingNode?
        var closestDistance = Double.infinity
        var highestElevation = -Double.infinity
        var firstPoint: LngLat?
        var hasSecondPoint = false

        for node in nodes {
            guard node.elevationM.isFinite else { continue }
            let distance = GeoMath.haversineDistance(point, node.coordinates)
            if distance > terrainRadiusM { continue }
            if firstPoint == nil {
                firstPoint = node.coordinates
            } else if let first = firstPoint,
                      node.coordinates.lng != first.lng || node.coordinates.lat != first.lat {
                hasSecondPoint = true
            }
            highestElevation = max(highestElevation, node.elevationM)
            if distance < closestDistance || (distance == closestDistance && closest != nil && node.elevationM < closest!.elevationM) {
                closest = node
                closestDistance = distance
            }
        }
        guard let closest, closestDistance <= nearestNodeLimitM, hasSecondPoint else { return nil }
        return highestElevation - closest.elevationM
    }

    private static func assessLocation(_ point: LngLat, pack: FloodPackData) -> FloodAssessmentResult? {
        if let bounds = pack.bounds, !insideBounds(point, bounds) {
            return nil
        }
        if let zones = pack.zones, zones.zones.contains(where: { zone in
            zone.hazard == .flood && zone.outsideHazard != true && GeoMath.pointInPolygon(point, zone.geometry)
        }) {
            return FloodAssessmentResult(lowLying: true, reason: "Your location is inside a mapped flood zone.")
        }
        if let waterways = pack.waterways, waterways.features.contains(where: { feature in
            feature.geometry.lines.contains(where: { GeoMath.distanceToLineString(point, $0) <= waterwayDistanceM })
        }) {
            return FloodAssessmentResult(lowLying: true, reason: "Your location is near a mapped waterway.")
        }
        let relief = pack.graph.flatMap { localRelief(point, nodes: $0.nodes) }
        if let relief, relief >= elevationDifferenceM {
            return FloodAssessmentResult(lowLying: true, reason: "Pack elevation indicates higher ground nearby.")
        }
        let hasFloodCoverage = pack.zones?.zones.allSatisfy({ $0.hazard == .flood }) ?? false
        if hasFloodCoverage, pack.waterways != nil, relief != nil,
           let bounds = pack.bounds, hasLocalCoverage(point, bounds) {
            return FloodAssessmentResult(lowLying: false, reason: "Pack data did not identify a low-lying area at your location.")
        }
        return nil
    }

    /// Evaluates whether the user is in a low-lying area using GPS + pack data when available,
    /// or the user's explicit yes/no answer when GPS is absent.
    public static func assessLowLying(_ situation: Situation) -> FloodAssessmentResult {
        if let location = situation.location {
            if Validation.isLngLat(location), let floodPack = situation.floodPack,
               let assessed = assessLocation(location, pack: floodPack) {
                return assessed
            }
            return FloodAssessmentResult(
                lowLying: true,
                reason: "Pack data is insufficient to assess your location. Treat it as low-lying."
            )
        }
        if situation.lowLyingAnswer == .yes {
            return FloodAssessmentResult(
                lowLying: true,
                reason: "You reported being in a low-lying area or near a creek or river."
            )
        }
        if situation.lowLyingAnswer == .no {
            return FloodAssessmentResult(
                lowLying: false,
                reason: "You reported being outside low-lying areas and away from creeks and rivers."
            )
        }
        return FloodAssessmentResult(
            lowLying: true,
            reason: "No low-lying-area answer was supplied. Treat your location as low-lying."
        )
    }
}
