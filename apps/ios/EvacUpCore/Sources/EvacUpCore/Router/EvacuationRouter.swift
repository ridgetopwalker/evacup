// Copyright 2026 RidgetopWalker LLC. Licensed under the Apache License, Version 2.0.
//
// On-device evacuation router using backward multi-source Dijkstra.
//
// Key safety & determinism properties (matching packages/core/src/router/index.ts):
// 1. Lexicographic cost ordering: minimizes hazard-depth increase (`deeperM`) FIRST,
//    then travel time (`seconds`), then deterministic ID tie-breakers (`targetId`, `nodeId`).
// 2. Tobler hiking slope speed model for walking (flat pace 1.12 m/s, clamped 0.2...1.2)
//    and fixed 30 km/h synthetic comparison pace for driving.
// 3. Computed boundary fallback points inside the hazard zone are rejected automatically.
// 4. `reroute` locks onto the user's previously chosen evacuation point so the target
//    does not jump while moving.
// 5. Runs 100% locally — no GPS coordinate ever leaves the device.

import Foundation

public struct RouterOptions: Sendable {
    public let hazardZone: AreaGeometry?
    public let walkSpeedFactor: (@Sendable (Double) -> Double)?

    public init(
        hazardZone: AreaGeometry? = nil,
        walkSpeedFactor: (@Sendable (Double) -> Double)? = nil
    ) {
        self.hazardZone = hazardZone
        self.walkSpeedFactor = walkSpeedFactor
    }
}

public final class EvacuationRouter: Sendable {
    /// Flat-ground walking pace (m/s) per docs/WALK-TIME-CALIBRATION.md.
    public static let defaultWalkSpeedMps: Double = 1.12
    /// Fixed 30 km/h driving comparison profile (m/s).
    public static let driveSpeedMps: Double = 30.0 / 3.6

    /// Rescaled Tobler's hiking function: flat ground = 1.0, peaks slightly downhill (-0.05),
    /// clamped to [0.2, 1.2] so DEM noise on short edges cannot make an edge free or impassable.
    public static func defaultWalkSpeedFactor(grade: Double) -> Double {
        max(0.2, min(1.2, exp(-3.5 * (abs(grade + 0.05) - 0.05))))
    }

    private struct PreparedEdge: Sendable {
        let edge: RoutingEdge
        let from: RoutingNode
        let to: RoutingNode
        let shape: [LngLat]
        let deeperM: Double
    }

    private struct Label: Sendable {
        let nodeId: String
        let seconds: Double
        let deeperM: Double
        let targetId: String
        let next: PreparedEdge?
    }

    /// Plain UTF-16/code-unit lexicographic comparison matching JS `a < b ? -1 : a > b ? 1 : 0`.
    private static func compareIds(_ a: String, _ b: String) -> Int {
        if a == b { return 0 }
        return a < b ? -1 : 1
    }

    private static func compareLabels(_ a: Label, _ b: Label) -> Int {
        if a.deeperM != b.deeperM { return a.deeperM < b.deeperM ? -1 : 1 }
        if a.seconds != b.seconds { return a.seconds < b.seconds ? -1 : 1 }
        let tCmp = compareIds(a.targetId, b.targetId)
        if tCmp != 0 { return tCmp }
        return compareIds(a.nodeId, b.nodeId)
    }

    /// Minimal binary min-heap for lazy-deletion Dijkstra.
    private struct MinHeap {
        private var items: [Label] = []

        mutating func push(_ label: Label) {
            var index = items.count
            items.append(label)
            while index > 0 {
                let parent = (index - 1) / 2
                if EvacuationRouter.compareLabels(items[parent], label) <= 0 { break }
                items[index] = items[parent]
                index = parent
            }
            items[index] = label
        }

        mutating func pop() -> Label? {
            guard !items.isEmpty else { return nil }
            let first = items[0]
            let last = items.removeLast()
            if items.isEmpty { return first }
            var index = 0
            while index * 2 + 1 < items.count {
                var child = index * 2 + 1
                if child + 1 < items.count && EvacuationRouter.compareLabels(items[child + 1], items[child]) < 0 {
                    child += 1
                }
                if EvacuationRouter.compareLabels(last, items[child]) <= 0 { break }
                items[index] = items[child]
                index = child
            }
            items[index] = last
            return first
        }
    }

