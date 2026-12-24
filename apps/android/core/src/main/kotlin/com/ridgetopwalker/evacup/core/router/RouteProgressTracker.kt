/*
 * Copyright 2026 RidgetopWalker LLC
 * Licensed under the Apache License, Version 2.0.
 */
package com.ridgetopwalker.evacup.core.router

import com.ridgetopwalker.evacup.core.GpsFix
import com.ridgetopwalker.evacup.core.LngLat
import com.ridgetopwalker.evacup.core.RouteProgress
import com.ridgetopwalker.evacup.core.RouteResult
import com.ridgetopwalker.evacup.core.Validation
import com.ridgetopwalker.evacup.core.geo.Geometry
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.max
import kotlin.math.min

data class RouteProgressOptions(
    val offRouteEnterM: Double = 30.0,
    val offRouteExitM: Double = 20.0,
    val offRouteEnterFixes: Int = 3,
    val offRouteExitFixes: Int = 2,
    val arrivalRadiusM: Double = 25.0,
)

/**
 * Tracks live user progress along a planned evacuation route.
 *
 * Key safety behaviors matching @evacup/core/src/router/progress.ts:
 * - Off-route hysteresis: requires 3 consecutive fixes beyond (30 m + accuracy)
 *   to declare off-route, and 2 consecutive fixes with accuracy circle inside
 *   20 m to return on-route. Prevents frantic rerouting from GPS bounce.
 * - Arrival latch: once the user arrives within arrivalRadiusM on final
 *   approach, arrival stays latched (never un-arrives due to GPS drift).
 * - Self-crossing tie-break: when a route crosses itself, snaps to the segment
 *   closest to the previous along-route distance.
 */
class RouteProgressTracker(
    private val route: RouteResult.Ok,
    private val options: RouteProgressOptions = RouteProgressOptions(),
) {
    private data class Segment(
        val from: LngLat,
        val to: LngLat,
        val deltaLng: Double,
        val startM: Double,
        val distanceM: Double,
    )

    private data class ManeuverMark(val atM: Double)

    private val destination: LngLat
    private val segments: List<Segment>
    private val maneuvers: List<ManeuverMark>

    private var offRoute: Boolean = false
    private var consecutive: Int = 0
    private var arrived: Boolean = false
    private var nearDestinationFixes: Int = 0
    private var lastAlongM: Double = 0.0

    init {
        require(route.coordinates.isNotEmpty() && route.steps.isNotEmpty()) {
            "Route must have coordinates and steps"
        }
        destination = route.coordinates.last()

        val rawSegs = mutableListOf<Segment>()
        var cumulative = 0.0
        for (i in 1 until route.coordinates.size) {
            val from = route.coordinates[i - 1]
            val to = route.coordinates[i]
            val dist = Geometry.haversineDistance(from, to)
            rawSegs.add(
                Segment(
                    from = from,
                    to = to,
                    deltaLng = Geometry.wrapLongitude(to.lng - from.lng),
                    startM = cumulative,
                    distanceM = dist,
                )
            )
            cumulative += dist
        }
        val scale = if (cumulative > 0.0) route.distanceM / cumulative else 1.0
        segments = rawSegs.map { it.copy(startM = it.startM * scale, distanceM = it.distanceM * scale) }

        val marks = mutableListOf<ManeuverMark>()
        var at = 0.0
        for (step in route.steps) {
            marks.add(ManeuverMark(at))
            at += step.distanceM
        }
        maneuvers = marks
    }

    fun update(fix: GpsFix): RouteProgress {
        val position = LngLat(fix.lon, fix.lat)
        require(Validation.isLngLat(position) && fix.accuracyM.isFinite() && fix.accuracyM >= 0.0) {
            "Invalid GPS fix"
        }

        val destinationDistanceM = Geometry.haversineDistance(position, destination)
        val longitudeScale = cos(fix.lat * Geometry.RADIANS)

        var nearestPos = destination
        var nearestAlongM = route.distanceM
        var nearestDistM = destinationDistanceM

        for (seg in segments) {
            val x = seg.deltaLng * longitudeScale
            val y = seg.to.lat - seg.from.lat
            val squaredLength = x * x + y * y
            if (squaredLength == 0.0) continue
            val offsetX = Geometry.wrapLongitude(fix.lon - seg.from.lng) * longitudeScale
            val offsetY = fix.lat - seg.from.lat
            val fraction = max(0.0, min(1.0, (offsetX * x + offsetY * y) / squaredLength))
            val snapped = when (fraction) {
                0.0 -> seg.from
                1.0 -> seg.to
                else -> LngLat(Geometry.wrapLongitude(seg.from.lng + fraction * seg.deltaLng), seg.from.lat + fraction * y)
            }
            val separationM = Geometry.haversineDistance(position, snapped)
            val alongM = seg.startM + fraction * seg.distanceM
            val diff = separationM - nearestDistM
            if (diff < -1e-6 || (abs(diff) <= 1e-6 && abs(alongM - lastAlongM) < abs(nearestAlongM - lastAlongM))) {
                nearestPos = snapped
                nearestAlongM = alongM
                nearestDistM = separationM
            }
        }

        val acc = fix.accuracyM
        val pastThreshold = if (offRoute) {
            nearestDistM + acc <= options.offRouteExitM
        } else {
            nearestDistM > options.offRouteEnterM + acc
        }
        consecutive = if (pastThreshold) consecutive + 1 else 0
        val needed = if (offRoute) options.offRouteExitFixes else options.offRouteEnterFixes
        if (consecutive >= needed) {
            offRoute = !offRoute
            consecutive = 0
        }

        lastAlongM = max(0.0, min(route.distanceM, nearestAlongM))
        val onFinalApproach = route.distanceM - lastAlongM <= options.arrivalRadiusM
        val nearDest = onFinalApproach && destinationDistanceM <= options.arrivalRadiusM / 2.0
            && acc <= options.arrivalRadiusM * 2.0
        nearDestinationFixes = if (nearDest) nearDestinationFixes + 1 else 0
        if (!arrived) {
            arrived = (onFinalApproach && destinationDistanceM + acc <= options.arrivalRadiusM)
                || nearDestinationFixes >= 3
        }

        val alongRouteDistanceM = if (arrived) route.distanceM else lastAlongM
        val distanceRemainingM = route.distanceM - alongRouteDistanceM
        val nextIdx = maneuvers.indexOfFirst { it.atM - alongRouteDistanceM > 1e-6 }
        val stepIndex = if (nextIdx < 0) maneuvers.size - 1 else nextIdx

        return RouteProgress(
            stepIndex = stepIndex,
            distanceToNextManeuverM = max(0.0, maneuvers[stepIndex].atM - alongRouteDistanceM),
            distanceRemainingM = distanceRemainingM,
            timeRemainingSeconds = if (route.distanceM > 0.0) route.etaSeconds * distanceRemainingM / route.distanceM else 0.0,
            snappedPosition = if (arrived) destination else nearestPos,
            alongRouteDistanceM = alongRouteDistanceM,
            offRouteDistanceM = nearestDistM,
            offRoute = !arrived && offRoute,
            arrived = arrived,
        )
    }
}
