// Copyright 2026 RidgetopWalker LLC. Licensed under the Apache License, Version 2.0.
//
// Core WGS84 geographic math: point-in-polygon with holes, antimeridian unwrapping,
// great-circle haversine distance, equirectangular boundary distance, and tsunami
// zone classification.
//
// Every constant and edge-case rule matches packages/core/src/geo/index.ts so iOS
// and web produce identical zone classifications and distances on the shared golden vectors.

import Foundation

public enum GeoMath {
    /// Mean Earth radius in meters (IUGG value), as specified in docs/ARCHITECTURE.md.
    public static let earthRadiusM: Double = 6_371_008.8
    public static let radians: Double = .pi / 180.0
    /// Tolerance in projected degrees (about 0.01 mm on the ground) below which a point
    /// counts as lying ON a polygon boundary. Boundaries always count as inside.
    public static let boundaryEpsilon: Double = 1e-10

    /// Normalizes a longitude or longitude difference into [-180, 180).
    /// Using double-modulo handles negative deltas identically to JS `((d + 180) % 360 + 360) % 360 - 180`.
    public static func wrapLongitude(_ degrees: Double) -> Double {
        let mod = (degrees + 180.0).truncatingRemainder(dividingBy: 360.0)
        let positive = (mod + 360.0).truncatingRemainder(dividingBy: 360.0)
        return positive - 180.0
    }

    /// Unwraps consecutive vertices along a path by taking the shortest longitude step.
    /// Why: a polygon or route crossing the antimeridian (180 degrees) becomes continuous
    /// (e.g. 179 followed by 181 instead of -179), allowing planar ray-casting and segment
    /// distance math to work without splitting the shape.
    public static func unwrapPath(_ path: [LngLat]) -> [LngLat] {
        guard let first = path.first else { return [] }
        var longitude = first.lng
        var result: [LngLat] = []
        result.reserveCapacity(path.count)
        for point in path {
            longitude += wrapLongitude(point.lng - longitude)
            result.append(LngLat(longitude, point.lat))
        }
        return result
    }

    /// Projects a path into the query point's local coordinate frame with the query at (0, 0).
    private static func projectPath(point: LngLat, path: [LngLat]) -> [LngLat] {
        guard let first = path.first else { return [] }
        let queryLng = first.lng + wrapLongitude(point.lng - first.lng)
        return unwrapPath(path).map { vertex in
            LngLat(vertex.lng - queryLng, vertex.lat - point.lat)
        }
    }

    /// Planar distance from the origin (0, 0) to the line segment (x1, y1)-(x2, y2).
    /// Callers shift coordinates so the query point sits at the origin.
    public static func segmentDistance(x1: Double, y1: Double, x2: Double, y2: Double) -> Double {
        let dx = x2 - x1
        let dy = y2 - y1
        let squaredLength = dx * dx + dy * dy
        if squaredLength == 0 {
            return hypot(x1, y1)
        }
        let offset = max(0.0, min(1.0, -(x1 * dx + y1 * dy) / squaredLength))
        return hypot(x1 + offset * dx, y1 + offset * dy)
    }

    private enum RingLocation {
        case inside
        case outside
        case boundary
    }

    /// Ray-casting point-in-ring test with an explicit boundary check first.
    /// A ray is cast due east from the origin; an odd number of edge crossings means inside.
    private static func locateInRing(point: LngLat, ring: LinearRing) -> RingLocation {
        let ringInFrame = projectPath(point: point, path: ring)
        guard ringInFrame.count >= 3 else { return .outside }
        let lngScale = cos(point.lat * radians)
        var inside = false
        var j = ringInFrame.count - 1
        for i in 0..<ringInFrame.count {
            let x1 = ringInFrame[j].lng
            let y1 = ringInFrame[j].lat
            let x2 = ringInFrame[i].lng
            let y2 = ringInFrame[i].lat
            if segmentDistance(x1: x1 * lngScale, y1: y1, x2: x2 * lngScale, y2: y2) <= boundaryEpsilon {
                return .boundary
            }
            if (y1 > 0) != (y2 > 0) && (x1 - y1 * (x2 - x1) / (y2 - y1) > 0) {
                inside.toggle()
            }
            j = i
        }
        return inside ? .inside : .outside
    }

    /// True when `point` lies inside any polygon part of `geometry`, counting boundaries as inside.
    /// A point strictly inside a hole is outside, while a point on a hole's boundary still counts as inside.
    public static func pointInPolygon(_ point: LngLat, _ geometry: AreaGeometry) -> Bool {
        for polygon in geometry.polygons {
            guard let exterior = polygon.first else { continue }
            let outer = locateInRing(point: point, ring: exterior)
            if outer == .boundary { return true }
            if outer == .inside {
                let holes = polygon.dropFirst()
                if holes.allSatisfy({ locateInRing(point: point, ring: $0) != .inside }) {
                    return true
                }
            }
        }
        return false
    }