    private let allNodes: [RoutingNode]
    private let incoming: [String: [PreparedEdge]]
    private let targets: [String: Label]
    private let targetsById: [String: Label]
    private let speedFactor: @Sendable (Double) -> Double

    private let nodesById: [String: RoutingNode]
    private let hazard: PolygonIndex?

    public convenience init(
        graph: RoutingGraph,
        safePoints: [SafePoint],
        options: RouterOptions = .init()
    ) {
        self.init(graph: graph, safePoints: safePoints, options: options, checkCancellation: {})
    }

    public convenience init(
        graph: RoutingGraph, safePoints: [SafePoint], options: RouterOptions,
        checkCancellation: () throws -> Void
    ) rethrows {
        try checkCancellation()
        var nodesById: [String: RoutingNode] = [:]
        var validNodes: [RoutingNode] = []
        for node in graph.nodes where Validation.isLngLat(node.coordinates) {
            nodesById[node.id] = node
            validNodes.append(node)
        }
        let hazard = options.hazardZone.map { PolygonIndex($0) }
        var cachedDepths: [String: Double] = [:]
        func depth(at point: LngLat) -> Double {
            guard let hazard, hazard.contains(point) else { return 0 }
            return hazard.distanceToBoundary(point) ?? 0
        }
        func nodeDepth(_ node: RoutingNode) -> Double {
            if let cached = cachedDepths[node.id] { return cached }
            let value = depth(at: node.coordinates)
            cachedDepths[node.id] = value
            return value
        }

        // Build reverse adjacency sorted by edge ID for deterministic tie-breaking.
        let sortedEdges = graph.edges.sorted { Self.compareIds($0.id, $1.id) < 0 }
        var incomingMap: [String: [PreparedEdge]] = [:]
        for edge in sortedEdges {
            try checkCancellation()
            guard let from = nodesById[edge.from],
                  let to = nodesById[edge.to],
                  edge.lengthM.isFinite && edge.lengthM > 0,
                  !edge.flags.contains(.closed) else {
                continue
            }
            var shape: [LngLat] = [from.coordinates]
            if let coords = edge.coordinates, coords.count > 2 {
                shape.append(contentsOf: coords[1..<(coords.count - 1)])
            }
            shape.append(to.coordinates)

            var deeperM: Double = 0
            if hazard != nil {
                var last = nodeDepth(from)
                for idx in 1..<shape.count {
                    let mid = Self.midpoint(shape[idx - 1], shape[idx])
                    let middleDepth = depth(at: mid)
                    let nextDepth = (idx == shape.count - 1) ? nodeDepth(to) : depth(at: shape[idx])
                    // 1 cm allowance ignores floating-point jitter between nearly equal depth samples.
                    deeperM += max(0.0, middleDepth - last - 0.01)
                    deeperM += max(0.0, nextDepth - middleDepth - 0.01)
                    last = nextDepth
                }
            }
            incomingMap[to.id, default: []].append(PreparedEdge(
                edge: edge,
                from: from,
                to: to,
                shape: shape,
                deeperM: deeperM
            ))
        }
        self.init(nodes: validNodes, nodesById: nodesById, incoming: incomingMap, hazard: hazard,
                  speedFactor: options.walkSpeedFactor ?? { @Sendable grade in Self.defaultWalkSpeedFactor(grade: grade) },
                  safePoints: safePoints)
    }

    /// A chosen destination changes only the search seeds. Share the immutable graph.
    public func retargeted(to safePoints: [SafePoint]) -> EvacuationRouter {
        EvacuationRouter(nodes: allNodes, nodesById: nodesById, incoming: incoming,
                         hazard: hazard, speedFactor: speedFactor, safePoints: safePoints)
    }

