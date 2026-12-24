// Copyright 2026 RidgetopWalker LLC. Licensed under the Apache License, Version 2.0.

import Foundation

public enum OfficialPointHazard {
    public static let borderToleranceM = 10.0
    static let edgeProbeM = 0.5
    static let metersPerDegreeLat = 110_946.0
    static let metersPerDegreeLngEquator = 111_319.49

    public enum Placement: String, Equatable, Sendable { case safe, border, danger, unknown }

    public struct Check: Equatable, Sendable {
        public let placement: Placement
        public let insideHazard: Bool
        public let boundaryDistanceM: Double?

        public init(placement: Placement, insideHazard: Bool, boundaryDistanceM: Double?) {
            self.placement = placement
            self.insideHazard = insideHazard
            self.boundaryDistanceM = boundaryDistanceM
        }
    }

    fileprivate struct Part: Sendable {
        let rings: [LinearRing]
        var minLng = Double.infinity
        var maxLng = -Double.infinity
        var minLat = Double.infinity
        var maxLat = -Double.infinity

        init(_ rings: [LinearRing]) {
            self.rings = rings
            for p in rings.first ?? [] {
                minLng = min(minLng, p.lng)
                maxLng = max(maxLng, p.lng)
                minLat = min(minLat, p.lat)
                maxLat = max(maxLat, p.lat)
            }
        }

        func covers(_ p: LngLat) -> Bool {
            p.lng >= minLng && p.lng <= maxLng && p.lat >= minLat && p.lat <= maxLat &&
                GeoMath.pointInPolygon(p, .polygon(rings))
        }
    }

    fileprivate static func parts(_ zones: ZoneSet?) -> [Part] {
        var result: [Part] = []
        for zone in zones?.zones ?? [] where zone.hazard == .tsunami && zone.outsideHazard != true {
            switch zone.geometry {
            case .polygon(let rings): result.append(Part(rings))
            case .multiPolygon(let polygons): result.append(contentsOf: polygons.map(Part.init))
            }
        }
        return result
    }

    public static func classify(_ point: LngLat, zones: ZoneSet?, toleranceM: Double = borderToleranceM) -> Check {
        classify(point, parts: parts(zones), toleranceM: toleranceM)
    }

    fileprivate static func classify(_ point: LngLat, parts: [Part], toleranceM: Double) -> Check {
        guard parts.contains(where: { $0.covers(point) }) else {
            return Check(placement: parts.isEmpty ? .unknown : .safe, insideHazard: false, boundaryDistanceM: nil)
        }
        let distance = distanceToSafeGroundEdgeM(point, parts: parts)
        let border = distance.map { $0 <= toleranceM } ?? false
        return Check(placement: border ? .border : .danger, insideHazard: true, boundaryDistanceM: distance)
    }

    public static func distanceToSafeGroundEdgeM(_ point: LngLat, zones: ZoneSet?) -> Double? {
        distanceToSafeGroundEdgeM(point, parts: parts(zones))
    }

    private struct Edge: Sendable {
        let ax, ay, bx, by, distance: Double
    }

    private static func distanceToSafeGroundEdgeM(_ point: LngLat, parts: [Part]) -> Double? {
        let mx = metersPerDegreeLngEquator * cos(point.lat * .pi / 180)
        let my = metersPerDegreeLat
        func covered(_ x: Double, _ y: Double) -> Bool {
            let probe = LngLat(point.lng + x / mx, point.lat + y / my)
            return parts.contains { $0.covers(probe) }
        }

        var edges: [Edge] = []
        for part in parts {
            for ring in part.rings {
                for (a, b) in zip(ring, ring.dropFirst()) {
                    let ax = (a.lng - point.lng) * mx
                    let ay = (a.lat - point.lat) * my
                    let bx = (b.lng - point.lng) * mx
                    let by = (b.lat - point.lat) * my
                    let dx = bx - ax, dy = by - ay
                    let len2 = dx * dx + dy * dy
                    if len2 == 0 { continue }
                    let t = max(0, min(1, -(ax * dx + ay * dy) / len2))
                    edges.append(Edge(ax: ax, ay: ay, bx: bx, by: by, distance: hypot(ax + t * dx, ay + t * dy)))
                }
            }
        }

        // The first edge facing safe ground is the closest. Ignore seams inside overlapping zones.
        edges.sort { $0.distance < $1.distance }
        for edge in edges {
            let dx = edge.bx - edge.ax, dy = edge.by - edge.ay
            let length = hypot(dx, dy)
            let cx = (edge.ax + edge.bx) / 2, cy = (edge.ay + edge.by) / 2
            let nx = -dy / length * edgeProbeM, ny = dx / length * edgeProbeM
            if covered(cx + nx, cy + ny) && covered(cx - nx, cy - ny) { continue }
            return edge.distance.isFinite ? edge.distance : nil
        }
        return nil
    }

    public static func autoAddedOfficialPoints(_ points: [SafePoint], zones: ZoneSet?) -> [SafePoint] {
        let polygons = parts(zones)
        return points.filter { classify($0.coordinates, parts: polygons, toleranceM: borderToleranceM).placement != .danger }
    }

    public static func isDeepInsideDangerZone(_ point: LngLat, zones: ZoneSet?) -> Bool {
        classify(point, zones: zones).placement == .danger
    }

    public static func isBorderPoint(_ point: LngLat, zones: ZoneSet?) -> Bool {
        classify(point, zones: zones).placement == .border
    }
}

/// Reuses polygon rings and their bounding boxes across queries for one pack.
public struct HazardIndex: Sendable {
    private let parts: [OfficialPointHazard.Part]

    public init(zones: ZoneSet?) {
        parts = OfficialPointHazard.parts(zones)
    }

    public var isEmpty: Bool { parts.isEmpty }

    public func classify(
        _ point: LngLat, toleranceM: Double = OfficialPointHazard.borderToleranceM
    ) -> OfficialPointHazard.Check {
        OfficialPointHazard.classify(point, parts: parts, toleranceM: toleranceM)
    }
}
