/*
 * Copyright 2026 RidgetopWalker LLC
 * Licensed under the Apache License, Version 2.0.
 */
package com.ridgetopwalker.evacup.core.geo

import com.ridgetopwalker.evacup.core.AreaGeometry
import com.ridgetopwalker.evacup.core.LngLat
import com.ridgetopwalker.evacup.core.PolygonCoordinates
import com.ridgetopwalker.evacup.core.SafePoint
import com.ridgetopwalker.evacup.core.ZoneSet
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sqrt

/**
 * Which official evacuation points the app adds on its own (Sean, Dec 21, 2026 6:10 AM PT):
 * "The official points that are on the border of the safe zone are fine but the ones inside the
 * danger zone should not be auto added."
 *
 * Rule for every official point in a pack, applied when the pack is loaded:
 * - SAFE:   outside every mapped tsunami hazard polygon. Kept.
 * - BORDER: inside the hazard, but no more than [BORDER_TOLERANCE_M] from the edge of the hazard,
 *           so safe ground is within that distance. Kept.
 * - DANGER: inside the hazard and farther than the tolerance from its edge. Left out, so it is not
 *           drawn on the Map, not listed on Points, not offered in Change destination, and never
 *           picked by GO NOW or Practice.
 *
 * Why 10 m: the published local points (Washington DNR Ocean Park brochure) were placed by
 * geocoding street names and intersections, and those placements carry a 10 m horizontal
 * uncertainty. On the Long Beach pack the three border points are 0.03 m, 5.7 m and 7.0 m inside
 * the hazard, while "U Street south of Bay Avenue" is 422 m inside.
 *
 * This is the same rule as the web app (apps/web/src/adapter/officialPointHazard.ts). The signed
 * pack files are not changed. Custom points the user saved are never touched by this rule.
 */
object OfficialPointHazard {
    const val BORDER_TOLERANCE_M: Double = 10.0

    /** How far to step off an edge's midpoint when deciding whether that edge faces safe ground. */
    private const val EDGE_PROBE_M: Double = 0.5
    private const val METERS_PER_DEGREE_LAT = 110_946.0
    private const val METERS_PER_DEGREE_LNG_EQUATOR = 111_319.49

    enum class Placement { SAFE, BORDER, DANGER, UNKNOWN }

    data class Check(val placement: Placement, val insideHazard: Boolean, val boundaryDistanceM: Double?)

    private class HazardPolygon(val coordinates: PolygonCoordinates) {
        val minLng: Double
        val maxLng: Double
        val minLat: Double
        val maxLat: Double
        init {
            val outer = coordinates.firstOrNull().orEmpty()
            minLng = outer.minOfOrNull { it.lng } ?: Double.POSITIVE_INFINITY
            maxLng = outer.maxOfOrNull { it.lng } ?: Double.NEGATIVE_INFINITY
            minLat = outer.minOfOrNull { it.lat } ?: Double.POSITIVE_INFINITY
            maxLat = outer.maxOfOrNull { it.lat } ?: Double.NEGATIVE_INFINITY
        }
    }

    private fun hazardPolygons(zones: ZoneSet?): List<HazardPolygon> =
        zones?.zones.orEmpty()
            .filter { it.hazard == "tsunami" && it.outsideHazard != true }
            .flatMap { z ->
                when (val g = z.geometry) {
                    is AreaGeometry.Polygon -> listOf(g.coordinates)
                    is AreaGeometry.MultiPolygon -> g.coordinates
                }
            }
            .map { HazardPolygon(it) }

    private fun coveredByAny(p: LngLat, polygons: List<HazardPolygon>): Boolean {
        for (poly in polygons) {
            // Most probes are far from most polygons; the box check skips the slower test.
            if (p.lng < poly.minLng || p.lng > poly.maxLng || p.lat < poly.minLat || p.lat > poly.maxLat) continue
            if (Geometry.pointInPolygon(p, AreaGeometry.Polygon(poly.coordinates))) return true
        }
        return false
    }

    /**
     * Metres from [point] to the nearest hazard edge that has safe ground on one side. Edges where
     * two hazard polygons merely overlap are ignored, because crossing them does not leave the
     * danger zone.
     */
    fun distanceToSafeGroundEdgeM(point: LngLat, zones: ZoneSet?): Double? {
        val polygons = hazardPolygons(zones)
        if (polygons.isEmpty()) return null
        val mx = METERS_PER_DEGREE_LNG_EQUATOR * cos(point.lat * PI / 180.0)
        val my = METERS_PER_DEGREE_LAT
        fun toLngLat(x: Double, y: Double) = LngLat(point.lng + x / mx, point.lat + y / my)

        data class Edge(val ax: Double, val ay: Double, val bx: Double, val by: Double, val d: Double)
        val edges = ArrayList<Edge>()
        for (poly in polygons) {
            for (ring in poly.coordinates) {
                for (i in 0 until ring.size - 1) {
                    val ax = (ring[i].lng - point.lng) * mx
                    val ay = (ring[i].lat - point.lat) * my
                    val bx = (ring[i + 1].lng - point.lng) * mx
                    val by = (ring[i + 1].lat - point.lat) * my
                    val dx = bx - ax
                    val dy = by - ay
                    val len2 = dx * dx + dy * dy
                    if (len2 == 0.0) continue
                    val t = max(0.0, min(1.0, -(ax * dx + ay * dy) / len2))
                    edges.add(Edge(ax, ay, bx, by, hypot(ax + t * dx, ay + t * dy)))
                }
            }
        }
        // Visit edges nearest first and stop once an edge is farther than the best safe-ground edge.
        edges.sortBy { it.d }
        var best = Double.POSITIVE_INFINITY
        for (e in edges) {
            if (e.d >= best) break
            val dx = e.bx - e.ax
            val dy = e.by - e.ay
            val len = sqrt(dx * dx + dy * dy)
            val cx = (e.ax + e.bx) / 2
            val cy = (e.ay + e.by) / 2
            val nx = (-dy / len) * EDGE_PROBE_M
            val ny = (dx / len) * EDGE_PROBE_M
            val sideA = coveredByAny(toLngLat(cx + nx, cy + ny), polygons)
            val sideB = coveredByAny(toLngLat(cx - nx, cy - ny), polygons)
            if (sideA && sideB) continue
            best = e.d
        }
        return if (best.isFinite()) best else null
    }

    fun classify(point: LngLat, zones: ZoneSet?, toleranceM: Double = BORDER_TOLERANCE_M): Check {
        val polygons = hazardPolygons(zones)
        if (polygons.isEmpty()) return Check(Placement.UNKNOWN, false, null)
        val inside = coveredByAny(point, polygons)
        // A point outside the hazard is always kept, so skip the edge search for it.
        if (!inside) return Check(Placement.SAFE, false, null)
        val distance = distanceToSafeGroundEdgeM(point, zones)
        if (distance != null && distance <= toleranceM) return Check(Placement.BORDER, true, distance)
        return Check(Placement.DANGER, true, distance)
    }

    /**
     * Keeps the official points that are safe or on the safe-zone border. When the pack has no
     * hazard polygons the check cannot tell, so every official point is kept (as before this rule).
     */
    fun autoAddedOfficialPoints(points: List<SafePoint>, zones: ZoneSet?): List<SafePoint> =
        points.filter { classify(it.coordinates, zones).placement != Placement.DANGER }
}
