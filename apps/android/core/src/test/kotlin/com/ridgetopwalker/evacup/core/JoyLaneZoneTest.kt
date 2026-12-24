/*
 * Copyright 2026 RidgetopWalker LLC
 * Licensed under the Apache License, Version 2.0.
 */
package com.ridgetopwalker.evacup.core

import com.ridgetopwalker.evacup.core.geo.Geometry
import com.ridgetopwalker.evacup.core.pack.PackCrypto
import com.ridgetopwalker.evacup.core.pack.PackReader
import com.ridgetopwalker.evacup.core.pack.PackReaderOptions
import com.ridgetopwalker.evacup.core.pack.PackSource
import kotlin.math.cos
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test

/**
 * Joy Lane (OSM way 6083286), Nahcotta, Pacific County, WA.
 *
 * Why: Sean reported (Dec 21, 2026) that the in-zone double-check fired for a point on the north end
 * of Joy Lane. The lane lies inside a safe island (an interior ring) of the local Cascadia zone,
 * about 60 m from the nearest hazard edge at its north end, so the zone data says it is outside.
 * The custom-point flow uses classifyTsunamiZoneLocation with nearDistanceM = 0, so "near" never
 * counts as inside there.
 */
class JoyLaneZoneTest {
    private val joyLane = listOf(
        LngLat(-124.0281997, 46.5162073), // north end
        LngLat(-124.0280918, 46.5161775),
        LngLat(-124.0280106, 46.5161194),
        LngLat(-124.0279028, 46.5159699),
        LngLat(-124.027845, 46.5158478),
        LngLat(-124.0278033, 46.5156511),
        LngLat(-124.0277454, 46.5151854),
        LngLat(-124.0277232, 46.5147583),
        LngLat(-124.0277219, 46.5143318),
        LngLat(-124.0277493, 46.514216),
    )

    private fun zones(): ZoneSet {
        val source = object : PackSource {
            override fun getBytes(path: String): ByteArray =
                checkNotNull(javaClass.classLoader.getResourceAsStream("live-packs/long-beach-wa/" + path)) {
                    "Missing live pack fixture " + path
                }.use { it.readBytes() }
        }
        return PackReader(
            source,
            PackReaderOptions(verifySignature = PackCrypto.createEd25519Verifier(PackCrypto.loadBundledTrustedPackKeys())),
        ).loadZones()
    }

    @Test
    fun joyLaneIsOutsideTheHazardZones() {
        val z = zones()
        for (p in joyLane) {
            assertEquals(ZoneStatus.OUTSIDE, Geometry.classifyTsunamiZoneLocation(p, z, nearDistanceM = 0.0), p.toString())
        }
    }

    @Test
    fun spotWestOfJoyLaneNorthEndIsInside() {
        val north = joyLane.first()
        val west = LngLat(north.lng - 120.0 / (111320.0 * cos(Math.toRadians(46.516))), north.lat)
        assertEquals(ZoneStatus.INSIDE, Geometry.classifyTsunamiZoneLocation(west, zones(), nearDistanceM = 0.0))
    }
}
