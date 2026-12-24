/*
 * Copyright 2026 RidgetopWalker LLC
 * Licensed under the Apache License, Version 2.0.
 */
package com.ridgetopwalker.evacup.core.geo

import com.ridgetopwalker.evacup.core.AreaGeometry
import com.ridgetopwalker.evacup.core.BBox
import com.ridgetopwalker.evacup.core.LinearRing
import com.ridgetopwalker.evacup.core.LngLat
import com.ridgetopwalker.evacup.core.PolygonCoordinates
import com.ridgetopwalker.evacup.core.Validation
import com.ridgetopwalker.evacup.core.ZoneSet
import com.ridgetopwalker.evacup.core.ZoneStatus
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.asin
import kotlin.math.cos
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * Geographic math for tsunami hazard zones and evacuation routing.
 *
 * All coordinates are [longitude, latitude] in decimal degrees (WGS84).
 * - Haversine uses the IUGG mean Earth radius of 6,371,008.8 m (docs/ARCHITECTURE.md).
 * - Polygon and hole boundaries count as INSIDE (erring on the side of caution
 *   so someone standing on the line of a tsunami zone is treated as inside it).
 * - Hole interiors count as OUTSIDE.
 * - Local equirectangular projection (scaling longitude deltas by cos(lat)) is
 *   used for boundary distance and segment snapping over local pack extents.
 * - Longitude unwrapping handles short antimeridian (180/-180) crossings.
 */
object Geometry {
    const val EARTH_RADIUS_M: Double = 6_371_008.8
    const val RADIANS: Double = PI / 180.0

    // Projected-degree tolerance (~0.01 mm on the ground) below which a point
    // counts as lying directly ON a polygon edge.
    const val BOUNDARY_EPSILON: Double = 1e-10

    /** Treats a Polygon as a single-element MultiPolygon so callers share one loop. */
    fun polygons(geometry: AreaGeometry): List<PolygonCoordinates> = when (geometry) {
        is AreaGeometry.Polygon -> listOf(geometry.coordinates)
        is AreaGeometry.MultiPolygon -> geometry.coordinates
    }

    /** Normalizes a longitude or longitude difference into [-180, 180). */
    fun wrapLongitude(degrees: Double): Double = ((degrees + 180.0) % 360.0 + 360.0) % 360.0 - 180.0

    /**
     * Makes longitudes continuous along a path by taking the shortest hop across
     * the antimeridian between consecutive vertices (valid when hops < 180 deg).
     */
    fun unwrapPath(path: List<LngLat>): List<LngLat> {
        if (path.isEmpty()) return emptyList()
        var longitude = path[0].lng
        return path.map { (lng, lat) ->
            longitude += wrapLongitude(lng - longitude)
            LngLat(longitude, lat)
        }
    }

    /**
     * Planar distance from the origin (0,0) to segment (x1,y1)-(x2,y2).
     * Callers shift the geometry so the query point sits at the origin first.
     */
    fun segmentDistance(x1: Double, y1: Double, x2: Double, y2: Double): Double {
        val dx = x2 - x1
        val dy = y2 - y1
        val squaredLength = dx * dx + dy * dy
        if (squaredLength == 0.0) return hypot(x1, y1)
        val offset = max(0.0, min(1.0, -(x1 * dx + y1 * dy) / squaredLength))
        return hypot(x1 + offset * dx, y1 + offset * dy)
    }

    private fun projectPath(point: LngLat, path: List<LngLat>): List<LngLat> {
        if (path.isEmpty()) return emptyList()
        val queryLng = path[0].lng + wrapLongitude(point.lng - path[0].lng)
        return unwrapPath(path).map { (lng, lat) -> LngLat(lng - queryLng, lat - point.lat) }
    }

    private enum class RingLocation { INSIDE, OUTSIDE, BOUNDARY }

