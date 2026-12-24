/*
 * Copyright 2026 RidgetopWalker LLC
 * Licensed under the Apache License, Version 2.0.
 */
package com.ridgetopwalker.evacup.core.practice

import com.ridgetopwalker.evacup.core.LngLat
import com.ridgetopwalker.evacup.core.RouteResult
import com.ridgetopwalker.evacup.core.router.NavCameraMath

/**
 * Simplified 3-beat Practice evacuation drill stages (Sean, 2026-12-21):
 *   SETUP    one-tap start screen (compact start picker, Walk/Drive toggle, Start practice)
 *   WARNING  Beat 1 — crisp Practice Warning card
 *   ROUTE    Beat 2 — live Practice Route mirroring real Navigation mode
 *   ARRIVAL  Beat 3 — Arrived Safe summary with Practice again & Done
 *
 * Strictly in-memory: never writes to real alert, GPS, or active navigation state.
 */
enum class PracticeStage { SETUP, WARNING, ROUTE, ARRIVAL }

data class PracticeStartOption(
    val id: String,
    val label: String,
    val coordinates: LngLat,
    val isCurrentLocation: Boolean = false,
)

object PracticeDrillLogic {
    /**
     * Pick the default start spot:
     * 1. "My current location" when deviceLocation is inside area bounds
     * 2. Place matching the area's primary town name (e.g. "Long Beach" for "Long Beach, Washington")
     * 3. First available preset option
     */
    fun defaultStartIndex(options: List<PracticeStartOption>, areaName: String): Int {
        if (options.isEmpty()) return 0
        val currentIdx = options.indexOfFirst { it.isCurrentLocation }
        if (currentIdx >= 0) return currentIdx
        val prefix = areaName.substringBefore(",").trim().lowercase()
        if (prefix.isNotEmpty()) {
            val matchIdx = options.indexOfFirst { it.label.trim().lowercase() == prefix }
            if (matchIdx >= 0) return matchIdx
        }
        return 0
    }

    /** Interpolate the simulated user marker position along the route for the given step index. */
    fun stepPositionAlongRoute(route: RouteResult.Ok, stepIndex: Int): LngLat {
        val steps = route.steps
        val geom = route.coordinates
        if (steps.isEmpty()) return geom.firstOrNull() ?: LngLat(0.0, 0.0)
        val clamped = stepIndex.coerceIn(0, steps.lastIndex)
        if (geom.size >= 2) {
            val frac = if (steps.size <= 1) 0.0 else clamped.toDouble() / (steps.size - 1).toDouble()
            val idx = (frac * (geom.size - 1)).toInt().coerceIn(0, geom.lastIndex)
            return geom[idx]
        }
        return geom.firstOrNull() ?: LngLat(0.0, 0.0)
    }

    /** Forward bearing in degrees [0, 360) for the practice camera at the given step. */
    fun stepBearingAlongRoute(route: RouteResult.Ok, stepIndex: Int): Double {
        val pos = stepPositionAlongRoute(route, stepIndex)
        return NavCameraMath.routeSegmentBearing(route.coordinates, pos) ?: 0.0
    }

    /** Compute next stage & step index when tapping Next turn. */
    fun advanceStep(stepIndex: Int, totalSteps: Int): Pair<PracticeStage, Int> {
        val safeTotal = totalSteps.coerceAtLeast(1)
        return if (stepIndex + 1 < safeTotal) {
            PracticeStage.ROUTE to (stepIndex + 1)
        } else {
            PracticeStage.ARRIVAL to (safeTotal - 1)
        }
    }

    /** Compute previous step index when tapping Previous. */
    fun previousStep(stepIndex: Int): Int = (stepIndex - 1).coerceAtLeast(0)
}
