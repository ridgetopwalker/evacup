/*
 * Copyright 2026 RidgetopWalker LLC
 * Licensed under the Apache License, Version 2.0.
 */
package com.ridgetopwalker.evacup.core.areas

import com.ridgetopwalker.evacup.core.TrustedPackKey
import com.ridgetopwalker.evacup.core.pack.PackCrypto
import com.ridgetopwalker.evacup.core.pack.PackReader
import com.ridgetopwalker.evacup.core.pack.PackReaderOptions
import com.ridgetopwalker.evacup.core.pack.PackSource
import com.sun.net.httpserver.HttpServer
import java.io.File
import java.net.HttpURLConnection
import java.net.InetSocketAddress
import java.net.URL
import java.security.KeyPairGenerator
import java.security.Signature
import java.util.Base64
import org.junit.jupiter.api.Assertions.assertArrayEquals
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class PackUrlsTest {
    private val base = "https://app.evacup.app/packs"
    private val glyph = "glyphs/Noto Sans Regular/0-255.pbf"
    private val encodedGlyph = "glyphs/Noto%20Sans%20Regular/0-255.pbf"
    private val catalog = """
        {"version":3,"areas":[{
          "areaId":"wa-7f4c2b8a91e0","dir":"packs/long-beach-wa/",
          "name":"Long Beach","state":"WA","region":"Pacific","bounds":[-125,46,-124,47],
          "pickablePlaces":[],"counts":{"far":0,"bridgeDependent":0,"tightTiming":0},
          "alerts":{"nwsAreas":["WA"],"alertZones":[],"ntwcSegments":[]},
          "zoneSemantics":"evacuation-zone","disclaimerSet":"wadnr-wa","bytes":123
        }]}
    """.trimIndent()
    private val entry = AreasIndexParser.parse(catalog).areas.single()

    @Test
    fun preliminaryDownloadsNeverRewriteTheManifest() {
        assertTrue(PackUrls.isPreliminaryPackFile("zones.json"))
        assertTrue(!PackUrls.isPreliminaryPackFile("manifest.json"))
        assertTrue(!PackUrls.isPreliminaryPackFile("Manifest.json"))
        assertTrue(!PackUrls.isPreliminaryPackFile(""))
    }

    @Test
    fun parsesPublishedCatalogAndResolvesManifest() {
        val file = File("../../web/public/packs/index.json")
        assertTrue(file.isFile, "Published catalog missing at ${file.canonicalPath}")

        val published = AreasIndexParser.parse(file.readText()).areas.single()
        assertEquals("wa-7f4c2b8a91e0", published.areaId)
        assertEquals("packs/long-beach-wa/", published.dir)
        assertEquals("wadnr-wa", published.disclaimerSet)
        assertEquals(
            "https://app.evacup.app/packs/long-beach-wa/manifest.json",
            PackUrls.file(PackUrls.packBase(base, published), "manifest.json"),
        )
    }

    @Test
    fun parsesOptionalDirectory() {
        assertEquals("packs/long-beach-wa/", entry.dir)
        val field = """"dir":"packs/long-beach-wa/","""
        for (replacement in listOf("", """"dir":null,""")) {
            assertNull(AreasIndexParser.parse(catalog.replace(field, replacement)).areas.single().dir)
        }
    }

    @Test
    fun resolvesPublishedUrlsAndLegacyFallback() {
        assertEquals("https://app.evacup.app/packs/index.json", PackUrls.catalog(base))
        for (dir in listOf(entry.dir, "/packs/long-beach-wa", "long-beach-wa/")) {
            val folder = PackUrls.packBase(base, entry.copy(dir = dir))
            assertEquals("$base/long-beach-wa/manifest.json", PackUrls.file(folder, "manifest.json"))
        }
        for (dir in listOf(null, "", "  ")) {
            assertEquals("$base/${entry.areaId}", PackUrls.packBase(base, entry.copy(dir = dir)))
        }
    }

    @Test
    fun rejectsUnsafePaths() {
        assertThrows(IllegalArgumentException::class.java) { PackUrls.packBase(base, entry.copy(dir = "packs/")) }
        for (path in listOf("../escape", "a/../b", "a/./b", "a//b", "https://other.test", "a\\b")) {
            assertThrows(IllegalArgumentException::class.java) { PackUrls.packBase(base, entry.copy(dir = path)) }
            assertThrows(IllegalArgumentException::class.java) { PackUrls.file(base, path) }
        }
    }

    @Test
    fun encodesRawUtf8Segments() {
        assertEquals("$base/$encodedGlyph", PackUrls.file(base, glyph))
        assertEquals("$base/caf%C3%A9/A%20B", PackUrls.packBase(base, entry.copy(dir = "packs/café/A B/")))
        assertEquals("$base/~a-_.%2B%25%23%3F", PackUrls.file(base, "~a-_.+%#?"))
    }

    @Test
    fun downloadsAndVerifiesSignedPack() {
        val bytes = byteArrayOf(1, 2, 3)
        val keys = KeyPairGenerator.getInstance("Ed25519").generateKeyPair()
        val publicKey = Base64.getEncoder().encodeToString(keys.public.encoded)
        val trusted = TrustedPackKey("test", "Ed25519", publicKey, "2026-12-20T00:00:00Z", "test")
        fun manifest(signature: String) = """
            {"schemaVersion":1,"packId":"${entry.areaId}","region":"Pacific",
             "builtAt":"2026-12-20T12:00:00Z","sources":[],
             "files":[{"path":"$glyph","bytes":${bytes.size},"sha256":"${PackCrypto.sha256Hex(bytes)}"}],
             "signature":{"algorithm":"Ed25519","keyId":"test","value":"$signature"}}
        """.trimIndent().toByteArray()
        val draft = PackReader(object : PackSource {
            override fun getBytes(path: String) = manifest("")
        }).loadManifest()
        val signer = Signature.getInstance("Ed25519")
        signer.initSign(keys.private)
        signer.update(PackCrypto.packSignaturePayload(draft))
        val signed = manifest(Base64.getEncoder().encodeToString(signer.sign()))

        val responses = mapOf(
            "/packs/index.json" to catalog.toByteArray(),
            "/packs/long-beach-wa/manifest.json" to signed,
            "/packs/long-beach-wa/$encodedGlyph" to bytes,
        )
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/") { exchange ->
            val body = responses[exchange.requestURI.rawPath]
            if (body == null) {
                exchange.sendResponseHeaders(404, -1)
                exchange.close()
            } else {
                exchange.sendResponseHeaders(200, body.size.toLong())
                exchange.responseBody.use { it.write(body) }
            }
        }
        server.start()
        try {
            val local = "http://127.0.0.1:${server.address.port}/packs"
            val index = AreasIndexParser.parse(get(PackUrls.catalog(local)).decodeToString())
            val folder = PackUrls.packBase(local, index.areas.single())
            val source = object : PackSource {
                override fun getBytes(path: String): ByteArray {
                    val downloaded = get(PackUrls.file(folder, path))
                    if (path == glyph) assertArrayEquals(bytes, downloaded)
                    return downloaded
                }
            }
            val verifier = PackCrypto.createEd25519Verifier(listOf(trusted))
            val reader = PackReader(source, PackReaderOptions(verifySignature = verifier))
            assertEquals(glyph, reader.loadManifest().files.single().path)
            assertTrue(reader.verifyAllFiles().ok)
        } finally {
            server.stop(0)
        }
    }

    private fun get(url: String): ByteArray {
        val connection = URL(url).openConnection() as HttpURLConnection
        return try {
            connection.connectTimeout = 5000
            connection.readTimeout = 5000
            connection.inputStream.use { it.readBytes() }
        } finally {
            connection.disconnect()
        }
    }
}