    /**
     * Ray-casting point-in-ring test with an explicit boundary check first.
     * The ring is shifted so the query point is at (0,0) and the ray runs due east.
     */
    private fun locateInRing(point: LngLat, ring: LinearRing): RingLocation {
        val ringInFrame = projectPath(point, ring)
        if (ringInFrame.size < 3) return RingLocation.OUTSIDE
        val lngScale = cos(point.lat * RADIANS)
        var inside = false
        var j = ringInFrame.size - 1
        for (i in ringInFrame.indices) {
            val (x1, y1) = ringInFrame[j]
            val (x2, y2) = ringInFrame[i]
            if (segmentDistance(x1 * lngScale, y1, x2 * lngScale, y2) <= BOUNDARY_EPSILON) {
                return RingLocation.BOUNDARY
            }
            if ((y1 > 0.0) != (y2 > 0.0) && x1 - y1 * (x2 - x1) / (y2 - y1) > 0.0) {
                inside = !inside
            }
            j = i
        }
        return if (inside) RingLocation.INSIDE else RingLocation.OUTSIDE
    }

    /**
     * True when the point lies inside any polygon part (boundary counts as inside).
     * A point inside a hole is outside, while a point on a hole's edge is inside.
     */
    fun pointInPolygon(point: LngLat, geometry: AreaGeometry): Boolean {
        return polygons(geometry).any { poly ->
            if (poly.isEmpty()) return@any false
            val outer = locateInRing(point, poly[0])
            if (outer != RingLocation.INSIDE) return@any outer == RingLocation.BOUNDARY
            for (h in 1 until poly.size) {
                if (locateInRing(point, poly[h]) == RingLocation.INSIDE) return@any false
            }
            true
        }
    }

    /** Great-circle distance in meters using the haversine formula. */
    fun haversineDistance(from: LngLat, to: LngLat): Double {
        val halfLat = (to.lat - from.lat) * RADIANS / 2.0
        val halfLng = wrapLongitude(to.lng - from.lng) * RADIANS / 2.0
        val sinLat = sin(halfLat)
        val sinLng = sin(halfLng)
        val a = sinLat * sinLat + cos(from.lat * RADIANS) * cos(to.lat * RADIANS) * sinLng * sinLng
        return 2.0 * EARTH_RADIUS_M * asin(sqrt(max(0.0, min(1.0, a))))
    }

    /**
     * [west, south, east, north] over every vertex in the input's own longitude frame
     * (no antimeridian unwrapping). Returns null when the geometry has no vertices.
     */
    fun boundingBox(geometry: AreaGeometry): BBox? {
        var west = Double.POSITIVE_INFINITY
        var south = Double.POSITIVE_INFINITY
        var east = Double.NEGATIVE_INFINITY
        var north = Double.NEGATIVE_INFINITY
        for (poly in polygons(geometry)) {
            for (ring in poly) {
                for ((lng, lat) in ring) {
                    if (lng < west) west = lng
                    if (lat < south) south = lat
                    if (lng > east) east = lng
                    if (lat > north) north = lat
                }
            }
        }
        return if (west.isInfinite()) null else BBox(west, south, east, north)
    }

    private fun distanceToPath(point: LngLat, path: List<LngLat>, closed: Boolean): Double {
        val vertices = projectPath(point, path)
        val lngScale = cos(point.lat * RADIANS)
        var closest = Double.POSITIVE_INFINITY
        val start = if (closed) 0 else 1
        for (index in start until vertices.size) {
            val (x1, y1) = vertices[(index + vertices.size - 1) % vertices.size]
            val (x2, y2) = vertices[index]
            val d = segmentDistance(x1 * lngScale, y1, x2 * lngScale, y2)
            if (d < closest) closest = d
        }
        return if (closest <= BOUNDARY_EPSILON) 0.0 else closest * RADIANS * EARTH_RADIUS_M
    }

    /** Meters from a point to an open polyline (such as a waterway or route). */
    fun distanceToLineString(point: LngLat, path: List<LngLat>): Double =
        distanceToPath(point, path, closed = false)

    /**
     * Meters to the nearest edge of any ring (including holes), whether inside
     * or outside. Returns null when the geometry has no rings.
     */
    fun distanceToPolygonBoundary(point: LngLat, geometry: AreaGeometry): Double? {
        var closest = Double.POSITIVE_INFINITY
        for (poly in polygons(geometry)) {
            for (ring in poly) {
                val d = distanceToPath(point, ring, closed = true)
                if (d < closest) closest = d
            }
        }
        return if (closest.isInfinite()) null else closest
    }

