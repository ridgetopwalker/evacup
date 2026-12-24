/*
 * Copyright 2026 RidgetopWalker LLC
 * Licensed under the Apache License, Version 2.0.
 */
package com.ridgetopwalker.evacup.core.areas

import com.ridgetopwalker.evacup.core.pack.PackCrypto
import com.ridgetopwalker.evacup.core.pack.PackReader
import com.ridgetopwalker.evacup.core.pack.PackReaderOptions
import com.ridgetopwalker.evacup.core.pack.PackSource
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.io.File
import java.nio.file.Files

class PackIdentityTest {
    @Test
    fun preUpgradeLongBeachDirectoryWithoutSidecarRemainsReadable() {
        val packDir = Files.createTempDirectory("wa-7f4c2b8a91e0").toFile()
        try {
            copyLiveLongBeachPack(packDir)
            assertFalse(File(packDir, "pack-id.txt").exists())
            val reader = PackReader(
                fileSource(packDir),
                PackReaderOptions(verifySignature = PackCrypto.createEd25519Verifier(PackCrypto.loadBundledTrustedPackKeys())),
            )
            val manifest = reader.loadManifest()
            assertEquals("long-beach-wa", manifest.packId)
            assertEquals(2, manifest.schemaVersion)
            assertTrue(reader.verifyAllFiles().ok)
            assertTrue(
                PackIdentity.storedMatches(
                    areaId = "wa-7f4c2b8a91e0",
                    manifestPackId = manifest.packId,
                    sidecarPackId = null,
                ),
            )
            assertTrue(PackIdentity.matchesRequested(manifest.packId, "wa-7f4c2b8a91e0", "long-beach-wa"))
        } finally {
            packDir.deleteRecursively()
        }
    }

    @Test
    fun storedIdentityRejectsUnrelatedPackWithoutSidecar() {
        assertFalse(
            PackIdentity.storedMatches(
                areaId = "wa-7f4c2b8a91e0",
                manifestPackId = "or-other-pack",
                sidecarPackId = null,
            ),
        )
        assertFalse(
            PackIdentity.storedMatches(
                areaId = "or-aaaaaaaaaaaa",
                manifestPackId = "long-beach-wa",
                sidecarPackId = null,
            ),
        )
    }

    private fun copyLiveLongBeachPack(dest: File) {
        val root = "live-packs/long-beach-wa/"
        val manifestBytes = resource(root + "manifest.json")
        File(dest, "manifest.json").writeBytes(manifestBytes)
        val manifest = PackReader(object : PackSource {
            override fun getBytes(path: String) = if (path == "manifest.json") manifestBytes
            else throw java.io.FileNotFoundException(path)
        }).loadManifest()
        for (file in manifest.files) {
            val out = File(dest, file.path)
            out.parentFile?.mkdirs()
            out.writeBytes(resource(root + file.path))
        }
    }

    private fun resource(path: String): ByteArray =
        checkNotNull(javaClass.classLoader.getResourceAsStream(path)) { "Missing fixture $path" }.use { it.readBytes() }

    private fun fileSource(dir: File): PackSource = object : PackSource {
        override fun getBytes(path: String): ByteArray {
            val file = File(dir, path)
            if (!file.exists()) throw java.io.FileNotFoundException(path)
            return file.readBytes()
        }
    }
}
