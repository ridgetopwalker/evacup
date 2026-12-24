/*
 * Copyright 2026 RidgetopWalker LLC
 * Licensed under the Apache License, Version 2.0.
 */
package com.ridgetopwalker.evacup.core

import com.ridgetopwalker.evacup.core.geo.OfficialPointHazard
import com.ridgetopwalker.evacup.core.pack.PackCrypto
import com.ridgetopwalker.evacup.core.pack.PackReader
import com.ridgetopwalker.evacup.core.pack.PackReaderOptions
import com.ridgetopwalker.evacup.core.pack.PackSource
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

/**
 * Sean (Dec 21, 2026): official points on the safe-zone border stay, official points inside the
 * danger zone are not auto-added. Checks the rule on the real Long Beach, WA pack, the same files
 * the web test apps/web/test/official-point-hazard.test.ts checks.
 */
class OfficialPointHazardTest {
    private val root = "live-packs/long-beach-wa/"

    private val source = object : PackSource {
        override fun getBytes(path: String): ByteArray =
            checkNotNull(javaClass.classLoader.getResourceAsStream(root + path)) { "Missing " + root + path }
                .use { it.readBytes() }
    }

    private fun reader() = PackReader(
        source,
        PackReaderOptions(verifySignature = PackCrypto.createEd25519Verifier(PackCrypto.loadBundledTrustedPackKeys())),
    )

    private fun square(x0: Double, y0: Double, x1: Double, y1: Double) = HazardZone(
        id = "sq", hazard = "tsunami", sourceId = "test",
        geometry = AreaGeometry.Polygon(listOf(listOf(LngLat(x0, y0), LngLat(x1, y0), LngLat(x1, y1), LngLat(x0, y1), LngLat(x0, y0)))),
    )

    @Test
    fun toleranceIsTenMetres() {
        assertEquals(10.0, OfficialPointHazard.BORDER_TOLERANCE_M)
    }

    @Test
    fun classifiesSyntheticPoints() {
        val zones = ZoneSet(listOf(square(0.0, 0.0, 1.0, 1.0)))
        assertEquals(OfficialPointHazard.Placement.SAFE, OfficialPointHazard.classify(LngLat(0.5, -0.001), zones).placement)
        assertEquals(OfficialPointHazard.Placement.BORDER, OfficialPointHazard.classify(LngLat(0.5, 7.0 / 110_946.0), zones).placement)
        assertEquals(OfficialPointHazard.Placement.DANGER, OfficialPointHazard.classify(LngLat(0.5, 400.0 / 110_946.0), zones).placement)
        assertEquals(OfficialPointHazard.Placement.UNKNOWN, OfficialPointHazard.classify(LngLat(0.5, 0.5), ZoneSet(emptyList())).placement)
    }

    @Test
    fun overlappingHazardPolygonsDoNotMakeAnInsideEdgeCountAsSafeGround() {
        // The shared edge at lng 0.5 lies inside the combined hazard, so a point next to it is deep inside.
        val zones = ZoneSet(listOf(square(0.0, 0.0, 1.0, 1.0), square(0.5, 0.0, 1.5, 1.0)))
        val nearShared = LngLat(0.5 + 5.0 / (111_319.49 * kotlin.math.cos(0.5 * Math.PI / 180)), 0.5)
        val check = OfficialPointHazard.classify(nearShared, zones)
        assertEquals(OfficialPointHazard.Placement.DANGER, check.placement)
        assertTrue(check.boundaryDistanceM!! > 1000.0)
    }

    @Test
    fun keepsEveryOfficialPointWhenThereAreNoHazardPolygons() {
        // No hazard polygons means the check cannot tell, so nothing is dropped (as before this rule).
        val points = listOf(
            SafePoint(id = "a", kind = "assembly", coordinates = LngLat(0.5, 0.5), sourceId = "test"),
            SafePoint(id = "b", kind = "assembly", coordinates = LngLat(-124.044574, 46.47903), sourceId = "test"),
        )
        assertEquals(points, OfficialPointHazard.autoAddedOfficialPoints(points, ZoneSet(emptyList())))
        assertEquals(points, OfficialPointHazard.autoAddedOfficialPoints(points, null))
    }

    @Test
    fun longBeachPackDropsOnlyUStreet() {
        val r = reader()
        val zones = r.loadZones()
        val points = r.loadSafePoints()
        assertEquals(11, points.size)
        val placement = points.associate { (it.name ?: it.id) to OfficialPointHazard.classify(it.coordinates, zones) }
        for (name in listOf(
            "Long Beach Assembly Area", "North Head Rd #2", "Willapa Wildlife Refuge HQ", "School Hill",
            "North Head Rd #3", "North Head Rd #1", "China Hill",
        )) {
            assertEquals(OfficialPointHazard.Placement.SAFE, placement[name]?.placement, name)
        }
        for (name in listOf("Surfside Inn and Golf Course parking areas", "Douglas Drive", "Oysterville Road and Stackpole Road")) {
            assertEquals(OfficialPointHazard.Placement.BORDER, placement[name]?.placement, name)
        }
        val uStreet = placement["U Street south of Bay Avenue"]!!
        assertEquals(OfficialPointHazard.Placement.DANGER, uStreet.placement)
        assertTrue(uStreet.boundaryDistanceM!! > 400.0)

        val kept = OfficialPointHazard.autoAddedOfficialPoints(points, zones)
        assertEquals(10, kept.size)
        assertFalse(kept.any { it.name == "U Street south of Bay Avenue" })
    }

    @Test
    fun customPointsOnTheBorderAreAllowedButDeepInsideIsNot() {
        // Sean (Dec 21, 2026): "Custom points on the border are also allowed." Same 10 m rule as official points.
        val r = reader()
        val zones = r.loadZones()
        val douglasDrive = LngLat(-124.032892, 46.538917) // 5.7 m inside
        val surfside = LngLat(-124.054232, 46.530759) // 0.03 m inside
        val uStreet = LngLat(-124.044574, 46.47903) // 423 m inside
        val schoolHill = LngLat(-124.038983, 46.311321) // outside
        assertEquals(OfficialPointHazard.Placement.BORDER, OfficialPointHazard.classify(douglasDrive, zones).placement)
        assertEquals(OfficialPointHazard.Placement.BORDER, OfficialPointHazard.classify(surfside, zones).placement)
        assertEquals(OfficialPointHazard.Placement.DANGER, OfficialPointHazard.classify(uStreet, zones).placement)
        assertEquals(OfficialPointHazard.Placement.SAFE, OfficialPointHazard.classify(schoolHill, zones).placement)
    }
}