    /** Classifies a point relative to one hazard polygon. */
    fun classifyZoneLocation(point: LngLat?, geometry: AreaGeometry?, nearDistanceM: Double): ZoneStatus {
        if (!Validation.isLngLat(point) || geometry == null) return ZoneStatus.UNKNOWN
        val p = point!!
        if (pointInPolygon(p, geometry)) return ZoneStatus.INSIDE
        val distance = distanceToPolygonBoundary(p, geometry) ?: return ZoneStatus.UNKNOWN
        return if (nearDistanceM.isFinite() && distance <= nearDistanceM) ZoneStatus.NEAR else ZoneStatus.OUTSIDE
    }

    /**
     * Combines all tsunami zones in a pack into one status for the user's position.
     *
     * Precedence:
     * 1. Inside any evacuation zone wins immediately.
     * 2. "near" an evacuation zone beats plain "outside".
     * 3. An "outsideHazard" polygon (positively marking dry ground) only fills in
     *    a status that is still "unknown".
     */
    fun classifyTsunamiZoneLocation(
        point: LngLat?,
        zoneSet: ZoneSet?,
        nearDistanceM: Double = 0.0,
    ): ZoneStatus {
        if (!Validation.isLngLat(point) || zoneSet == null) return ZoneStatus.UNKNOWN
        val p = point!!
        var status = ZoneStatus.UNKNOWN
        for (zone in zoneSet.zones) {
            if (zone.hazard != "tsunami") continue
            if (zone.outsideHazard == true) {
                if (status == ZoneStatus.UNKNOWN && pointInPolygon(p, zone.geometry)) {
                    status = ZoneStatus.OUTSIDE
                }
                continue
            }
            val classification = classifyZoneLocation(p, zone.geometry, nearDistanceM)
            if (classification == ZoneStatus.INSIDE) return ZoneStatus.INSIDE
            if (classification == ZoneStatus.NEAR || status == ZoneStatus.UNKNOWN) {
                status = classification
            }
        }
        return status
    }

    /**
     * Lightweight spatial wrapper for repeated router hazard-depth queries.
     * Pre-unwraps rings and caches per-ring bounding boxes so points far outside
     * a ring skip ray-casting, while preserving exact parity with pointInPolygon
     * and distanceToPolygonBoundary.
     */
    class PolygonIndex(private val geometry: AreaGeometry) {
        private data class RingBox(
            val ring: List<LngLat>,
            val minLng: Double,
            val maxLng: Double,
            val minLat: Double,
            val maxLat: Double,
        )

        private data class IndexedPoly(
            val exterior: RingBox,
            val holes: List<RingBox>,
        )

        private val polys: List<IndexedPoly> = polygons(geometry).mapNotNull { poly ->
            if (poly.isEmpty()) return@mapNotNull null
            val ext = buildRingBox(poly[0]) ?: return@mapNotNull null
            val holes = poly.drop(1).mapNotNull { buildRingBox(it) }
            IndexedPoly(ext, holes)
        }

        private fun buildRingBox(ring: LinearRing): RingBox? {
            if (ring.size < 3) return null
            val unwrapped = unwrapPath(ring)
            var minLng = Double.POSITIVE_INFINITY
            var maxLng = Double.NEGATIVE_INFINITY
            var minLat = Double.POSITIVE_INFINITY
            var maxLat = Double.NEGATIVE_INFINITY
            for ((lng, lat) in unwrapped) {
                if (lng < minLng) minLng = lng
                if (lng > maxLng) maxLng = lng
                if (lat < minLat) minLat = lat
                if (lat > maxLat) maxLat = lat
            }
            return RingBox(unwrapped, minLng, maxLng, minLat, maxLat)
        }

