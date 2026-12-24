/*
 * Copyright 2026 RidgetopWalker LLC
 * Licensed under the Apache License, Version 2.0.
 */
package com.ridgetopwalker.evacup.core

import java.time.Instant
import java.time.OffsetDateTime
import java.time.format.DateTimeParseException

/**
 * Strict validation helpers matching @evacup/core/src/validation.ts.
 *
 * Evacuation software must fail closed on malformed coordinates, timestamps,
 * or pack metadata rather than guessing and silently routing someone into danger.
 */
object Validation {
    // ISO 8601 timestamp with an explicit timezone offset (Z or ±HH:MM).
    // Local-only timestamps without an offset are rejected because alerts and
    // rollback floors compare instants across UTC and coastal time zones.
    private val isoTimestampRegex = Regex(
        """^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$"""
    )

    private val safePointKinds = setOf(
        "assembly-area", "published-local-assembly-area", "route-high-end", "ves", "computed-boundary-node"
    )

    private val zoneSemanticsSet = setOf(
        "evacuation-zone",
        "modeled-inundation",
    )

    private val disclaimerSets = setOf(
        "oregon-dogami",
        "washington-wgs",
        "california-cgs",
        "alaska-dggs",
        "hawaii-hema",
        "wadnr-wa",
        "dogami-or",
    )

    fun isNonemptyString(value: String?): Boolean = !value.isNullOrBlank()

    fun isFiniteNumber(value: Double?): Boolean = value != null && value.isFinite()

    fun isLngLat(point: LngLat?): Boolean {
        if (point == null) return false
        return point.lng.isFinite() && point.lat.isFinite()
            && point.lng >= -180.0 && point.lng <= 180.0
            && point.lat >= -90.0 && point.lat <= 90.0
    }

    /**
     * A valid GeoJSON LinearRing has at least 4 positions (a closed triangle has
     * 3 corners plus the closing vertex) and its first and last coordinates match.
     */
    fun isLinearRing(ring: LinearRing): Boolean {
        if (ring.size < 4) return false
        if (!ring.all { isLngLat(it) }) return false
        val first = ring.first()
        val last = ring.last()
        return first.lng == last.lng && first.lat == last.lat
    }

    fun isPolygonCoordinates(coords: PolygonCoordinates): Boolean =
        coords.isNotEmpty() && coords.all { isLinearRing(it) }

    fun isAreaGeometry(geometry: AreaGeometry?): Boolean = when (geometry) {
        null -> false
        is AreaGeometry.Polygon -> isPolygonCoordinates(geometry.coordinates)
        is AreaGeometry.MultiPolygon ->
            geometry.coordinates.isNotEmpty() && geometry.coordinates.all { isPolygonCoordinates(it) }
    }

    fun isLineGeometry(geometry: LineGeometry?): Boolean = when (geometry) {
        null -> false
        is LineGeometry.LineString -> geometry.coordinates.size >= 2 && geometry.coordinates.all { isLngLat(it) }
        is LineGeometry.MultiLineString ->
            geometry.coordinates.isNotEmpty() && geometry.coordinates.all { it.size >= 2 && it.all(::isLngLat) }
    }

    fun isBounds(bounds: BBox?): Boolean {
        if (bounds == null) return false
        return isLngLat(LngLat(bounds.west, bounds.south))
            && isLngLat(LngLat(bounds.east, bounds.north))
            && bounds.west < bounds.east
            && bounds.south < bounds.north
    }

    fun isTimestamp(value: String?): Boolean {
        if (value == null || !isoTimestampRegex.matches(value)) return false
        return parseTimestampMillis(value) != null
    }

    /**
     * Parses an ISO 8601 timestamp with offset into epoch milliseconds.
     * Also checks calendar validity (rejecting impossible dates like Feb 30).
     */
    fun parseTimestampMillis(value: String): Long? {
        if (!isoTimestampRegex.matches(value)) return null
        return try {
            val year = value.substring(0, 4).toInt()
            val month = value.substring(5, 7).toInt()
            val day = value.substring(8, 10).toInt()
            val parsed = OffsetDateTime.parse(value)
            if (parsed.year != year || parsed.monthValue != month || parsed.dayOfMonth != day) {
                return null
            }
            Instant.from(parsed).toEpochMilli()
        } catch (_: DateTimeParseException) {
            null
        } catch (_: Exception) {
            null
        }
    }

    fun isSafePointKind(kind: String?): Boolean = kind != null && kind in safePointKinds
    fun isZoneSemantics(value: String?): Boolean = value != null && value in zoneSemanticsSet
    fun isDisclaimerSet(value: String?): Boolean = value != null && value in disclaimerSets
}
