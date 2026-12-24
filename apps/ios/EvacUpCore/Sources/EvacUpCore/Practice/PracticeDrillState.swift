// Copyright 2026 RidgetopWalker LLC. Licensed under the Apache License, Version 2.0.

import Foundation

/// Simplified 3-beat Practice evacuation drill stages (Sean, 2026-12-21):
///   setup    clean one-tap Start screen (compact start picker, Walk/Drive toggle, Start practice)
///   warning  Beat 1 — crisp Practice Warning card
///   route    Beat 2 — live Practice Route mirroring real Navigation mode
///   arrival  Beat 3 — Arrived Safe summary card with Practice again & Done
///
/// Strictly in-memory: never modifies real alert, GPS, or active navigation state.
public enum PracticeStage: Equatable, Sendable {
    case setup
    case warning
    case route
    case arrival
}

public struct PracticeStartOption: Identifiable, Equatable, Sendable {
    public let id: String
    public let label: String
    public let coordinates: LngLat
    public let isCurrentLocation: Bool

    public init(id: String, label: String, coordinates: LngLat, isCurrentLocation: Bool = false) {
        self.id = id
        self.label = label
        self.coordinates = coordinates
        self.isCurrentLocation = isCurrentLocation
    }
}

public enum PracticeDrillLogic {
    /// Default start spot: current location when inside area bounds, else place matching the area's town name, else first option.
    public static func defaultStartID(options: [PracticeStartOption], areaName: String) -> String {
        if let current = options.first(where: { $0.isCurrentLocation }) {
            return current.id
        }
        let prefix = areaName.split(separator: ",").first.map { String($0).trimmingCharacters(in: .whitespaces).lowercased() } ?? ""
        if !prefix.isEmpty, let match = options.first(where: { $0.label.trimmingCharacters(in: .whitespaces).lowercased() == prefix }) {
            return match.id
        }
        return options.first?.id ?? ""
    }

    /// Interpolated simulated marker position along the route for the given step index.
    public static func stepPositionAlongRoute(route: ComputedRoute, stepIndex: Int) -> LngLat {
        let steps = route.steps
        let geom = route.coordinates
        guard !geom.isEmpty else { return LngLat(lng: 0, lat: 0) }
        guard !steps.isEmpty else { return geom[0] }
        let clamped = max(0, min(stepIndex, steps.count - 1))
        if geom.count >= 2 {
            let frac = steps.count <= 1 ? 0.0 : Double(clamped) / Double(steps.count - 1)
            let idx = max(0, min(geom.count - 1, Int((frac * Double(geom.count - 1)).rounded())))
            return geom[idx]
        }
        return geom[0]
    }

    /// Forward bearing in degrees [0, 360) for the practice camera at the given step.
    public static func stepBearingAlongRoute(route: ComputedRoute, stepIndex: Int) -> Double {
        let pos = stepPositionAlongRoute(route: route, stepIndex: stepIndex)
        return NavCameraMath.routeSegmentBearing(coordinates: route.coordinates, position: pos) ?? 0
    }

    /// Next stage & step index when tapping Next turn.
    public static func advanceStep(stepIndex: Int, totalSteps: Int) -> (PracticeStage, Int) {
        let safeTotal = max(1, totalSteps)
        if stepIndex + 1 < safeTotal {
            return (.route, stepIndex + 1)
        }
        return (.arrival, safeTotal - 1)
    }

    /// Previous step index when tapping Previous.
    public static func previousStep(stepIndex: Int) -> Int {
        max(0, stepIndex - 1)
    }
}