    /// Great-circle distance in meters using the haversine formula.
    /// Clamps the intermediate value to [0, 1] so floating-point rounding can never produce NaN.
    public static func haversineDistance(_ from: LngLat, _ to: LngLat) -> Double {
        let halfLat = (to.lat - from.lat) * radians / 2.0
        let halfLng = wrapLongitude(to.lng - from.lng) * radians / 2.0
        let sinLat = sin(halfLat)
        let sinLng = sin(halfLng)
        let a = sinLat * sinLat + cos(from.lat * radians) * cos(to.lat * radians) * sinLng * sinLng
        return 2.0 * earthRadiusM * asin(sqrt(max(0.0, min(1.0, a))))
    }

    /// Returns [west, south, east, north] over every vertex in the geometry's input frame,
    /// or nil when the geometry has no vertices.
    public static func boundingBox(_ geometry: AreaGeometry) -> BBox? {
        var west = Double.infinity
        var south = Double.infinity
        var east = -Double.infinity
        var north = -Double.infinity
        for polygon in geometry.polygons {
            for ring in polygon {
                for vertex in ring {
                    west = min(west, vertex.lng)
                    south = min(south, vertex.lat)
                    east = max(east, vertex.lng)
                    north = max(north, vertex.lat)
                }
            }
        }
        guard west.isFinite else { return nil }
        return BBox(west: west, south: south, east: east, north: north)
    }

    /// Meters from `point` to the nearest segment of `path`.
    /// For closed rings (closed: true) the closing edge from last vertex to first is included.
    private static func distanceToPath(point: LngLat, path: [LngLat], closed: Bool) -> Double {
        let vertices = projectPath(point: point, path: path)
        guard !vertices.isEmpty else { return .infinity }
        let lngScale = cos(point.lat * radians)
        var closest = Double.infinity
        let start = closed ? 0 : 1
        if start < vertices.count {
            for index in start..<vertices.count {
                let prev = vertices[(index + vertices.count - 1) % vertices.count]
                let curr = vertices[index]
                let d = segmentDistance(
                    x1: prev.lng * lngScale,
                    y1: prev.lat,
                    x2: curr.lng * lngScale,
                    y2: curr.lat
                )
                closest = min(closest, d)
            }
        }
        return closest <= boundaryEpsilon ? 0.0 : closest * radians * earthRadiusM
    }

    /// Meters from `point` to an open polyline (such as a waterway or route shape).
    public static func distanceToLineString(_ point: LngLat, _ path: [LngLat]) -> Double {
        distanceToPath(point: point, path: path, closed: false)
    }

    /// Meters to the nearest edge of any ring (holes included), whether inside or outside.
    /// Returns nil when the geometry has no rings.
    public static func distanceToPolygonBoundary(_ point: LngLat, _ geometry: AreaGeometry) -> Double? {
        var closest = Double.infinity
        for polygon in geometry.polygons {
            for ring in polygon {
                guard !ring.isEmpty else { continue }
                closest = min(closest, distanceToPath(point: point, path: ring, closed: true))
            }
        }
        return closest.isFinite ? closest : nil
    }

    /// Classifies a point relative to one hazard polygon:
    /// inside (boundary included), near (within `nearDistanceM` meters), outside, or unknown.
    public static func classifyZoneLocation(
        point: LngLat?,
        geometry: AreaGeometry?,
        nearDistanceM: Double = 0
    ) -> ZoneStatus {
        guard let point, Validation.isLngLat(point), let geometry else { return .unknown }
        if pointInPolygon(point, geometry) { return .inside }
        guard let distance = distanceToPolygonBoundary(point, geometry) else { return .unknown }
        return nearDistanceM.isFinite && distance <= nearDistanceM ? .near : .outside
    }

    /// Combines all tsunami zones in a pack into one status for the user's position.
    /// Precedence:
    /// 1. Inside any evacuation/hazard polygon wins immediately (.inside).
    /// 2. Otherwise .near an evacuation polygon beats .outside.
    /// 3. An "outsideHazard" polygon (e.g. Oregon DOGAMI Outside Hazard Area) only turns
    ///    an .unknown status into .outside; it never overrides an overlapping hazard zone.
    public static func classifyTsunamiZoneLocation(
        point: LngLat?,
        zoneSet: ZoneSet?,
        nearDistanceM: Double = 0
    ) -> ZoneStatus {
        guard let point, Validation.isLngLat(point), let zoneSet else { return .unknown }
        var status: ZoneStatus = .unknown
        for zone in zoneSet.zones {
            guard zone.hazard == .tsunami else { continue }
            if zone.outsideHazard == true {
                if status == .unknown && pointInPolygon(point, zone.geometry) {
                    status = .outside
                }
                continue
            }
            let classification = classifyZoneLocation(
                point: point,
                geometry: zone.geometry,
                nearDistanceM: nearDistanceM
            )
            if classification == .inside { return .inside }
            if classification == .near || status == .unknown {
                status = classification
            }
        }
        return status
    }
}
