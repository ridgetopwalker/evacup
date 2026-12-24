/*
 * Copyright 2026 RidgetopWalker LLC
 * Licensed under the Apache License, Version 2.0.
 */
package com.ridgetopwalker.evacup.core

import com.ridgetopwalker.evacup.core.basemap.OfflineMapStyle
import com.ridgetopwalker.evacup.core.basemap.OfflinePackTileServer
import com.ridgetopwalker.evacup.core.basemap.PmTilesArchive
import com.ridgetopwalker.evacup.core.json.Json
import com.ridgetopwalker.evacup.core.json.JsonValue
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest

/**
 * Checks the offline basemap pieces against the real live Long Beach pack copy
 * in src/test/resources/live-packs/long-beach-wa.
 */
class OfflineBasemapTest {
    private val packDir = File("src/test/resources/live-packs/long-beach-wa")

    private fun sha(b: ByteArray) = MessageDigest.getInstance("SHA-256").digest(b).joinToString("") { "%02x".format(it) }

    private fun style(base: String? = "http://127.0.0.1:40123/abc"): JsonValue.Obj =
        Json.parse(OfflineMapStyle.build(base)) as JsonValue.Obj

    private fun layerIds(s: JsonValue.Obj): List<String> =
        s.arr("layers")!!.items.map { (it as JsonValue.Obj).str("id")!! }

    @Test
    fun styleContainsEveryBasemapAndOverlayLayer() {
        val ids = layerIds(style())
        for (id in OfflineMapStyle.BASEMAP_LAYER_IDS + OfflineMapStyle.OVERLAY_LAYER_IDS) {
            assertTrue(ids.contains(id), "missing layer " + id)
        }
        // Key basemap groups: water, land, parks, roads, buildings, labels.
        for (id in listOf("water", "earth", "landcover", "landuse-green", "roads-minor", "roads-highway", "buildings", "place-labels", "road-labels")) {
            assertTrue(ids.contains(id), "missing " + id)
        }
        for (id in listOf("evacup-zones-fill", "evacup-evac-routes-line", "evacup-route-line", "evacup-points-circle")) {
            assertTrue(ids.contains(id), "missing overlay " + id)
        }
        // Zones above land, labels above zones, safe points on top.
        assertTrue(ids.indexOf("evacup-zones-fill") > ids.indexOf("roads-highway"))
        assertTrue(ids.indexOf("place-labels") > ids.indexOf("evacup-zones-fill"))
        assertEquals("evacup-points-circle", ids.last())
        assertEquals(ids.size, ids.toSet().size, "duplicate layer ids")
    }

    @Test
    fun styleLayersPointAtSourcesThatExist() {
        val s = style()
        val sources = s.obj("sources")!!.fields.keys
        for (l in s.arr("layers")!!.items.map { it as JsonValue.Obj }) {
            val src = l.str("source") ?: continue
            assertTrue(sources.contains(src), l.str("id") + " uses unknown source " + src)
        }
    }

    @Test
    fun everyStyleUrlIsLoopbackOnly() {
        val json = OfflineMapStyle.build("http://127.0.0.1:40123/abc")
        val urls = Regex("\"(https?|pmtiles|mbtiles|file|asset)://[^\"]*\"").findAll(json).map { it.value.trim('"') }.toList()
        assertEquals(3, urls.size, "expected tiles, glyphs and sprite URLs, got " + urls)
        for (u in urls) assertTrue(u.startsWith("http://127.0.0.1:40123/abc/"), "non-loopback URL " + u)
        assertFalse(json.contains("https://"))
        assertFalse(json.contains("__BASE__"))
        val s = style()
        assertTrue(s.str("glyphs")!!.endsWith("/glyphs/{fontstack}/{range}.pbf"))
        assertTrue(s.str("sprite")!!.endsWith("/sprites/light"))
    }

    @Test
    fun noPackGivesPlainBackgroundFallback() {
        assertEquals(listOf("background"), layerIds(style(null)))
    }

    @Test
    fun styleBuildRejectsNonLoopbackBaseUrl() {
        var threw = false
        try { OfflineMapStyle.build("https://tiles.example.com") } catch (e: IllegalArgumentException) { threw = true }
        assertTrue(threw)
    }

    @Test
    fun pmTilesReaderReturnsVectorTilesInsideLongBeachBounds() {
        PmTilesArchive(File(packDir, "basemap.pmtiles")).use { a ->
            assertEquals(1, a.tileType)
            assertEquals(15, a.maxZoom)
            val t = a.getTile(14, 2547, 5805)
            assertNotNull(t, "expected a tile over Long Beach")
            assertFalse(t!![0].toInt() == 0x1f && t[1].toInt() and 0xff == 0x8b, "tile should be decompressed")
            assertNull(a.getTile(14, 8000, 5000))
        }
    }

    @Test
    fun loopbackServerServesTilesGlyphsSpritesAndRefusesOtherPaths() {
        OfflinePackTileServer(packDir).use { srv ->
            assertTrue(srv.hasBasemap)
            assertTrue(srv.baseUrl.startsWith("http://127.0.0.1:"))
            val origin = srv.baseUrl.substringBeforeLast('/')
            val base = "/" + srv.baseUrl.substringAfterLast('/')
            fun get(path: String): Pair<Int, ByteArray> {
                val c = URL(origin + path).openConnection() as HttpURLConnection
                c.connectTimeout = 5000
                c.readTimeout = 5000
                val code = c.responseCode
                val body = if (code == 200) c.inputStream.readBytes() else ByteArray(0)
                c.disconnect()
                return code to body
            }
            val (tc, tb) = get(base + "/basemap/14/2547/5805.mvt")
            assertEquals(200, tc)
            PmTilesArchive(File(packDir, "basemap.pmtiles")).use { a -> assertEquals(sha(a.getTile(14, 2547, 5805)!!), sha(tb)) }
            assertEquals(200, get(base + "/glyphs/Noto%20Sans%20Regular/0-255.pbf").first)
            assertEquals(200, get(base + "/glyphs/Noto%20Sans%20Medium/256-511.pbf").first)
            assertEquals(200, get(base + "/sprites/light.json").first)
            assertEquals(200, get(base + "/sprites/light%402x.png").first)
            assertEquals(204, get(base + "/basemap/14/8000/5000.mvt").first)
            assertEquals(404, get("/wrongtoken/sprites/light.json").first)
            assertEquals(404, get(base + "/manifest.json").first)
            assertEquals(404, get(base + "/glyphs/../../manifest.json").first)
        }
    }
}