        private fun locateInBox(point: LngLat, box: RingBox, lngScale: Double): RingLocation {
            val queryLng = box.ring[0].lng + wrapLongitude(point.lng - box.ring[0].lng)
            val lngMargin = if (lngScale > 1e-12) BOUNDARY_EPSILON / lngScale else 1.0
            if (point.lat < box.minLat - BOUNDARY_EPSILON || point.lat > box.maxLat + BOUNDARY_EPSILON
                || queryLng < box.minLng - lngMargin || queryLng > box.maxLng + lngMargin
            ) {
                return RingLocation.OUTSIDE
            }
            var inside = false
            var j = box.ring.size - 1
            for (i in box.ring.indices) {
                val x1 = box.ring[j].lng - queryLng
                val y1 = box.ring[j].lat - point.lat
                val x2 = box.ring[i].lng - queryLng
                val y2 = box.ring[i].lat - point.lat
                if (segmentDistance(x1 * lngScale, y1, x2 * lngScale, y2) <= BOUNDARY_EPSILON) {
                    return RingLocation.BOUNDARY
                }
                if ((y1 > 0.0) != (y2 > 0.0) && x1 - y1 * (x2 - x1) / (y2 - y1) > 0.0) {
                    inside = !inside
                }
                j = i
            }
            return if (inside) RingLocation.INSIDE else RingLocation.OUTSIDE
        }

        fun contains(point: LngLat): Boolean {
            val lngScale = abs(cos(point.lat * RADIANS))
            return indexedPolys.any { poly ->
                val outer = locateRing(point, lngScale, poly.exterior)
                if (outer != RingLocation.INSIDE) return@any outer == RingLocation.BOUNDARY
                poly.holes.none { locateRing(point, lngScale, it) == RingLocation.INSIDE }
            }
        }

        // Router construction asks for the distance to the hazard edge at every graph node and
        // edge midpoint. Scanning every ring edge per query took minutes on the Long Beach pack,
        // so each ring gets the same bounding-box edge tree the shared web core uses
        // (packages/core/src/geo/polygon-index.ts), and the results match the full scan.
        private class EdgeTree(
            val west: Double, val south: Double, val east: Double, val north: Double,
            val start: Int, val end: Int, val left: EdgeTree?, val right: EdgeTree?,
        )

        private class IndexedRing(val origin: Double, val vertices: List<LngLat>, val tree: EdgeTree, val searchPadding: Double)

        private fun buildTree(v: List<LngLat>, start: Int, end: Int): EdgeTree {
            if (end - start <= 8) {
                val first = v[if (start == 0) v.size - 1 else start - 1]
                var west = first.lng; var south = first.lat; var east = first.lng; var north = first.lat
                for (i in start until end) {
                    west = min(west, v[i].lng); south = min(south, v[i].lat)
                    east = max(east, v[i].lng); north = max(north, v[i].lat)
                }
                return EdgeTree(west, south, east, north, start, end, null, null)
            }
            val middle = (start + end) / 2
            val l = buildTree(v, start, middle)
            val r = buildTree(v, middle, end)
            return EdgeTree(min(l.west, r.west), min(l.south, r.south), max(l.east, r.east), max(l.north, r.north), 0, 0, l, r)
        }

        private fun indexRing(ring: LinearRing): IndexedRing? {
            if (ring.isEmpty()) return null
            val vertices = unwrapPath(ring)
            val tree = buildTree(vertices, 0, vertices.size)
            val padding = BOUNDARY_EPSILON + 8 * Math.ulp(1.0) * (360.0 + tree.east - tree.west)
            return IndexedRing(ring[0].lng, vertices, tree, padding)
        }

        private class IndexedPolyRings(val exterior: IndexedRing?, val holes: List<IndexedRing?>)

        private val indexedPolys: List<IndexedPolyRings> = polygons(geometry)
            .filter { it.isNotEmpty() }
            .map { IndexedPolyRings(indexRing(it[0]), it.drop(1).map { h -> indexRing(h) }) }

        private val indexedRings: List<IndexedRing> = indexedPolys
            .flatMap { listOf(it.exterior) + it.holes }
            .filterNotNull()

