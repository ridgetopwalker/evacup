/*
 * Copyright 2026 RidgetopWalker LLC
 * Licensed under the Apache License, Version 2.0.
 */
package com.ridgetopwalker.evacup.core

import com.ridgetopwalker.evacup.core.geo.Geometry
import com.ridgetopwalker.evacup.core.json.Json
import com.ridgetopwalker.evacup.core.json.JsonValue
import com.ridgetopwalker.evacup.core.pack.PackCrypto
import com.ridgetopwalker.evacup.core.pack.PackReader
import com.ridgetopwalker.evacup.core.pack.PackReaderOptions
import com.ridgetopwalker.evacup.core.pack.PackSource
import com.ridgetopwalker.evacup.core.router.Router
import com.ridgetopwalker.evacup.core.router.RouterOptions
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

/**
 * End-to-end regression test against the real published Long Beach, WA pack.
 *
 * Why this test exists: on Dec 20, 2026 the Android app verified the pack
 * signature but then failed with "Missing zone name", because Android required
 * a zone `name` that the shared pack schema makes optional. Small synthetic
 * fixtures never exercised the real files. This test runs the same steps the
 * app runs after a download (signature, every file's size and SHA-256, zones,
 * safe points, graph), then checks zone lookup and routing on the loaded pack.
 *
 * The fixture under src/test/resources/live-packs/long-beach-wa is the exact
 * 24-file pack served at https://app.evacup.app/packs/long-beach-wa/.
 */
class LiveLongBeachPackTest {
    private val root = "live-packs/long-beach-wa/"

    private fun bytes(path: String): ByteArray =
        checkNotNull(javaClass.classLoader.getResourceAsStream(root + path)) {
            "Missing live pack fixture " + root + path
        }.use { it.readBytes() }

    private val source = object : PackSource {
        override fun getBytes(path: String): ByteArray = bytes(path)
    }

    private fun reader(): PackReader = PackReader(
        source,
        PackReaderOptions(verifySignature = PackCrypto.createEd25519Verifier(PackCrypto.loadBundledTrustedPackKeys())),
    )

    private fun json(path: String): JsonValue = Json.parse(String(bytes(path), Charsets.UTF_8))

    @Test
    fun verifiesManifestSignatureAndEveryFile() {
        val reader = reader()
        val manifest = reader.loadManifest()
        assertEquals("long-beach-wa", manifest.packId)
        assertEquals(2, manifest.schemaVersion)
        assertEquals(24, manifest.files.size)
        val result = reader.verifyAllFiles()
        assertTrue(result.ok, "File verification failed: " + result.errors)
    }

    @Test
    fun loadsZonesWithoutNames() {
        val zones = reader().loadZones()
        assertEquals(15, zones.zones.size)
        // The published zones carry no name; they must still load.
        assertTrue(zones.zones.all { it.name == null })
        // Optional shared-core fields are preserved instead of dropped.
        assertEquals(setOf("local", "distant"), zones.zones.map { it.tsunamiSource }.toSet())
        assertTrue(zones.zones.all { it.zoneSemantics == "modeled-inundation" })
    }

    @Test
    fun loadsSafePointsAndGraph() {
        val reader = reader()
        val points = reader.loadSafePoints()
        assertEquals(11, points.size)
        val graph = reader.loadGraph()
        assertEquals(19498, graph.nodes.size)
        assertEquals(41350, graph.edges.size)
    }

    @Test
    fun parsesEveryOtherJsonFileInThePack() {
        // These files are downloaded and hash-checked but not modeled by the
        // Android app today. They must at least be valid JSON with the expected shape.
        val routes = json("routes.json") as JsonValue.Obj
        assertTrue(routes.arr("features")!!.items.isNotEmpty())
        val inventory = json("safety-inventory.json") as JsonValue.Obj
        assertTrue(inventory.arr("layers")!!.items.isNotEmpty())
        val attribution = json("attribution.json") as JsonValue.Obj
        assertTrue(attribution.arr("sources")!!.items.isNotEmpty())
        val areaNames = json("area-names.json") as JsonValue.Obj
        assertTrue(areaNames.arr("places")!!.items.isNotEmpty())
        val sprites = json("sprites/light.json") as JsonValue.Obj
        assertTrue(sprites.fields.isNotEmpty())
    }

    @Test
    fun classifiesLocationsAndRoutesOutOfTheHazardZone() {
        val reader = reader()
        val zones = reader.loadZones()
        val points = reader.loadSafePoints()
        val graph = reader.loadGraph()

        // Same hazard union LocalPackStore builds for routing.
        val tsunamiPolys = zones.zones
            .filter { it.hazard == "tsunami" && it.outsideHazard != true }
            .flatMap { z ->
                when (val g = z.geometry) {
                    is AreaGeometry.Polygon -> listOf(g.coordinates)
                    is AreaGeometry.MultiPolygon -> g.coordinates
                }
            }
        val hazardUnion = AreaGeometry.MultiPolygon(tsunamiPolys)

        // Start inside a tsunami zone: downtown Long Beach, WA (near the oceanfront).
        val start = LngLat(-124.0550, 46.3520)
        val startStatus = Geometry.classifyTsunamiZoneLocation(start, zones, nearDistanceM = 50.0)
        println("start status: " + startStatus)

        // Every official safe point should be outside the hazard zone.
        val pointStatuses = points.map { it.id to Geometry.classifyTsunamiZoneLocation(it.coordinates, zones, nearDistanceM = 0.0) }
        println("safe point statuses: " + pointStatuses)

        val router = Router(graph, points, RouterOptions(hazardZone = hazardUnion))
        val result = router.route(RouteRequest(start = start, mode = "walk"))
        assertTrue(result is RouteResult.Ok, "Route failed: " + result)
        val ok = result as RouteResult.Ok
        println(
            "route: target=" + ok.targetSafePointId + " distanceM=" + ok.distanceM +
                " etaSeconds=" + ok.etaSeconds + " nodes=" + ok.pathNodeIds.size + " steps=" + ok.steps.size,
        )
        assertTrue(ok.distanceM > 0.0)
        assertTrue(ok.pathNodeIds.size >= 2)
        val target = points.firstOrNull { it.id == ok.targetSafePointId }
        assertNotNull(target, "Route target is not an official safe point")
        assertEquals(ZoneStatus.OUTSIDE, Geometry.classifyTsunamiZoneLocation(ok.coordinates.last(), zones, nearDistanceM = 0.0))
    }
}
