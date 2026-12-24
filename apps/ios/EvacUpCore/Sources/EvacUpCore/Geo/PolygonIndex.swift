// Copyright 2026 RidgetopWalker LLC. Licensed under the Apache License, Version 2.0.
//
// Pre-indexed polygon wrapper for fast repeated contains() and distanceToBoundary() queries.
// Why: when building the routing graph, the router samples hazard depth at every node,
// interior edge vertex, and segment midpoint (thousands of queries per pack). Pre-unwrapping
// rings and caching bounding boxes keeps startup fast while preserving identical math to GeoMath.

import Foundation

public struct PolygonIndex: Sendable {
    // Group neighboring edges so a single box check can skip a whole stretch
    // of coastline. Include the closing edge even for an unclosed input ring.
    private struct Block: Sendable {
        let edges: Range<Int>
        var west = Double.infinity
        var east = -Double.infinity
        var south = Double.infinity
        var north = -Double.infinity

        init(_ edges: Range<Int>, _ vertices: [LngLat]) {
            self.edges = edges
            for i in edges.lowerBound...edges.upperBound {
                let v = vertices[i]
                west = min(west, v.lng)
                east = max(east, v.lng)
                south = min(south, v.lat)
                north = max(north, v.lat)
            }
        }

        func lowerBound(_ x: Double, _ y: Double, _ scale: Double) -> Double {
            max(max(south - y, y - north), max(west - x, x - east) * scale)
        }
    }

    private struct IndexedRing: Sendable {
        let anchorLng: Double
        let unwrapped: [LngLat]
        let bounds: Block
        let blocks: [Block]

        init?(_ ring: LinearRing) {
            guard let first = ring.first else { return nil }
            anchorLng = first.lng
            var vertices = GeoMath.unwrapPath(ring)
            vertices.append(vertices[0])
            unwrapped = vertices
            bounds = Block(0..<ring.count, vertices)
            blocks = stride(from: 0, to: ring.count, by: 32).map {
                Block($0..<min($0 + 32, ring.count), vertices)
            }
        }

        func queryLng(for point: LngLat) -> Double {
            anchorLng + GeoMath.wrapLongitude(point.lng - anchorLng)
        }
    }

    private struct IndexedPolygon: Sendable {
        let exterior: IndexedRing?
        let holes: [IndexedRing]
    }

    private let indexedPolygons: [IndexedPolygon]
    private let allRings: [IndexedRing]

    public init(_ geometry: AreaGeometry) {
        var polys: [IndexedPolygon] = []
        var rings: [IndexedRing] = []
        for polygon in geometry.polygons where !polygon.isEmpty {
            let ext = IndexedRing(polygon[0])
            let holes = polygon.dropFirst().compactMap { IndexedRing($0) }
            polys.append(IndexedPolygon(exterior: ext, holes: holes))
            if let ext { rings.append(ext) }
            rings.append(contentsOf: holes)
        }
        self.indexedPolygons = polys
        self.allRings = rings
    }

    private enum RingLoc { case inside, outside, boundary }

    private func locate(_ point: LngLat, lngScale: Double, ring: IndexedRing?) -> RingLoc {
        guard let ring, ring.unwrapped.count >= 4 else { return .outside }
        let y = point.lat
        let eps = GeoMath.boundaryEpsilon
        guard ring.bounds.south - y <= eps, y - ring.bounds.north <= eps else { return .outside }
        let x = ring.queryLng(for: point)
        guard ring.bounds.lowerBound(x, y, lngScale) <= eps else { return .outside }
        var inside = false
        let verts = ring.unwrapped
        for block in ring.blocks {
            // The ray points east. Keep boxes to the right even far from the query.
            if block.south - y > eps || y - block.north > eps || (x - block.east) * lngScale > eps { continue }
            for i in block.edges {
                let y1 = verts[i].lat - y
                let y2 = verts[i + 1].lat - y
                if min(y1, y2) > eps || max(y1, y2) < -eps { continue }
                let x1 = verts[i].lng - x
                let x2 = verts[i + 1].lng - x
                if min(x1, x2) * lngScale <= eps, max(x1, x2) * lngScale >= -eps,
                   GeoMath.segmentDistance(x1: x1 * lngScale, y1: y1, x2: x2 * lngScale, y2: y2) <= eps {
                    return .boundary
                }
                if (y1 > 0) != (y2 > 0) && (x1 - y1 * (x2 - x1) / (y2 - y1) > 0) {
                    inside.toggle()
                }
            }
        }
        return inside ? .inside : .outside
    }

    /// Same rule as GeoMath.pointInPolygon: inside an exterior and not inside any hole; boundaries count as inside.
    public func contains(_ point: LngLat) -> Bool {
        let lngScale = abs(cos(point.lat * GeoMath.radians))
        for polygon in indexedPolygons {
            let outer = locate(point, lngScale: lngScale, ring: polygon.exterior)
            if outer == .boundary { return true }
            if outer == .inside {
                if polygon.holes.allSatisfy({ locate(point, lngScale: lngScale, ring: $0) != .inside }) {
                    return true
                }
            }
        }
        return false
    }

    /// Meters to the nearest ring edge (holes included); nil when there are no rings.
    public func distanceToBoundary(_ point: LngLat) -> Double? {
        guard !allRings.isEmpty else { return nil }
        let lngScale = abs(cos(point.lat * GeoMath.radians))
        var closest = Double.infinity
        for ring in allRings {
            let y = point.lat
            if ring.bounds.south - y >= closest || y - ring.bounds.north >= closest { continue }
            let x = ring.queryLng(for: point)
            if ring.bounds.lowerBound(x, y, lngScale) >= closest { continue }
            let verts = ring.unwrapped
            for block in ring.blocks {
                if block.lowerBound(x, y, lngScale) >= closest { continue }
                for i in block.edges {
                    let y1 = verts[i].lat - y
                    let y2 = verts[i + 1].lat - y
                    if min(y1, y2) >= closest || max(y1, y2) <= -closest { continue }
                    let x1 = (verts[i].lng - x) * lngScale
                    let x2 = (verts[i + 1].lng - x) * lngScale
                    if min(x1, x2) >= closest || max(x1, x2) <= -closest { continue }
                    closest = min(closest, GeoMath.segmentDistance(x1: x1, y1: y1, x2: x2, y2: y2))
                }
            }
            if closest <= GeoMath.boundaryEpsilon { return 0.0 }
        }
        return closest.isFinite ? closest * GeoMath.radians * GeoMath.earthRadiusM : nil
    }
}
