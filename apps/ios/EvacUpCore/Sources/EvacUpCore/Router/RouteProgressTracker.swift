// Copyright 2026 RidgetopWalker LLC. Licensed under the Apache License, Version 2.0.
//
// Live turn-by-turn route progress tracker.
//
// Tracks snapped position along the route, distance to next turn, remaining ETA,
// off-route state with hysteresis (3 fixes > 30m + accuracy to enter; 2 fixes <= 20m
// including accuracy to exit), and latched arrival (within 25m on final approach).
//
// All computation runs strictly on-device; GPS fixes are never stored or transmitted.

import Foundation

public enum RouteProgressError: Error, LocalizedError, Sendable {
    case invalidRoute(String)
    case invalidThresholds(String)
    case invalidFix(String)

    public var errorDescription: String? {
        switch self {
        case .invalidRoute(let m): return m
        case .invalidThresholds(let m): return m
        case .invalidFix(let m): return m
        }
    }
}

public final class RouteProgressTracker {
    private struct ManeuverPoint {
        let vertex: Int
        let atM: Double
    }

    private struct LegSegment {
        let from: LngLat
        let to: LngLat
        let deltaLng: Double
        let startM: Double
        let distanceM: Double
    }

    private let route: ComputedRoute
    private let options: RouteProgressOptions
    private let maneuvers: [ManeuverPoint]
    private let segments: [LegSegment]
    private let destination: LngLat

    private var offRoute = false
    private var consecutive = 0
    private var nearDestinationFixes = 0
    private var arrived = false
    private var lastAlongM: Double = 0

    public init(route: ComputedRoute, options: RouteProgressOptions = .init()) throws {
        guard !route.coordinates.isEmpty, !route.steps.isEmpty else {
            throw RouteProgressError.invalidRoute("Expected a complete route")
        }
        guard options.offRouteEnterM.isFinite && options.offRouteEnterM > 0,
              options.offRouteExitM.isFinite && options.offRouteExitM > 0,
              options.arrivalRadiusM.isFinite && options.arrivalRadiusM > 0,
              options.offRouteExitM < options.offRouteEnterM,
              options.offRouteEnterFixes > 0,
              options.offRouteExitFixes > 0 else {
            throw RouteProgressError.invalidThresholds("Invalid route progress thresholds")
        }

        // Resolve each maneuver's vertex index and cumulative distance along the route.
        var vertex = 0
        var atM: Double = 0
        var computedManeuvers: [ManeuverPoint] = []
        for (stepIdx, step) in route.steps.enumerated() {
            let firstMatch = (stepIdx > 0 && route.steps[stepIdx - 1].distanceM > 0) ? vertex + 1 : vertex
            let resolvedIndex: Int?
            if let explicit = step.coordinateIndex {
                resolvedIndex = explicit
            } else {
                resolvedIndex = route.coordinates.enumerated().first(where: { idx, pt in
                    idx >= firstMatch && pt == step.coordinates
                })?.offset
            }
            guard let idx = resolvedIndex, idx >= vertex, idx < route.coordinates.count else {
                throw RouteProgressError.invalidRoute("Maneuver does not match ordered route coordinates")
            }
            vertex = idx
            computedManeuvers.append(ManeuverPoint(vertex: vertex, atM: atM))
            atM += step.distanceM
        }

        // Precompute rescaled segments so leg lengths match the router's graph step distances.
        var computedSegments: [LegSegment] = []
        if computedManeuvers.count > 1 {
            for idx in 0..<(computedManeuvers.count - 1) {
                let m = computedManeuvers[idx]
                let next = computedManeuvers[idx + 1]
                var rawParts: [(from: LngLat, to: LngLat, deltaLng: Double, lengthM: Double)] = []
                var shapeLengthM: Double = 0
                if m.vertex < next.vertex {
                    for v in m.vertex..<next.vertex {
                        let from = route.coordinates[v]
                        let to = route.coordinates[v + 1]
                        let len = GeoMath.haversineDistance(from, to)
                        rawParts.append((from, to, GeoMath.wrapLongitude(to.lng - from.lng), len))
                        shapeLengthM += len
                    }
                }
                let scale = shapeLengthM > 0 ? route.steps[idx].distanceM / shapeLengthM : 0
                var startM = m.atM
                for part in rawParts {
                    let distM = part.lengthM * scale
                    computedSegments.append(LegSegment(
                        from: part.from,
                        to: part.to,
                        deltaLng: part.deltaLng,
                        startM: startM,
                        distanceM: distM
                    ))
                    startM += distM
                }
            }
        }

        self.route = route
        self.options = options
        self.maneuvers = computedManeuvers
        self.segments = computedSegments
        self.destination = route.coordinates.last!
    }

