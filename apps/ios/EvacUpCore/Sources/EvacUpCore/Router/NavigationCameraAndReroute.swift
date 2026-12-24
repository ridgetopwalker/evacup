// Copyright 2026 RidgetopWalker LLC. Licensed under the Apache License, Version 2.0.
//
// Pure navigation camera bearing, follow-from-car viewport offset, and off-route reroute
// coordination logic for iOS — matching Web and Android parity.

import Foundation

public enum NavOrientationMode: String, Sendable, Equatable {
    case headingUp
    case northUp
}

public enum RerouteStatus: String, Sendable, Equatable {
    case idle
    case rerouting
    case failed
}

/// Pure camera bearing and car-perspective framing math for turn-by-turn navigation.
///
/// Entering navigation defaults to heading-up (car direction pointing up) with a 50°
/// tilted follow-from-car perspective and lower-viewport offset so the driver sees
/// the road ahead.
public enum NavCameraMath {
    public static let headingUpPitchDeg: Double = 50.0
    public static let headingUpAcrossDistanceM: Double = 420.0
    public static let northUpAcrossDistanceM: Double = 900.0
    public static let minGpsSpeedMps: Double = 1.5
    public static let minMovementM: Double = 4.0

    public static func normalizeBearing(_ deg: Double) -> Double {
        let m = deg.truncatingRemainder(dividingBy: 360.0)
        return m < 0 ? m + 360.0 : m
    }

    /// Forward initial bearing in degrees [0, 360) from `from` toward `to`, or nil if identical.
    public static func bearingBetween(from: LngLat, to: LngLat) -> Double? {
        if from.lng == to.lng && from.lat == to.lat { return nil }
        let lat1 = from.lat * GeoMath.radians
        let lat2 = to.lat * GeoMath.radians
        let dLon = (to.lng - from.lng) * GeoMath.radians
        let y = sin(dLon) * cos(lat2)
        let x = cos(lat1) * sin(lat2) - sin(lat1) * cos(lat2) * cos(dLon)
        if x == 0 && y == 0 { return nil }
        return normalizeBearing(atan2(y, x) / GeoMath.radians)
    }

    /// Forward bearing along the active route polyline segment nearest `position`
    /// (or the first non-zero segment when no fix has arrived yet).
    public static func routeSegmentBearing(coordinates: [LngLat], position: LngLat?) -> Double? {
        guard coordinates.count >= 2 else { return nil }
        guard let pos = position else {
            for i in 0..<(coordinates.count - 1) {
                if let b = bearingBetween(from: coordinates[i], to: coordinates[i + 1]) { return b }
            }
            return nil
        }
        var bestIdx = 0
        var bestDistSq = Double.infinity
        let cosLat = cos(pos.lat * GeoMath.radians)
        for i in 0..<(coordinates.count - 1) {
            let a = coordinates[i]
            let b = coordinates[i + 1]
            let dx = (b.lng - a.lng) * cosLat
            let dy = b.lat - a.lat
            let lenSq = dx * dx + dy * dy
            if lenSq <= 0 { continue }
            let px = (pos.lng - a.lng) * cosLat
            let py = pos.lat - a.lat
            let t = max(0.0, min(1.0, (px * dx + py * dy) / lenSq))
            let cx = px - t * dx
            let cy = py - t * dy
            let dSq = cx * cx + cy * cy
            if dSq < bestDistSq {
                bestDistSq = dSq
                bestIdx = i
            }
        }
        return bearingBetween(from: coordinates[bestIdx], to: coordinates[bestIdx + 1])
    }