    private init(nodes validNodes: [RoutingNode], nodesById: [String: RoutingNode],
                 incoming: [String: [PreparedEdge]], hazard: PolygonIndex?,
                 speedFactor: @escaping @Sendable (Double) -> Double, safePoints: [SafePoint]) {
        self.allNodes = validNodes
        self.nodesById = nodesById
        self.incoming = incoming
        self.hazard = hazard
        self.speedFactor = speedFactor

        // Prepare target seeds from safe points.
        var targetMap: [String: Label] = [:]
        var byIdMap: [String: Label] = [:]
        for point in safePoints {
            guard Validation.isLngLat(point.coordinates) else { continue }
            let snappedNode: RoutingNode?
            if let nid = point.nodeId {
                snappedNode = nodesById[nid]
            } else {
                snappedNode = Self.snap(point.coordinates, nodes: validNodes)?.node
            }
            guard let node = snappedNode else { continue }
            // Computed boundary fallbacks inside the hazard zone must never be offered as targets.
            if let hazard, point.kind == .computedBoundaryNode,
               (hazard.contains(node.coordinates) || hazard.contains(point.coordinates)) {
                continue
            }
            let label = Label(nodeId: node.id, seconds: 0, deeperM: 0, targetId: point.id, next: nil)
            byIdMap[point.id] = label
            if let existing = targetMap[node.id] {
                if Self.compareLabels(label, existing) < 0 {
                    targetMap[node.id] = label
                }
            } else {
                targetMap[node.id] = label
            }
        }
        self.targets = targetMap
        self.targetsById = byIdMap
    }

    private static func snap(_ point: LngLat, nodes: [RoutingNode]) -> (node: RoutingNode, distanceM: Double)? {
        var best: (node: RoutingNode, distanceM: Double)?
        for node in nodes {
            let d = GeoMath.haversineDistance(point, node.coordinates)
            if let current = best {
                if d < current.distanceM || (d == current.distanceM && compareIds(node.id, current.node.id) < 0) {
                    best = (node, d)
                }
            } else {
                best = (node, d)
            }
        }
        return best
    }

    private static func midpoint(_ a: LngLat, _ b: LngLat) -> LngLat {
        let delta = ((b.lng - a.lng + 540.0).truncatingRemainder(dividingBy: 360.0) + 360.0).truncatingRemainder(dividingBy: 360.0) - 180.0
        let lng = ((a.lng + delta / 2.0 + 540.0).truncatingRemainder(dividingBy: 360.0) + 360.0).truncatingRemainder(dividingBy: 360.0) - 180.0
        return LngLat(lng, (a.lat + b.lat) / 2.0)
    }

    private static func bearing(from: LngLat, to: LngLat) -> Double {
        let lng = (to.lng - from.lng) * GeoMath.radians
        let lat1 = from.lat * GeoMath.radians
        let lat2 = to.lat * GeoMath.radians
        let east = sin(lng) * cos(lat2)
        let north = cos(lat1) * sin(lat2) - sin(lat1) * cos(lat2) * cos(lng)
        return atan2(east, north) / GeoMath.radians
    }

    private static func incomingBearing(_ entry: PreparedEdge) -> Double? {
        let junction = entry.to.coordinates
        for idx in stride(from: entry.shape.count - 2, through: 0, by: -1) {
            let pt = entry.shape[idx]
            if pt != junction {
                return bearing(from: pt, to: junction)
            }
        }
        return nil
    }

    private static func classifyTurn(before: Double?, after: Double?) -> RouteManeuver {
        guard let before, let after else { return .continue }
        let raw = (after - before + 540.0).truncatingRemainder(dividingBy: 360.0)
        let turn = (raw < 0 ? raw + 360.0 : raw) - 180.0
        if abs(turn) >= 150.0 { return .uTurn }
        if turn >= 35.0 { return .turnRight }
        if turn <= -35.0 { return .turnLeft }
        return .continue
    }

    private static func instructionText(maneuver: RouteManeuver, name: String?) -> String {
        let onto = name.map { " onto \($0)" } ?? ""
        switch maneuver {
        case .start: return name.map { "Start on \($0)." } ?? "Follow the route."
        case .turnRight: return "Turn right\(onto)."
        case .turnLeft: return "Turn left\(onto)."
        case .uTurn: return "Make a U-turn\(onto)."
        case .continue: return name.map { "Continue on \($0)." } ?? "Continue along the route."
        case .arrive: return "Arrive at the evacuation point."
        }
    }

    private static func normalizeBearing360(_ deg: Double) -> Double {
        let m = (deg + 360.0).truncatingRemainder(dividingBy: 360.0)
        return m < 0 ? m + 360.0 : m
    }

