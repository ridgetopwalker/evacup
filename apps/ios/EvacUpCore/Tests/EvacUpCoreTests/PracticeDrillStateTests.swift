// Copyright 2026 RidgetopWalker LLC. Licensed under the Apache License, Version 2.0.

import XCTest
@testable import EvacUpCore

final class PracticeDrillStateTests: XCTestCase {
    func testDefaultStartPrefersCurrentLocationThenAreaTownThenFirst() {
        let bay = PracticeStartOption(id: "bay", label: "Bay Center", coordinates: LngLat(lng: -123.95, lat: 46.63))
        let lb = PracticeStartOption(id: "lb", label: "Long Beach", coordinates: LngLat(lng: -124.05, lat: 46.35))
        let cur = PracticeStartOption(id: "current", label: "My current location", coordinates: LngLat(lng: -124.04, lat: 46.49), isCurrentLocation: true)

        XCTAssertEqual(PracticeDrillLogic.defaultStartID(options: [cur, bay, lb], areaName: "Long Beach, Washington"), "current")
        XCTAssertEqual(PracticeDrillLogic.defaultStartID(options: [bay, lb], areaName: "Long Beach, Washington"), "lb")
        XCTAssertEqual(PracticeDrillLogic.defaultStartID(options: [bay, lb], areaName: "Seaside, Oregon"), "bay")
    }

    func testStepProgressionMovesMarkerComputesBearingAndArrives() {
        let route = ComputedRoute(
            targetSafePointId: "sp-1",
            pathNodeIds: ["n1", "n2", "n3"],
            coordinates: [
                LngLat(lng: -124.05, lat: 46.35),
                LngLat(lng: -124.04, lat: 46.36),
                LngLat(lng: -124.03, lat: 46.37)
            ],
            distanceM: 400,
            etaSeconds: 300,
            snapDistanceM: 5,
            steps: [
                RouteStep(maneuver: .start, coordinates: LngLat(lng: -124.05, lat: 46.35), distanceM: 200, instruction: "Head northeast"),
                RouteStep(maneuver: .turnRight, coordinates: LngLat(lng: -124.04, lat: 46.36), distanceM: 200, instruction: "Turn right"),
                RouteStep(maneuver: .arrive, coordinates: LngLat(lng: -124.03, lat: 46.37), distanceM: 0, instruction: "Arrive at high ground")
            ]
        )

        XCTAssertEqual(PracticeDrillLogic.stepPositionAlongRoute(route: route, stepIndex: 0), LngLat(lng: -124.05, lat: 46.35))
        XCTAssertEqual(PracticeDrillLogic.stepPositionAlongRoute(route: route, stepIndex: 1), LngLat(lng: -124.04, lat: 46.36))
        XCTAssertEqual(PracticeDrillLogic.stepPositionAlongRoute(route: route, stepIndex: 2), LngLat(lng: -124.03, lat: 46.37))

        let bearing = PracticeDrillLogic.stepBearingAlongRoute(route: route, stepIndex: 0)
        XCTAssertTrue(bearing >= 0 && bearing <= 90, "Expected northeast bearing, got \(bearing)")

        let step1 = PracticeDrillLogic.advanceStep(stepIndex: 0, totalSteps: 3)
        XCTAssertEqual(step1.0, .route)
        XCTAssertEqual(step1.1, 1)

        let step2 = PracticeDrillLogic.advanceStep(stepIndex: 1, totalSteps: 3)
        XCTAssertEqual(step2.0, .route)
        XCTAssertEqual(step2.1, 2)

        let arrive = PracticeDrillLogic.advanceStep(stepIndex: 2, totalSteps: 3)
        XCTAssertEqual(arrive.0, .arrival)
        XCTAssertEqual(arrive.1, 2)

        XCTAssertEqual(PracticeDrillLogic.previousStep(stepIndex: 0), 0)
        XCTAssertEqual(PracticeDrillLogic.previousStep(stepIndex: 2), 1)
    }
}
