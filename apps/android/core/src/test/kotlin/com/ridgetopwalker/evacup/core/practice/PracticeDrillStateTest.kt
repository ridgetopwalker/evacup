/*
 * Copyright 2026 RidgetopWalker LLC
 * Licensed under the Apache License, Version 2.0.
 */
package com.ridgetopwalker.evacup.core.practice

import com.ridgetopwalker.evacup.core.LngLat
import com.ridgetopwalker.evacup.core.RouteResult
import com.ridgetopwalker.evacup.core.RouteStep
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class PracticeDrillStateTest {
    @Test
    fun defaultStartPrefersCurrentLocationThenMatchingAreaTownThenFirst() {
        val bayCenter = PracticeStartOption("bay", "Bay Center", LngLat(-123.95, 46.63))
        val longBeach = PracticeStartOption("lb", "Long Beach", LngLat(-124.05, 46.35))
        val current = PracticeStartOption("current", "My current location", LngLat(-124.04, 46.49), isCurrentLocation = true)

        assertEquals(0, PracticeDrillLogic.defaultStartIndex(listOf(current, bayCenter, longBeach), "Long Beach, Washington"))
        assertEquals(1, PracticeDrillLogic.defaultStartIndex(listOf(bayCenter, longBeach), "Long Beach, Washington"))
        assertEquals(0, PracticeDrillLogic.defaultStartIndex(listOf(bayCenter, longBeach), "Seaside, Oregon"))
    }

    @Test
    fun stepProgressionMovesMarkerAndTransitionsToArrivalOnFinalStep() {
        val route = RouteResult.Ok(
            targetSafePointId = "sp-1",
            pathNodeIds = listOf("n1", "n2", "n3"),
            coordinates = listOf(LngLat(-124.05, 46.35), LngLat(-124.04, 46.36), LngLat(-124.03, 46.37)),
            distanceM = 400.0,
            etaSeconds = 300.0,
            snapDistanceM = 5.0,
            steps = listOf(
                RouteStep(maneuver = "start", coordinates = LngLat(-124.05, 46.35), coordinateIndex = 0, distanceM = 200.0, instruction = "Head northeast"),
                RouteStep(maneuver = "turn-right", coordinates = LngLat(-124.04, 46.36), coordinateIndex = 1, distanceM = 200.0, instruction = "Turn right"),
                RouteStep(maneuver = "arrive", coordinates = LngLat(-124.03, 46.37), coordinateIndex = 2, distanceM = 0.0, instruction = "Arrive at safe point"),
            ),
        )

        assertEquals(LngLat(-124.05, 46.35), PracticeDrillLogic.stepPositionAlongRoute(route, 0))
        assertEquals(LngLat(-124.04, 46.36), PracticeDrillLogic.stepPositionAlongRoute(route, 1))
        assertEquals(LngLat(-124.03, 46.37), PracticeDrillLogic.stepPositionAlongRoute(route, 2))

        val bearing = PracticeDrillLogic.stepBearingAlongRoute(route, 0)
        assertTrue(bearing in 0.0..90.0, "Expected northeast bearing, got $bearing")

        assertEquals(PracticeStage.ROUTE to 1, PracticeDrillLogic.advanceStep(0, 3))
        assertEquals(PracticeStage.ROUTE to 2, PracticeDrillLogic.advanceStep(1, 3))
        assertEquals(PracticeStage.ARRIVAL to 2, PracticeDrillLogic.advanceStep(2, 3))
        assertEquals(0, PracticeDrillLogic.previousStep(0))
        assertEquals(1, PracticeDrillLogic.previousStep(2))
    }
}