    /// Resolves camera bearing in heading-up mode:
    /// 1. Valid GPS course when moving >= minGpsSpeedMps.
    /// 2. Movement vector between recent fixes when displacement >= minMovementM.
    /// 3. Valid GPS course when speed is unavailable.
    /// 4. Active route segment bearing so starting/stationary navigation faces forward up the road.
    /// 5. Last known bearing so stopping never snaps back to 0° north.
    public static func resolveNavigationBearing(
        gpsCourseDeg: Double?,
        speedMps: Double?,
        previousPosition: LngLat?,
        currentPosition: LngLat?,
        routeCoordinates: [LngLat],
        fallbackBearingDeg: Double?
    ) -> Double? {
        let validGps = gpsCourseDeg.map { $0.isFinite && $0 >= 0 } ?? false
        let hasSpeed = speedMps.map { $0.isFinite && $0 >= 0 } ?? false
        if validGps, hasSpeed, let s = speedMps, s >= minGpsSpeedMps, let c = gpsCourseDeg {
            return normalizeBearing(c)
        }
        if let prev = previousPosition, let cur = currentPosition {
            if GeoMath.haversineDistance(prev, cur) >= minMovementM,
               let vec = bearingBetween(from: prev, to: cur) {
                return vec
            }
        }
        if validGps, !hasSpeed, let c = gpsCourseDeg {
            return normalizeBearing(c)
        }
        if let seg = routeSegmentBearing(coordinates: routeCoordinates, position: currentPosition) {
            return seg
        }
        if let fb = fallbackBearingDeg, fb.isFinite {
            return normalizeBearing(fb)
        }
        return nil
    }

    /// Top content inset in points for follow-from-car perspective.
    /// Pushes the user/car marker into the lower ~29% of the screen in heading-up mode; 0 in north-up.
    public static func carTopPaddingPt(mapHeightPt: Double, mode: NavOrientationMode) -> Double {
        guard mode == .headingUp, mapHeightPt.isFinite, mapHeightPt > 0 else { return 0 }
        return (mapHeightPt * 0.42).rounded()
    }
}

/// Cooldown + in-flight deduplication controller for automatic off-route rerouting.
public final class RerouteController {
    public static let defaultCooldownMs: Int64 = 5_000

    private let cooldownMs: Int64
    private let nowMs: () -> Int64
    private var inFlight = false
    private var lastAttemptAtMs: Int64 = Int64.min / 4
    private var generation: UInt64 = 0
    public private(set) var status: RerouteStatus = .idle

    public init(
        cooldownMs: Int64 = defaultCooldownMs,
        nowMs: @escaping () -> Int64 = { Int64(Date().timeIntervalSince1970 * 1000) }
    ) {
        self.cooldownMs = cooldownMs
        self.nowMs = nowMs
    }

    public var isInFlight: Bool { inFlight }

    /// Returns a generation token when a reroute may begin, or nil if skipped.
    public func tryBegin(manual: Bool = false) -> UInt64? {
        if inFlight { return nil }
        let now = nowMs()
        if !manual && (now - lastAttemptAtMs) < cooldownMs { return nil }
        inFlight = true
        lastAttemptAtMs = now
        status = .rerouting
        return generation
    }

    /// Records completion; returns false if reset() invalidated this in-flight attempt.
    @discardableResult
    public func finish(token: UInt64, succeeded: Bool) -> Bool {
        guard token == generation else { return false }
        inFlight = false
        status = succeeded ? .idle : .failed
        return true
    }

    public func markOnRoute() {
        if !inFlight { status = .idle }
    }

    public func reset() {
        generation &+= 1
        inFlight = false
        lastAttemptAtMs = Int64.min / 4
        status = .idle
    }
}

/// Two-stage offline reroute helper: tries standard 100 m road snap first, then falls back
/// to a 500 m snap on `off-graph` toward the same evacuation destination.
public enum RouterRerouteHelper {
    public static let standardSnapM: Double = 100.0
    public static let fallbackSnapM: Double = 500.0

    public static func rerouteWithFallback(
        router: EvacuationRouter,
        previousRoute: ComputedRoute,
        fix: NavigationFix,
        mode: TravelMode,
        avoidWater: Bool = false
    ) -> RerouteResult {
        let first = router.reroute(
            previousRoute: previousRoute,
            fix: fix,
            mode: mode,
            avoidWater: avoidWater,
            maxSnapDistanceM: standardSnapM
        )
        if case .ok = first { return first }
        if case .unreachable(let reason, _) = first, reason == .offGraph {
            return router.reroute(
                previousRoute: previousRoute,
                fix: fix,
                mode: mode,
                avoidWater: avoidWater,
                maxSnapDistanceM: fallbackSnapM
            )
        }
        return first
    }
}
