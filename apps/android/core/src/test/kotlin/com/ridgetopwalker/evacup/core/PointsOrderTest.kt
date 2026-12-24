/*
 * Copyright 2026 RidgetopWalker LLC
 * Licensed under the Apache License, Version 2.0.
 */
package com.ridgetopwalker.evacup.core

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test

/** Sean (Dec 21, 2026): order the points list by proximity to the user, or north to south if unknown. */
class PointsOrderTest {
    private data class P(val name: String, val loc: LngLat?)

    private val pts = listOf(
        P("South", LngLat(-124.0, 46.30)),
        P("North B", LngLat(-124.1, 46.55)),
        P("Middle", LngLat(-124.0, 46.40)),
        P("North A", LngLat(-124.2, 46.55)),
        P("No spot", null),
    )

    private fun names(list: List<P>) = list.map { it.name }

    @Test
    fun nearestFirstWhenLocationKnown() {
        val ordered = PointsOrder.sort(pts, LngLat(-124.0, 46.31), { it.loc }, { it.name })
        assertEquals(listOf("South", "Middle", "North B", "North A", "No spot"), names(ordered))
    }

    @Test
    fun northToSouthThenNameWhenLocationUnknown() {
        val ordered = PointsOrder.sort(pts, null, { it.loc }, { it.name })
        assertEquals(listOf("North A", "North B", "Middle", "South", "No spot"), names(ordered))
    }

    @Test
    fun samePlaceTiesAreDeterministic() {
        val spot = LngLat(-124.0, 46.40)
        val twins = listOf(P("beta", spot), P("Alpha", spot), P("Far", LngLat(-124.0, 46.20)))
        val reversedTwins = listOf(twins[1], twins[0], twins[2])

        // Location known: equal distances keep their input order (stable sort), every time.
        val from = LngLat(-124.0, 46.41)
        assertEquals(listOf("beta", "Alpha", "Far"), names(PointsOrder.sort(twins, from, { it.loc }, { it.name })))
        assertEquals(listOf("beta", "Alpha", "Far"), names(PointsOrder.sort(twins, from, { it.loc }, { it.name })))
        assertEquals(listOf("Alpha", "beta", "Far"), names(PointsOrder.sort(reversedTwins, from, { it.loc }, { it.name })))

        // Location unknown: equal latitudes break by name (case-insensitive), whatever the input order.
        assertEquals(listOf("Alpha", "beta", "Far"), names(PointsOrder.sort(twins, null, { it.loc }, { it.name })))
        assertEquals(listOf("Alpha", "beta", "Far"), names(PointsOrder.sort(reversedTwins, null, { it.loc }, { it.name })))
    }
}