        private fun locateInTree(t: EdgeTree, v: List<LngLat>, lng: Double, lat: Double, lngScale: Double, padding: Double): RingLocation {
            if (t.south - lat > padding || lat - t.north > padding || (lng - t.east) * lngScale > padding) return RingLocation.OUTSIDE
            if (t.left != null && t.right != null) {
                val l = locateInTree(t.left, v, lng, lat, lngScale, padding)
                if (l == RingLocation.BOUNDARY) return l
                val r = locateInTree(t.right, v, lng, lat, lngScale, padding)
                if (r == RingLocation.BOUNDARY) return r
                return if (l == r) RingLocation.OUTSIDE else RingLocation.INSIDE
            }
            var inside = false
            var previous = v[if (t.start == 0) v.size - 1 else t.start - 1]
            for (i in t.start until t.end) {
                val current = v[i]
                val x1 = previous.lng - lng
                val y1 = previous.lat - lat
                val x2 = current.lng - lng
                val y2 = current.lat - lat
                if (min(y1, y2) <= padding && max(y1, y2) >= -padding
                    && min(x1, x2) * lngScale <= padding && max(x1, x2) * lngScale >= -padding
                    && segmentDistance(x1 * lngScale, y1, x2 * lngScale, y2) <= BOUNDARY_EPSILON
                ) return RingLocation.BOUNDARY
                if ((y1 > 0.0) != (y2 > 0.0) && x1 - y1 * (x2 - x1) / (y2 - y1) > 0.0) inside = !inside
                previous = current
            }
            return if (inside) RingLocation.INSIDE else RingLocation.OUTSIDE
        }

        private fun locateRing(point: LngLat, lngScale: Double, ring: IndexedRing?): RingLocation {
            if (ring == null || ring.vertices.size < 3) return RingLocation.OUTSIDE
            val lng = ring.origin + wrapLongitude(point.lng - ring.origin)
            if (lowerBoundSq(ring.tree, lng, point.lat, lngScale) > ring.searchPadding * ring.searchPadding) return RingLocation.OUTSIDE
            return locateInTree(ring.tree, ring.vertices, lng, point.lat, lngScale, ring.searchPadding)
        }

        private fun lowerBoundSq(t: EdgeTree, lng: Double, lat: Double, lngScale: Double): Double {
            val x = max(0.0, max(t.west - lng, lng - t.east)) * lngScale
            val y = max(0.0, max(t.south - lat, lat - t.north))
            return x * x + y * y
        }

        private fun nearestSegment(t: EdgeTree, v: List<LngLat>, lng: Double, lat: Double, lngScale: Double, padding: Double, lower: Double, best: Double): Double {
            val padded = best + padding
            if (lower > padded * padded || best <= BOUNDARY_EPSILON) return best
            var closest = best
            if (t.left != null && t.right != null) {
                val lb = lowerBoundSq(t.left, lng, lat, lngScale)
                val rb = lowerBoundSq(t.right, lng, lat, lngScale)
                if (lb <= rb) {
                    closest = nearestSegment(t.left, v, lng, lat, lngScale, padding, lb, closest)
                    return nearestSegment(t.right, v, lng, lat, lngScale, padding, rb, closest)
                }
                closest = nearestSegment(t.right, v, lng, lat, lngScale, padding, rb, closest)
                return nearestSegment(t.left, v, lng, lat, lngScale, padding, lb, closest)
            }
            var previous = v[if (t.start == 0) v.size - 1 else t.start - 1]
            for (i in t.start until t.end) {
                val current = v[i]
                closest = min(closest, segmentDistance(
                    (previous.lng - lng) * lngScale, previous.lat - lat,
                    (current.lng - lng) * lngScale, current.lat - lat,
                ))
                previous = current
            }
            return closest
        }

        /** Meters to the nearest ring edge (holes included), same result as [distanceToPolygonBoundary]. */
        fun distanceToBoundary(point: LngLat): Double? {
            if (indexedRings.isEmpty()) return null
            val lngScale = abs(cos(point.lat * RADIANS))
            var closest = Double.POSITIVE_INFINITY
            for (ring in indexedRings) {
                val lng = ring.origin + wrapLongitude(point.lng - ring.origin)
                closest = nearestSegment(ring.tree, ring.vertices, lng, point.lat, lngScale, ring.searchPadding, lowerBoundSq(ring.tree, lng, point.lat, lngScale), closest)
                if (closest <= BOUNDARY_EPSILON) return 0.0
            }
            return if (closest.isInfinite()) null else closest * RADIANS * EARTH_RADIUS_M
        }
    }
}
