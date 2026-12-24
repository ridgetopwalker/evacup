/*
 * Copyright 2026 RidgetopWalker LLC
 * Licensed under the Apache License, Version 2.0.
 */
package com.ridgetopwalker.evacup.core.trust

import com.ridgetopwalker.evacup.core.pack.PackCrypto
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class RootPinTest {
    @Test
    fun missingPinFailsClosed() {
        val error = assertThrows(TrustException::class.java) { RootPin.requireConfigured(null) }
        assertEquals("root-unpinned", error.code)
        val empty = assertThrows(TrustException::class.java) { RootPin.requireConfigured("  ") }
        assertEquals("root-unpinned", empty.code)
    }

    @Test
    fun pinMustMatchRootBytes() {
        val bytes = """{"_type":"evacup-root"}""".toByteArray()
        val pin = PackCrypto.sha256Hex(bytes)
        RootPin.assertPinned(bytes, "sha256:$pin")
        val mismatch = assertThrows(TrustException::class.java) {
            RootPin.assertPinned(bytes, "0".repeat(64))
        }
        assertEquals("root-pin", mismatch.code)
    }

    @Test
    fun discoveryWalksThroughNinetyNineAndRejectsRootOneHundred() {
        val present = (1..99).associateWith { "root-$it".toByteArray() }
        val versions = RootPin.discoverVersions { version -> present[version] }
        assertEquals((1..99).toList(), versions)

        val truncated = assertThrows(TrustException::class.java) {
            RootPin.discoverVersions { version ->
                if (version <= 100) "root-$version".toByteArray() else null
            }
        }
        assertEquals("root-truncated", truncated.code)
        assertTrue(truncated.message!!.contains("99"))
    }
}
