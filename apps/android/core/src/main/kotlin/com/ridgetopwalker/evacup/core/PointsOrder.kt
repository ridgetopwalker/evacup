/*
 * Copyright 2026 RidgetopWalker LLC
 * Licensed under the Apache License, Version 2.0.
 */
package com.ridgetopwalker.evacup.core

import kotlin.math.asin
import kotlin.math.cos
import kotlin.math.min
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * Points list order (Sean, Dec 21, 2026): "Order the points list by proximity to user, if unknown
 * do it north to south".
 *
 * - User location known: nearest first (straight-line distance).
 * - User location unknown: north to south (highest latitude first), then by name so ties always
 *   come out the same way.
 * Points without a location go last. The sort is stable, so otherwise-equal points keep their order.
 */
object PointsOrder {
    fun straightLineMeters(from: LngLat, to: LngLat): Double {
        val r = 6_371_008.8
        val dLat = Math.toRadians(to.lat - from.lat)
        val dLon = Math.toRadians(to.lng - from.lng)
        val a = sin(dLat / 2) * sin(dLat / 2) +
            cos(Math.toRadians(from.lat)) * cos(Math.toRadians(to.lat)) * sin(dLon / 2) * sin(dLon / 2)
        return 2 * r * asin(min(1.0, sqrt(a)))
    }

    fun <T> sort(points: List<T>, from: LngLat?, location: (T) -> LngLat?, name: (T) -> String): List<T> {
        val located = points.filter { location(it) != null }
        val unlocated = points.filter { location(it) == null }
        val sorted = if (from != null) {
            located.sortedBy { straightLineMeters(from, location(it)!!) }
        } else {
            located.sortedWith(compareByDescending<T> { location(it)!!.lat }.thenBy(String.CASE_INSENSITIVE_ORDER) { name(it) })
        }
        return sorted + unlocated
    }
}
