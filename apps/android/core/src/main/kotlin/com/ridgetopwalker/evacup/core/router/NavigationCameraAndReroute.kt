/*
 * Copyright 2026 RidgetopWalker LLC
 * Licensed under the Apache License, Version 2.0.
 */
package com.ridgetopwalker.evacup.core.router

import com.ridgetopwalker.evacup.core.GpsFix
import com.ridgetopwalker.evacup.core.LngLat
import com.ridgetopwalker.evacup.core.RouteRequest
import com.ridgetopwalker.evacup.core.RouteResult
import com.ridgetopwalker.evacup.core.geo.Geometry
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin

enum class NavOrientationMode {
    HEADING_UP,
    NORTH_UP,
}

enum class RerouteStatus {
    IDLE,
    REROUTING,
    FAILED,
}

/**
 * Pure camera bearing and car-perspective framing math for turn-by-turn navigation.
 *
 * Navigation defaults to HEADING_UP (car direction pointing up) with a 50-degree tilted
 * follow-from-car perspective and lower-viewport offset so the driver sees the road ahead.
 */
object NavCameraMath {
    const val HEADING_UP_PITCH_DEG: Double = 50.0
    const val FOLLOW_ZOOM: Double = 16.5
    const val NORTH_UP_ZOOM: Double = 15.5
    const val MIN_GPS_SPEED_MPS: Double = 1.5
    const val MIN_MOVEMENT_M: Double = 4.0

    fun normalizeBearing(deg: Double): Double = ((deg % 360.0) + 360.0) % 360.0

    /** Forward initial bearing in degrees [0, 360) from [from] toward [to], or null if identical. */
    fun bearingBetween(from: LngLat, to: LngLat): Double? {
        if (from.lng == to.lng && from.lat == to.lat) return null
        val lat1 = from.lat * Geometry.RADIANS
        val lat2 = to.lat * Geometry.RADIANS
        val dLon = (to.lng - from.lng) * Geometry.RADIANS
        val y = sin(dLon) * cos(lat2)
        val x = cos(lat1) * sin(lat2) - sin(lat1) * cos(lat2) * cos(dLon)
        if (x == 0.0 && y == 0.0) return null
        return normalizeBearing(atan2(y, x) / Geometry.RADIANS)
    }

    /**
     * Forward bearing along the active route polyline segment nearest [position]
     * (or the first non-zero segment when no fix has arrived yet).
     */
    fun routeSegmentBearing(coordinates: List<LngLat>, position: LngLat?): Double? {
        if (coordinates.size < 2) return null
        if (position == null) {
            for (i in 0 until coordinates.size - 1) {
                bearingBetween(coordinates[i], coordinates[i + 1])?.let { return it }
            }
            return null
        }
        var bestIdx = 0
        var bestDistSq = Double.POSITIVE_INFINITY
        val cosLat = cos(position.lat * Geometry.RADIANS)
        for (i in 0 until coordinates.size - 1) {
            val a = coordinates[i]
            val b = coordinates[i + 1]
            val dx = (b.lng - a.lng) * cosLat
            val dy = b.lat - a.lat
            val lenSq = dx * dx + dy * dy
            if (lenSq <= 0.0) continue
            val px = (position.lng - a.lng) * cosLat
            val py = position.lat - a.lat
            val t = max(0.0, min(1.0, (px * dx + py * dy) / lenSq))
            val cx = px - t * dx
            val cy = py - t * dy
            val dSq = cx * cx + cy * cy
            if (dSq < bestDistSq) {
                bestDistSq = dSq
                bestIdx = i
            }
        }
        return bearingBetween(coordinates[bestIdx], coordinates[bestIdx + 1])
    }