    private static func buildRouteDetails(
        start: RoutingNode,
        path: [PreparedEdge]
    ) -> (pathNodeIds: [String], coordinates: [LngLat], distanceM: Double, steps: [RouteStep]) {
        var pathNodeIds = [start.id]
        var coordinates = [start.coordinates]
        struct Hint {
            let maneuver: RouteManeuver
            let coordinates: LngLat
            let coordinateIndex: Int
            let instruction: String
            let name: String?
            let edgeName: String?
            let ref: String?
            let bearingBeforeDeg: Double?
            let bearingAfterDeg: Double?
            let atM: Double
        }
        var hints: [Hint] = []
        var distanceM: Double = 0
        var bearingBeforeDeg: Double? = nil

        for (idx, entry) in path.enumerated() {
            let previous = idx > 0 ? path[idx - 1] : nil
            let junction = entry.from.coordinates
            let afterPt = entry.shape.first(where: { $0 != junction })
            let bearingAfterDeg = afterPt.map { bearing(from: junction, to: $0) }
            let maneuver: RouteManeuver = previous != nil
                ? classifyTurn(before: bearingBeforeDeg, after: bearingAfterDeg)
                : .start
            let name = entry.edge.name
            let ref = entry.edge.ref
            if maneuver != .continue || name != previous?.edge.name || ref != previous?.edge.ref {
                hints.append(Hint(
                    maneuver: maneuver,
                    coordinates: junction,
                    coordinateIndex: coordinates.count - 1,
                    instruction: instructionText(maneuver: maneuver, name: name),
                    name: name,
                    edgeName: name,
                    ref: ref,
                    bearingBeforeDeg: bearingBeforeDeg.map(normalizeBearing360),
                    bearingAfterDeg: bearingAfterDeg.map(normalizeBearing360),
                    atM: distanceM
                ))
            }
            pathNodeIds.append(entry.to.id)
            for pt in entry.shape.dropFirst() {
                if pt != coordinates.last {
                    coordinates.append(pt)
                }
            }
            distanceM += entry.edge.lengthM
            bearingBeforeDeg = incomingBearing(entry)
        }

        hints.append(Hint(
            maneuver: .arrive,
            coordinates: coordinates.last ?? start.coordinates,
            coordinateIndex: coordinates.count - 1,
            instruction: instructionText(maneuver: .arrive, name: nil),
            name: nil,
            edgeName: nil,
            ref: nil,
            bearingBeforeDeg: bearingBeforeDeg.map(normalizeBearing360),
            bearingAfterDeg: nil,
            atM: distanceM
        ))

        let steps = hints.enumerated().map { idx, h in
            let nextAtM = idx + 1 < hints.count ? hints[idx + 1].atM : h.atM
            return RouteStep(
                maneuver: h.maneuver,
                coordinates: h.coordinates,
                coordinateIndex: h.coordinateIndex,
                distanceM: nextAtM - h.atM,
                instruction: h.instruction,
                name: h.name,
                edgeName: h.edgeName,
                ref: h.ref,
                bearingBeforeDeg: h.bearingBeforeDeg,
                bearingAfterDeg: h.bearingAfterDeg
            )
        }
        return (pathNodeIds, coordinates, distanceM, steps)
    }

