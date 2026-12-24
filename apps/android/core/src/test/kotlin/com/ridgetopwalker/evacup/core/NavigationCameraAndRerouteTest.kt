/*
 * Copyright 2026 RidgetopWalker LLC
 * Licensed under the Apache License, Version 2.0.
 */
package com.ridgetopwalker.evacup.core

import com.ridgetopwalker.evacup.core.router.NavCameraMath
import com.ridgetopwalker.evacup.core.router.NavOrientationMode
import com.ridgetopwalker.evacup.core.router.RerouteController
import com.ridgetopwalker.evacup.core.router.RerouteStatus
import com.ridgetopwalker.evacup.core.router.RouteProgressTracker
import com.ridgetopwalker.evacup.core.router.Router
import com.ridgetopwalker.evacup.core.router.RouterRerouteHelper
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class NavigationCameraAndRerouteTest {

    @Test
    fun bearingResolutionPrioritizesGpsCourseThenMovementVectorThenRouteSegment() {
        val eastRoute = listOf(LngLat(-124.05, 46.35), LngLat(-124.04, 46.35))

        // Fast moving with valid GPS course -> GPS course wins
        val moving = NavCameraMath.resolveNavigationBearing(
            gpsBearingDeg = 135.0,
            speedMps = 6.5,
            previousPosition = null,
            currentPosition = LngLat(-124.05, 46.35),
            routeCoordinates = eastRoute,
            fallbackBearingDeg = null,
        )
        assertEquals(135.0, moving!!, 0.5)

        // Slow moving (below 1.5 m/s) with > 4 m movement -> movement vector wins (north ~0 deg)
        val slow = NavCameraMath.resolveNavigationBearing(
            gpsBearingDeg = 220.0,
            speedMps = 0.3,
            previousPosition = LngLat(-124.05, 46.35),
            currentPosition = LngLat(-124.05, 46.3501),
            routeCoordinates = eastRoute,
            fallbackBearingDeg = null,
        )
        assertEquals(0.0, slow!!, 1.0)

        // Stationary at start -> falls back to route segment bearing (east ~90 deg)
        val stationary = NavCameraMath.resolveNavigationBearing(
            gpsBearingDeg = null,
            speedMps = 0.0,
            previousPosition = null,
            currentPosition = LngLat(-124.05, 46.35),
            routeCoordinates = eastRoute,
            fallbackBearingDeg = null,
        )
        assertEquals(90.0, stationary!!, 1.0)
    }

    @Test
    fun carPerspectivePaddingAppliesOnlyInHeadingUpMode() {
        assertEquals(420, NavCameraMath.carTopPaddingPx(1000, NavOrientationMode.HEADING_UP))
        assertEquals(0, NavCameraMath.carTopPaddingPx(1000, NavOrientationMode.NORTH_UP))
    }

    @Test
    fun rerouteControllerEnforcesCooldownSingleInFlightManualBypassAndReset() {
        var now = 10_000L
        val ctrl = RerouteController(cooldownMs = 5_000L, nowMs = { now })

        val t1 = ctrl.tryBegin(manual = false)
        assertNotNull(t1)
        assertEquals(RerouteStatus.REROUTING, ctrl.status)
        assertNull(ctrl.tryBegin(manual = false))
        assertNull(ctrl.tryBegin(manual = true))

        assertTrue(ctrl.finish(t1!!, succeeded = false))
        assertEquals(RerouteStatus.FAILED, ctrl.status)

        // Within cooldown: auto blocked, manual allowed
        now += 2_000L
        assertNull(ctrl.tryBegin(manual = false))
        val t2 = ctrl.tryBegin(manual = true)
        assertNotNull(t2)
        assertTrue(ctrl.finish(t2!!, succeeded = true))
        assertEquals(RerouteStatus.IDLE, ctrl.status)

        // After cooldown: auto allowed again
        now += 5_000L
        val t3 = ctrl.tryBegin(manual = false)
        assertNotNull(t3)

        // Reset invalidates in-flight token
        ctrl.reset()
        assertFalse(ctrl.finish(t3!!, succeeded = true))
        assertEquals(RerouteStatus.IDLE, ctrl.status)
    }

    @Test
    fun offRouteHysteresisTriggersRerouteAndTwoStageSnapRecovers() {
        val nodes = listOf(
            RoutingNode(id = "A", coordinates = LngLat(-124.0500, 46.3500), elevationM = 5.0),
            RoutingNode(id = "B", coordinates = LngLat(-124.0450, 46.3500), elevationM = 15.0),
            RoutingNode(id = "C", coordinates = LngLat(-124.0400, 46.3500), elevationM = 35.0),
            RoutingNode(id = "D", coordinates = LngLat(-124.0450, 46.3520), elevationM = 18.0),
        )
        val edges = listOf(
            RoutingEdge(id = "e1", from = "A", to = "B", lengthM = 385.0, modes = listOf("walk", "drive"), flags = emptyList(), name = "Main St"),
            RoutingEdge(id = "e2", from = "B", to = "C", lengthM = 385.0, modes = listOf("walk", "drive"), flags = emptyList(), name = "Main St"),
            RoutingEdge(id = "e3", from = "D", to = "B", lengthM = 222.0, modes = listOf("walk", "drive"), flags = emptyList(), name = "North Ave"),
            RoutingEdge(id = "e4", from = "D", to = "C", lengthM = 445.0, modes = listOf("walk", "drive"), flags = emptyList(), name = "Hill Rd"),
        )
        val graph = RoutingGraph(nodes = nodes, edges = edges)
        val safePoint = SafePoint(id = "sp-1", kind = "assembly-area", coordinates = LngLat(-124.0400, 46.3500), sourceId = "test", name = "Hill Top")
        val router = Router(graph, listOf(safePoint))

        val initial = router.route(RouteRequest(start = LngLat(-124.0500, 46.3500), mode = "walk"))
        assertTrue(initial is RouteResult.Ok)
        val initialOk = initial as RouteResult.Ok

        val tracker = RouteProgressTracker(initialOk)
        val offFix = GpsFix(lat = 46.3516, lon = -124.0470, accuracyM = 5.0)
        assertFalse(tracker.update(offFix).offRoute)
        assertFalse(tracker.update(offFix).offRoute)
        val p3 = tracker.update(offFix)
        assertTrue(p3.offRoute)

        // Standard 100 m snap fails off-graph here, but RouterRerouteHelper falls back to 500 m snap and succeeds!
        val rerouted = RouterRerouteHelper.rerouteWithFallback(router, initialOk, offFix, "walk")
        assertTrue(rerouted is RouteResult.Ok, "Expected fallback reroute to succeed, got $rerouted")
        val newOk = rerouted as RouteResult.Ok
        assertEquals("sp-1", newOk.targetSafePointId)
    }
}