    /**
     * Resolves camera bearing in HEADING_UP mode:
     * 1. Valid GPS course when moving >= MIN_GPS_SPEED_MPS.
     * 2. Movement vector between recent fixes when displacement >= MIN_MOVEMENT_M.
     * 3. Valid GPS course when speed is unavailable.
     * 4. Active route segment bearing so starting/stationary navigation faces forward up the road.
     * 5. Last known bearing so stopping never snaps back to 0 degrees north.
     */
    fun resolveNavigationBearing(
        gpsBearingDeg: Double?,
        speedMps: Double?,
        previousPosition: LngLat?,
        currentPosition: LngLat?,
        routeCoordinates: List<LngLat>,
        fallbackBearingDeg: Double?,
    ): Double? {
        val validGps = gpsBearingDeg != null && gpsBearingDeg.isFinite() && gpsBearingDeg >= 0.0
        val hasSpeed = speedMps != null && speedMps.isFinite() && speedMps >= 0.0
        if (validGps && hasSpeed && speedMps!! >= MIN_GPS_SPEED_MPS) {
            return normalizeBearing(gpsBearingDeg!!)
        }
        if (previousPosition != null && currentPosition != null) {
            if (Geometry.haversineDistance(previousPosition, currentPosition) >= MIN_MOVEMENT_M) {
                bearingBetween(previousPosition, currentPosition)?.let { return it }
            }
        }
        if (validGps && !hasSpeed) {
            return normalizeBearing(gpsBearingDeg!!)
        }
        routeSegmentBearing(routeCoordinates, currentPosition)?.let { return it }
        if (fallbackBearingDeg != null && fallbackBearingDeg.isFinite()) {
            return normalizeBearing(fallbackBearingDeg)
        }
        return null
    }

    /**
     * Top viewport padding in pixels for follow-from-car perspective.
     * Pushes the user/car marker into the lower ~29% of the screen in HEADING_UP mode;
     * 0 in NORTH_UP mode.
     */
    fun carTopPaddingPx(mapHeightPx: Int, mode: NavOrientationMode): Int {
        if (mode != NavOrientationMode.HEADING_UP || mapHeightPx <= 0) return 0
        return (mapHeightPx * 0.42).toInt()
    }
}

/**
 * Cooldown + in-flight deduplication controller for automatic off-route rerouting.
 * Keeps GPS jitter or off-graph areas from thrashing the offline Dijkstra router while
 * allowing manual "Reroute" taps to bypass the cooldown.
 */
class RerouteController(
    private val cooldownMs: Long = DEFAULT_COOLDOWN_MS,
    private val nowMs: () -> Long = System::currentTimeMillis,
) {
    companion object {
        const val DEFAULT_COOLDOWN_MS: Long = 5_000L
    }

    private var inFlight: Boolean = false
    private var lastAttemptAtMs: Long = Long.MIN_VALUE / 4
    private var generation: Long = 0L
    var status: RerouteStatus = RerouteStatus.IDLE
        private set

    fun isInFlight(): Boolean = inFlight

    /** Returns a generation token when a reroute may begin, or null if skipped. */
    fun tryBegin(manual: Boolean = false): Long? {
        if (inFlight) return null
        val now = nowMs()
        if (!manual && now - lastAttemptAtMs < cooldownMs) return null
        inFlight = true
        lastAttemptAtMs = now
        status = RerouteStatus.REROUTING
        return generation
    }

    /** Records completion; returns false if reset() invalidated this in-flight attempt. */
    fun finish(token: Long, succeeded: Boolean): Boolean {
        if (token != generation) return false
        inFlight = false
        status = if (succeeded) RerouteStatus.IDLE else RerouteStatus.FAILED
        return true
    }

    fun markOnRoute() {
        if (!inFlight) status = RerouteStatus.IDLE
    }

    fun reset() {
        generation += 1L
        inFlight = false
        lastAttemptAtMs = Long.MIN_VALUE / 4
        status = RerouteStatus.IDLE
    }
}

/**
 * Offline reroute helper with two-stage snap fallback: tries standard 100 m road snap first,
 * and if the user is slightly off-graph (e.g. parking lot or beach), retries with a 500 m snap
 * toward the same evacuation destination.
 */
object RouterRerouteHelper {
    const val STANDARD_SNAP_M: Double = 100.0
    const val FALLBACK_SNAP_M: Double = 500.0

    fun rerouteWithFallback(
        router: Router,
        previousRoute: RouteResult.Ok,
        fix: GpsFix,
        mode: String,
    ): RouteResult {
        val req = RouteRequest(start = LngLat(fix.lon, fix.lat), mode = mode)
        val first = router.reroute(previousRoute, fix, req, maxSnapDistanceM = STANDARD_SNAP_M)
        if (first is RouteResult.Ok) return first
        if (first is RouteResult.Unreachable && first.reason == "off-graph") {
            return router.reroute(previousRoute, fix, req, maxSnapDistanceM = FALLBACK_SNAP_M)
        }
        return first
    }
}
