/*
 * Copyright 2026 RidgetopWalker LLC
 * Licensed under the Apache License, Version 2.0.
 */
package com.ridgetopwalker.evacup.core.rules

import com.ridgetopwalker.evacup.core.BBox
import com.ridgetopwalker.evacup.core.FloodPackData
import com.ridgetopwalker.evacup.core.LineGeometry
import com.ridgetopwalker.evacup.core.LngLat
import com.ridgetopwalker.evacup.core.RoutingNode
import com.ridgetopwalker.evacup.core.Situation
import com.ridgetopwalker.evacup.core.Validation
import com.ridgetopwalker.evacup.core.geo.Geometry

/**
 * Low-lying assessment for flash-flood warnings: determines whether the user's
 * location is low enough that they should move to higher ground or can shelter
 * in place. Uncertainty always resolves toward "low-lying" (move), never "stay".
 */
internal object FloodAssessment {
    private const val WATERWAY_DISTANCE_M = 100.0
    private const val TERRAIN_RADIUS_M = 500.0
    private const val NEAREST_NODE_LIMIT_M = 75.0
    private const val ELEVATION_DIFFERENCE_M = 5.0

    data class Assessment(val lowLying: Boolean, val reason: String)

    private fun insideBounds(p: LngLat, b: BBox): Boolean =
        p.lng >= b.west && p.lng <= b.east && p.lat >= b.south && p.lat <= b.north

    private fun hasLocalCoverage(p: LngLat, b: BBox): Boolean {
        val sides = listOf(
            LngLat(b.west, p.lat),
            LngLat(b.east, p.lat),
            LngLat(p.lng, b.south),
            LngLat(p.lng, b.north),
        )
        return sides.all { Geometry.haversineDistance(p, it) >= TERRAIN_RADIUS_M }
    }

    /**
     * Uses routing-graph DEM elevations to check whether ground at least 5 m
     * higher exists within 500 m. On an exact distance tie, chooses the lower
     * node so we err toward "low-lying".
     */
    private fun localRelief(point: LngLat, nodes: List<RoutingNode>): Double? {
        var closest: RoutingNode? = null
        var closestDistance = Double.POSITIVE_INFINITY
        var highestElevation = Double.NEGATIVE_INFINITY
        var firstPoint: LngLat? = null
        var hasSecondPoint = false

        for (node in nodes) {
            if (!node.elevationM.isFinite()) continue
            val distance = Geometry.haversineDistance(point, node.coordinates)
            if (distance > TERRAIN_RADIUS_M) continue
            if (firstPoint == null) firstPoint = node.coordinates
            if (node.coordinates.lng != firstPoint.lng || node.coordinates.lat != firstPoint.lat) {
                hasSecondPoint = true
            }
            if (node.elevationM > highestElevation) highestElevation = node.elevationM
            if (distance < closestDistance || (distance == closestDistance && closest != null && node.elevationM < closest.elevationM)) {
                closest = node
                closestDistance = distance
            }
        }
        if (closest == null || closestDistance > NEAREST_NODE_LIMIT_M || !hasSecondPoint) return null
        return highestElevation - closest.elevationM
    }

    private fun assessLocation(point: LngLat, pack: FloodPackData): Assessment? {
        val bounds = pack.bounds
        if (bounds != null && !insideBounds(point, bounds)) return null

        val inFloodZone = pack.zones?.zones?.any { z ->
            z.hazard == "flood" && z.outsideHazard != true && Geometry.pointInPolygon(point, z.geometry)
        } == true
        if (inFloodZone) {
            return Assessment(true, "Your location is inside a mapped flood zone.")
        }

        val nearWaterway = pack.waterways?.features?.any { feat ->
            val paths = when (val g = feat.geometry) {
                is LineGeometry.LineString -> listOf(g.coordinates)
                is LineGeometry.MultiLineString -> g.coordinates
            }
            paths.any { path -> Geometry.distanceToLineString(point, path) <= WATERWAY_DISTANCE_M }
        } == true
        if (nearWaterway) {
            return Assessment(true, "Your location is near a mapped waterway.")
        }

        val relief = pack.graph?.let { localRelief(point, it.nodes) }
        if (relief != null && relief >= ELEVATION_DIFFERENCE_M) {
            return Assessment(true, "Pack elevation indicates higher ground nearby.")
        }

        val hasFloodCoverage = pack.zones?.zones?.all { it.hazard == "flood" } == true
        if (hasFloodCoverage && pack.waterways != null && relief != null && bounds != null && hasLocalCoverage(point, bounds)) {
            return Assessment(false, "Pack data did not identify a low-lying area at your location.")
        }
        return null
    }

    fun assessLowLying(situation: Situation): Assessment {
        val loc = situation.location
        if (loc != null) {
            val result = if (Validation.isLngLat(loc) && situation.floodPack != null) {
                assessLocation(loc, situation.floodPack)
            } else {
                null
            }
            return result ?: Assessment(
                lowLying = true,
                reason = "Pack data is insufficient to assess your location. Treat it as low-lying.",
            )
        }
        return when (situation.lowLyingAnswer) {
            "yes" -> Assessment(true, "You reported being in a low-lying area or near a creek or river.")
            "no" -> Assessment(false, "You reported being outside low-lying areas and away from creeks and rivers.")
            else -> Assessment(true, "No low-lying-area answer was supplied. Treat your location as low-lying.")
        }
    }
}