    private func routeFrom(
        start: (node: RoutingNode, distanceM: Double),
        mode: TravelMode,
        avoidWater: Bool,
        closedEdgeIds: Set<String>,
        walkSpeedMps: Double?,
        seeds: [String: Label]
    ) -> RouteResult {
        if seeds.isEmpty { return .unreachable(snapDistanceM: start.distanceM) }
        let walkSpeed = walkSpeedMps ?? Self.defaultWalkSpeedMps
        if mode == .walk && (!walkSpeed.isFinite || walkSpeed <= 0) {
            return .unreachable(snapDistanceM: start.distanceM)
        }

        var labels = seeds
        var queue = MinHeap()
        for label in seeds.values {
            queue.push(label)
        }

        var settledStart: Label?
        while let current = queue.pop() {
            // Lazy deletion: skip stale heap entries superseded by a strictly better label.
            guard let stored = labels[current.nodeId],
                  stored.deeperM == current.deeperM,
                  stored.seconds == current.seconds,
                  stored.targetId == current.targetId else {
                continue
            }
            if current.nodeId == start.node.id {
                settledStart = current
                break
            }
            for entry in incoming[current.nodeId] ?? [] {
                let edge = entry.edge
                if !edge.modes.contains(mode)
                    || closedEdgeIds.contains(edge.id)
                    || (avoidWater && edge.flags.contains(.water)) {
                    continue
                }
                let grade = (entry.to.elevationM - entry.from.elevationM) / edge.lengthM
                let speed = (mode == .drive) ? Self.driveSpeedMps : walkSpeed * speedFactor(grade)
                guard speed.isFinite && speed > 0 else { continue }
                let seconds = current.seconds + edge.lengthM / speed
                guard seconds.isFinite else { continue }

                let candidate = Label(
                    nodeId: entry.from.id,
                    seconds: seconds,
                    deeperM: current.deeperM + entry.deeperM,
                    targetId: current.targetId,
                    next: entry
                )
                if let prev = labels[entry.from.id], Self.compareLabels(candidate, prev) >= 0 {
                    continue
                }
                labels[entry.from.id] = candidate
                queue.push(candidate)
            }
        }

        guard let settled = settledStart else {
            return .unreachable(snapDistanceM: start.distanceM)
        }

        var path: [PreparedEdge] = []
        var nextEdge = settled.next
        while let edge = nextEdge {
            path.append(edge)
            nextEdge = labels[edge.to.id]?.next
        }
        let details = Self.buildRouteDetails(start: start.node, path: path)
        return .ok(ComputedRoute(
            targetSafePointId: settled.targetId,
            pathNodeIds: details.pathNodeIds,
            coordinates: details.coordinates,
            distanceM: details.distanceM,
            etaSeconds: settled.seconds,
            snapDistanceM: start.distanceM,
            steps: details.steps
        ))
    }

    /// Computes the best evacuation route from `request.start` to any eligible evacuation point.
    public func route(_ request: RouteRequest) -> RouteResult {
        guard Validation.isLngLat(request.start),
              let start = Self.snap(request.start, nodes: allNodes) else {
            return .unreachable(snapDistanceM: nil)
        }
        return routeFrom(
            start: start,
            mode: request.mode,
            avoidWater: request.avoidWater ?? false,
            closedEdgeIds: Set(request.closedEdgeIds ?? []),
            walkSpeedMps: request.walkSpeedMps,
            seeds: targets
        )
    }

    /// Recomputes a route from a fresh GPS fix locked to the SAME target evacuation point
    /// as `previousRoute` so the user's destination never jumps mid-evacuation.
    public func reroute(
        previousRoute: ComputedRoute,
        fix: NavigationFix,
        mode: TravelMode,
        avoidWater: Bool = false,
        closedEdgeIds: [String] = [],
        walkSpeedMps: Double? = nil,
        maxSnapDistanceM: Double = 100
    ) -> RerouteResult {
        let pos = LngLat(fix.lon, fix.lat)
        guard Validation.isLngLat(pos) else {
            return .unreachable(reason: .invalidPosition, snapDistanceM: nil)
        }
        guard maxSnapDistanceM.isFinite && maxSnapDistanceM >= 0 else {
            return .unreachable(reason: .offGraph, snapDistanceM: nil)
        }
        guard let start = Self.snap(pos, nodes: allNodes), start.distanceM <= maxSnapDistanceM else {
            return .unreachable(reason: .offGraph, snapDistanceM: Self.snap(pos, nodes: allNodes)?.distanceM)
        }
        guard let target = targetsById[previousRoute.targetSafePointId] else {
            return .unreachable(reason: .noRoute, snapDistanceM: start.distanceM)
        }
        let result = routeFrom(
            start: start,
            mode: mode,
            avoidWater: avoidWater,
            closedEdgeIds: Set(closedEdgeIds),
            walkSpeedMps: walkSpeedMps,
            seeds: [target.nodeId: target]
        )
        switch result {
        case .ok(let route):
            return .ok(route)
        case .unreachable(let snapDistanceM):
            return .unreachable(reason: .noRoute, snapDistanceM: snapDistanceM)
        }
    }
}
