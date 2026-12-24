/*
 * Copyright 2026 RidgetopWalker LLC
 * Licensed under the Apache License, Version 2.0.
 */
package com.ridgetopwalker.evacup.core.pack

import com.ridgetopwalker.evacup.core.json.Json
import com.ridgetopwalker.evacup.core.json.JsonValue
import com.sun.net.httpserver.HttpServer
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.io.File
import java.net.HttpURLConnection
import java.net.InetSocketAddress
import java.net.URL
import java.net.URLDecoder
import java.nio.charset.StandardCharsets
import java.nio.file.Files

class PackDownloadStagingTest {
    @Test
    fun downloadAndVerifyAreaSucceedsWithRealStageDirAndPackFiles() {
        val server = startPackServer()
        val stageDir = Files.createTempDirectory("evacup-stage").toFile()
        try {
            val store = MemoryRollbackStore()
            val verifier = PackCrypto.createEd25519Verifier(PackCrypto.loadBundledTrustedPackKeys())
            val packBase = "http://127.0.0.1:${server.address.port}/packs/long-beach-wa"
            val manifest = PackDownloadStaging.downloadAndVerifyArea(
                stageDir = stageDir,
                packBaseUrl = packBase,
                areaId = "wa-7f4c2b8a91e0",
                lineage = "long-beach-wa",
                fetch = ::httpGet,
                optionsFor = { preview ->
                    PackDownloadStaging.previewOptions(
                        verifySignature = verifier,
                        verifyHybrid = null,
                        store = store,
                        packId = preview.packId,
                        areaId = "wa-7f4c2b8a91e0",
                        lineage = "long-beach-wa",
                    ) to PackDownloadStaging.stagedOptions(
                        verifySignature = verifier,
                        verifyHybrid = null,
                        store = store,
                        packId = preview.packId,
                        areaId = "wa-7f4c2b8a91e0",
                        lineage = "long-beach-wa",
                    )
                },
            )
            assertEquals("long-beach-wa", manifest.packId)
            assertTrue(File(stageDir, "manifest.json").isFile)
            assertTrue(File(stageDir, "zones.json").isFile)
            assertTrue(PackReader(PackDownloadStaging.fileSource(stageDir)).verifyAllFiles().ok)
        } finally {
            server.stop(0)
            stageDir.deleteRecursively()
        }
    }

    @Test
    fun rollbackStoreBeforeFilesAreDownloadedFailsClosed() {
        val stageDir = Files.createTempDirectory("evacup-preview").toFile()
        try {
            File(stageDir, "manifest.json").writeBytes(resource("manifest.json"))
            val store = MemoryRollbackStore()
            val verifier = PackCrypto.createEd25519Verifier(PackCrypto.loadBundledTrustedPackKeys())
            val error = assertThrows(IllegalStateException::class.java) {
                PackReader(
                    PackDownloadStaging.fileSource(stageDir),
                    PackReaderOptions(
                        verifySignature = verifier,
                        rollbackStore = store,
                        commitRollbackFloors = false,
                    ),
                ).loadManifest()
            }
            assertTrue(error.message!!.contains("verification"))
            val preview = PackReader(
                PackDownloadStaging.fileSource(stageDir),
                PackDownloadStaging.previewOptions(
                    verifySignature = verifier,
                    verifyHybrid = null,
                    store = store,
                    packId = "long-beach-wa",
                    areaId = "wa-7f4c2b8a91e0",
                    lineage = "long-beach-wa",
                ),
            ).loadManifest()
            assertEquals("long-beach-wa", preview.packId)
        } finally {
            stageDir.deleteRecursively()
        }
    }

    @Test
    fun lineageFloorRejectsLegacyDowngrade() {
        val store = MemoryRollbackStore()
        store.acceptFloors("wa-7f4c2b8a91e0", "2026-12-20T00:00:00Z", 4)
        val reader = PackReader(
            liveSource(),
            PackReaderOptions(
                verifySignature = PackCrypto.createEd25519Verifier(PackCrypto.loadBundledTrustedPackKeys()),
                rollbackStore = store,
                rollbackIds = PackRollbackFloors.ids("long-beach-wa", "wa-7f4c2b8a91e0", "long-beach-wa"),
            ),
        )
        val error = assertThrows(IllegalStateException::class.java) { reader.loadManifest() }
        assertTrue(error.message!!.contains("rollback floor"))
    }

    @Test
    fun unpinnedRootIsNotAMirrorIntegrityFailure() {
        assertFalse(PackIntegrity.isMirrorIntegrityFailure("Production v3 ingestion requires a pinned root fingerprint"))
        assertFalse(PackIntegrity.isMirrorIntegrityFailure("root-unpinned"))
        assertTrue(PackIntegrity.isMirrorIntegrityFailure("Root pin does not match root/1.json"))
        assertTrue(PackIntegrity.isMirrorIntegrityFailure("Pack file verification failed: zones.json"))
    }

    private fun startPackServer(): HttpServer {
        val manifest = Json.parse(String(resource("manifest.json"), Charsets.UTF_8)) as JsonValue.Obj
        val files = mutableMapOf("manifest.json" to resource("manifest.json"))
        for (item in manifest.arr("files")!!.items) {
            val path = (item as JsonValue.Obj).str("path")!!
            files[path] = resource(path)
        }
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/") { exchange ->
            val raw = exchange.requestURI.rawPath.removePrefix("/packs/long-beach-wa/")
            val path = URLDecoder.decode(raw, StandardCharsets.UTF_8)
            val body = files[path]
            if (body == null) {
                exchange.sendResponseHeaders(404, -1)
                exchange.close()
            } else {
                exchange.sendResponseHeaders(200, body.size.toLong())
                exchange.responseBody.use { it.write(body) }
            }
        }
        server.start()
        return server
    }

    private fun liveSource(): PackSource = object : PackSource {
        override fun getBytes(path: String): ByteArray = resource(path)
    }

    private fun resource(path: String): ByteArray =
        checkNotNull(javaClass.classLoader.getResourceAsStream("live-packs/long-beach-wa/$path")) {
            "Missing live pack fixture $path"
        }.use { it.readBytes() }

    private fun httpGet(url: String): ByteArray {
        val connection = URL(url).openConnection() as HttpURLConnection
        return try {
            connection.connectTimeout = 5000
            connection.readTimeout = 15000
            if (connection.responseCode !in 200..299) {
                throw IllegalStateException("HTTP ${connection.responseCode} fetching $url")
            }
            connection.inputStream.use { it.readBytes() }
        } finally {
            connection.disconnect()
        }
    }

    private class MemoryRollbackStore : RollbackStore {
        private val floors = HashMap<String, String>()
        private val sequences = HashMap<String, Long>()
        override fun getMinimumBuiltAt(packId: String): String? = floors[packId]
        override fun setMinimumBuiltAt(packId: String, builtAt: String) { floors[packId] = builtAt }
        override fun getMinimumSequence(packId: String): Long? = sequences[packId]
        override fun setMinimumSequence(packId: String, sequence: Long) { sequences[packId] = sequence }
        override fun acceptFloors(packId: String, builtAt: String, sequence: Long?): Boolean {
            val existingSeq = sequences[packId]
            if (existingSeq != null && (sequence == null || sequence < existingSeq)) return false
            floors[packId] = builtAt
            if (sequence != null) sequences[packId] = sequence
            return true
        }
    }
}
