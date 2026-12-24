// Copyright 2026 RidgetopWalker LLC. Licensed under the Apache License, Version 2.0.

import XCTest
@testable import EvacUpCore

final class NavigationCameraAndRerouteTests: XCTestCase {

    func testBearingResolutionPrioritizesGpsCourseThenMovementVectorThenRouteSegment() {
        let eastRoute = [LngLat(lng: -124.05, lat: 46.35), LngLat(lng: -124.04, lat: 46.35)]

        let moving = NavCameraMath.resolveNavigationBearing(
            gpsCourseDeg: 135.0,
            speedMps: 6.5,
            previousPosition: nil,
            currentPosition: LngLat(lng: -124.05, lat: 46.35),
            routeCoordinates: eastRoute,
            fallbackBearingDeg: nil
        )
        XCTAssertNotNil(moving)
        XCTAssertEqual(moving!, 135.0, accuracy: 0.5)

        // Slow moving with > 4 m northward movement -> movement vector (~0°) wins over noisy GPS course
        let slow = NavCameraMath.resolveNavigationBearing(
            gpsCourseDeg: 220.0,
            speedMps: 0.3,
            previousPosition: LngLat(lng: -124.05, lat: 46.35),
            currentPosition: LngLat(lng: -124.05, lat: 46.3501),
            routeCoordinates: eastRoute,
            fallbackBearingDeg: nil
        )
        XCTAssertNotNil(slow)
        XCTAssertEqual(slow!, 0.0, accuracy: 1.0)

        // Stationary on start -> falls back to route segment bearing (~90° east)
        let stationary = NavCameraMath.resolveNavigationBearing(
            gpsCourseDeg: nil,
            speedMps: 0.0,
            previousPosition: nil,
            currentPosition: LngLat(lng: -124.05, lat: 46.35),
            routeCoordinates: eastRoute,
            fallbackBearingDeg: nil
        )
        XCTAssertNotNil(stationary)
        XCTAssertEqual(stationary!, 90.0, accuracy: 1.0)
    }

    func testCarPerspectivePaddingAppliesOnlyInHeadingUpMode() {
        XCTAssertEqual(NavCameraMath.carTopPaddingPt(mapHeightPt: 600, mode: .headingUp), 252)
        XCTAssertEqual(NavCameraMath.carTopPaddingPt(mapHeightPt: 600, mode: .northUp), 0)
    }

    func testRerouteControllerEnforcesCooldownSingleInFlightManualBypassAndReset() {
        var now: Int64 = 10_000
        let ctrl = RerouteController(cooldownMs: 5_000, nowMs: { now })

        let t1 = ctrl.tryBegin(manual: false)
        XCTAssertNotNil(t1)
        XCTAssertEqual(ctrl.status, .rerouting)
        XCTAssertNil(ctrl.tryBegin(manual: false))
        XCTAssertNil(ctrl.tryBegin(manual: true))

        XCTAssertTrue(ctrl.finish(token: t1!, succeeded: false))
        XCTAssertEqual(ctrl.status, .failed)

        now += 2_000
        XCTAssertNil(ctrl.tryBegin(manual: false))
        let t2 = ctrl.tryBegin(manual: true)
        XCTAssertNotNil(t2)
        XCTAssertTrue(ctrl.finish(token: t2!, succeeded: true))
        XCTAssertEqual(ctrl.status, .idle)

        now += 5_000
        let t3 = ctrl.tryBegin(manual: false)
        XCTAssertNotNil(t3)

        ctrl.reset()
        XCTAssertFalse(ctrl.finish(token: t3!, succeeded: true))
        XCTAssertEqual(ctrl.status, .idle)
    }

    func testOffRouteHysteresisTriggersRerouteAndTwoStageSnapRecovers() throws {
        let nodes = [
            RoutingNode(id: "A", coordinates: LngLat(lng: -124.0500, lat: 46.3500), elevationM: 5),
            RoutingNode(id: "B", coordinates: LngLat(lng: -124.0450, lat: 46.3500), elevationM: 15),
            RoutingNode(id: "C", coordinates: LngLat(lng: -124.0400, lat: 46.3500), elevationM: 35),
            RoutingNode(id: "D", coordinates: LngLat(lng: -124.0450, lat: 46.3520), elevationM: 18),
        ]
        let edges = [
            RoutingEdge(id: "e1", from: "A", to: "B", lengthM: 385, modes: [.walk, .drive], flags: [], name: "Main St"),
            RoutingEdge(id: "e2", from: "B", to: "C", lengthM: 385, modes: [.walk, .drive], flags: [], name: "Main St"),
            RoutingEdge(id: "e3", from: "D", to: "B", lengthM: 222, modes: [.walk, .drive], flags: [], name: "North Ave"),
            RoutingEdge(id: "e4", from: "D", to: "C", lengthM: 445, modes: [.walk, .drive], flags: [], name: "Hill Rd"),
        ]
        let graph = RoutingGraph(nodes: nodes, edges: edges)
        let sp = SafePoint(id: "sp-1", name: "Hill Top", kind: .assemblyArea, coordinates: LngLat(lng: -124.0400, lat: 46.3500), sourceId: "test")
        let router = try EvacuationRouter(graph: graph, safePoints: [sp])

        let initial = router.route(RouteRequest(start: LngLat(lng: -124.0500, lat: 46.3500), mode: .walk))
        guard case .ok(let initialOk) = initial else {
            return XCTFail("Expected initial route to succeed")
        }

        let tracker = try RouteProgressTracker(route: initialOk)
        let offFix = NavigationFix(lat: 46.3516, lon: -124.0470, accuracyM: 5.0)
        XCTAssertFalse(try tracker.update(fix: offFix).offRoute)
        XCTAssertFalse(try tracker.update(fix: offFix).offRoute)
        XCTAssertTrue(try tracker.update(fix: offFix).offRoute)

        let rerouted = RouterRerouteHelper.rerouteWithFallback(
            router: router,
            previousRoute: initialOk,
            fix: offFix,
            mode: .walk
        )
        guard case .ok(let newRoute) = rerouted else {
            return XCTFail("Expected fallback reroute to succeed, got \(rerouted)")
        }
        XCTAssertEqual(newRoute.targetSafePointId, "sp-1")
    }
}
