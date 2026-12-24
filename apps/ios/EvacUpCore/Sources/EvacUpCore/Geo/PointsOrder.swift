// Copyright 2026 RidgetopWalker LLC. Licensed under the Apache License, Version 2.0.

import Foundation

public enum PointsOrder {
    /// Swift's stable sort preserves input order for equal distances or equal latitude and name.
    public static func sort(_ points: [SafePoint], from: LngLat?) -> [SafePoint] {
        if let from {
            return points.map { (point: $0, distance: GeoMath.haversineDistance(from, $0.coordinates)) }
                .sorted { $0.distance < $1.distance }
                .map { $0.point }
        }
        return points.sorted {
            if $0.coordinates.lat != $1.coordinates.lat { return $0.coordinates.lat > $1.coordinates.lat }
            return $0.displayName.caseInsensitiveCompare($1.displayName) == .orderedAscending
        }
    }
}

public enum NearestPoint {
    /// Input order breaks distance ties and determines the fallback when there is no origin.
    public static func nearestOfficial(
        _ points: [SafePoint], to origin: LngLat?, isHazardous: (SafePoint) -> Bool
    ) -> SafePoint? {
        guard let origin else {
            return points.first { $0.kind != .custom && !isHazardous($0) }
        }
        var best: SafePoint?
        var bestDistance = Double.infinity
        for point in points where point.kind != .custom {
            let distance = GeoMath.haversineDistance(origin, point.coordinates)
            if distance < bestDistance && !isHazardous(point) {
                best = point
                bestDistance = distance
            }
        }
        return best
    }
}