    /// Processes one fresh GPS fix and returns the updated navigation snapshot.
    /// Arrival latches for the lifetime of this tracker (create a new tracker after rerouting).
    public func update(fix: NavigationFix) throws -> RouteProgressSnapshot {
        let position = LngLat(fix.lon, fix.lat)
        guard Validation.isLngLat(position), fix.accuracyM.isFinite && fix.accuracyM >= 0 else {
            throw RouteProgressError.invalidFix("Invalid navigation fix")
        }

        let destinationDistanceM = GeoMath.haversineDistance(position, destination)
        let longitudeScale = cos(fix.lat * GeoMath.radians)

        var nearestPos = destination
        var nearestAlongM = route.distanceM
        var nearestDistM = destinationDistanceM

        for seg in segments {
            let x = seg.deltaLng * longitudeScale
            let y = seg.to.lat - seg.from.lat
            let squaredLength = x * x + y * y
            if squaredLength == 0 { continue }
            let offsetX = GeoMath.wrapLongitude(fix.lon - seg.from.lng) * longitudeScale
            let offsetY = fix.lat - seg.from.lat
            let fraction = max(0.0, min(1.0, (offsetX * x + offsetY * y) / squaredLength))
            let snapped: LngLat
            if fraction == 0 {
                snapped = seg.from
            } else if fraction == 1 {
                snapped = seg.to
            } else {
                snapped = LngLat(GeoMath.wrapLongitude(seg.from.lng + fraction * seg.deltaLng), seg.from.lat + fraction * y)
            }
            let separationM = GeoMath.haversineDistance(position, snapped)
            let alongM = seg.startM + fraction * seg.distanceM
            let diff = separationM - nearestDistM
            // Tie-break self-crossing routes by choosing the candidate nearest our previous progress.
            if diff < -1e-6 || (abs(diff) <= 1e-6 && abs(alongM - lastAlongM) < abs(nearestAlongM - lastAlongM)) {
                nearestPos = snapped
                nearestAlongM = alongM
                nearestDistM = separationM
            }
        }

        // Off-route hysteresis: enter gives GPS accuracy benefit of the doubt; exit requires full accuracy circle inside.
        let pastThreshold = offRoute
            ? (nearestDistM + fix.accuracyM <= options.offRouteExitM)
            : (nearestDistM > options.offRouteEnterM + fix.accuracyM)
        consecutive = pastThreshold ? consecutive + 1 : 0
        if consecutive >= (offRoute ? options.offRouteExitFixes : options.offRouteEnterFixes) {
            offRoute.toggle()
            consecutive = 0
        }

        lastAlongM = max(0.0, min(route.distanceM, nearestAlongM))

        // Arrival latches permanently for this route.
        let onFinalApproach = (route.distanceM - lastAlongM <= options.arrivalRadiusM)
        let nearDestination = onFinalApproach
            && destinationDistanceM <= options.arrivalRadiusM / 2.0
            && fix.accuracyM <= options.arrivalRadiusM * 2.0
        nearDestinationFixes = nearDestination ? nearDestinationFixes + 1 : 0
        if (onFinalApproach && destinationDistanceM + fix.accuracyM <= options.arrivalRadiusM)
            || nearDestinationFixes >= 3 {
            arrived = true
        }

        let alongRouteDistanceM = arrived ? route.distanceM : lastAlongM
        let distanceRemainingM = route.distanceM - alongRouteDistanceM
        let nextIndex = maneuvers.firstIndex(where: { $0.atM - alongRouteDistanceM > 1e-6 })
        let stepIndex = nextIndex ?? (maneuvers.count - 1)
        let timeRemainingSeconds = route.distanceM > 0
            ? route.etaSeconds * distanceRemainingM / route.distanceM
            : 0.0

        return RouteProgressSnapshot(
            stepIndex: stepIndex,
            distanceToNextManeuverM: max(0.0, maneuvers[stepIndex].atM - alongRouteDistanceM),
            distanceRemainingM: distanceRemainingM,
            timeRemainingSeconds: timeRemainingSeconds,
            snappedPosition: arrived ? destination : nearestPos,
            alongRouteDistanceM: alongRouteDistanceM,
            offRouteDistanceM: nearestDistM,
            offRoute: !arrived && offRoute,
            arrived: arrived
        )
    }
}
