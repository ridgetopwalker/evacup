/*
 * Copyright 2026 RidgetopWalker LLC
 * Licensed under the Apache License, Version 2.0.
 */
package com.ridgetopwalker.evacup.core

import com.ridgetopwalker.evacup.core.pack.PackCrypto
import com.ridgetopwalker.evacup.core.pack.PackReader
import com.ridgetopwalker.evacup.core.pack.PackReaderOptions
import com.ridgetopwalker.evacup.core.pack.PackSource
import com.ridgetopwalker.evacup.core.pack.RollbackStore
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class PackReaderRollbackTest {
    @Test
    fun v3SequenceFloorRejectsLegacyDowngrade() {
        val store = MemoryRollbackStore()
        store.acceptFloors("long-beach-wa", "2026-12-20T00:00:00Z", 4)
        val reader = PackReader(
            liveLongBeachSource(),
            PackReaderOptions(
                verifySignature = PackCrypto.createEd25519Verifier(PackCrypto.loadBundledTrustedPackKeys()),
                rollbackStore = store,
            ),
        )
        val error = assertThrows(IllegalStateException::class.java) { reader.loadManifest() }
        assertTrue(error.message!!.contains("rollback floor"))
        assertEquals(4L, store.getMinimumSequence("long-beach-wa"))
    }

    @Test
    fun stagingDoesNotCommitFloorsUntilCallerAcceptsThem() {
        val store = MemoryRollbackStore()
        val reader = PackReader(
            liveLongBeachSource(),
            PackReaderOptions(
                verifySignature = PackCrypto.createEd25519Verifier(PackCrypto.loadBundledTrustedPackKeys()),
                rollbackStore = store,
                commitRollbackFloors = false,
            ),
        )
        val manifest = reader.loadManifest()
        assertTrue(reader.verifyAllFiles().ok)
        assertNull(store.getMinimumBuiltAt(manifest.packId))
        assertNull(store.getMinimumSequence(manifest.packId))
        assertTrue(store.acceptFloors(manifest.packId, manifest.builtAt, null))
        assertEquals(manifest.builtAt, store.getMinimumBuiltAt(manifest.packId))
    }

    private fun liveLongBeachSource(): PackSource = object : PackSource {
        override fun getBytes(path: String): ByteArray =
            checkNotNull(javaClass.classLoader.getResourceAsStream("live-packs/long-beach-wa/$path")) {
                "Missing live pack fixture $path"
            }.use { it.readBytes() }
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
