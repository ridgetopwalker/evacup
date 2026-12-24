/*
 * Copyright 2026 RidgetopWalker LLC
 * Licensed under the Apache License, Version 2.0.
 */
package com.ridgetopwalker.evacup.core

import com.ridgetopwalker.evacup.core.json.Json
import com.ridgetopwalker.evacup.core.json.JsonValue
import com.ridgetopwalker.evacup.core.pack.PackCrypto
import com.ridgetopwalker.evacup.core.pack.PackReader
import com.ridgetopwalker.evacup.core.pack.PackReaderOptions
import com.ridgetopwalker.evacup.core.pack.PackSignatureError
import com.ridgetopwalker.evacup.core.pack.PackSource
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

/**
 * Regression test for the "Pack manifest signature is invalid" failure on the
 * real Long Beach pack (Dec 20, 2026).
 *
 * Why this test exists: the published manifest signs each attribution credit's
 * `upstream` field as one text string. Android used to read `upstream` as a list,
 * silently dropped the text, and rebuilt different signed bytes, so a correctly
 * signed pack was rejected. The fixture is the exact manifest served at
 * https://app.evacup.app/packs/long-beach-wa/manifest.json (built 2026-12-20),
 * and it is checked against the production key bundled in trusted-pack-keys.json.
 */
class SignedUpstreamManifestTest {
    private val fixturePath = "signed-packs/long-beach-wa-manifest.json"

    private fun fixtureBytes(): ByteArray =
        checkNotNull(javaClass.classLoader.getResourceAsStream(fixturePath)) {
            "Missing test fixture " + fixturePath
        }.use { it.readBytes() }

    private fun readerFor(bytes: ByteArray): PackReader {
        val verifier = PackCrypto.createEd25519Verifier(PackCrypto.loadBundledTrustedPackKeys())
        return PackReader(
            object : PackSource {
                override fun getBytes(path: String): ByteArray = bytes
            },
            PackReaderOptions(verifySignature = verifier),
        )
    }

    @Test
    fun fixtureCarriesStringUpstreamCreditsSignedByProductionKey() {
        val root = Json.parse(String(fixtureBytes(), Charsets.UTF_8)) as JsonValue.Obj
        val credits = root.arr("attribution")!!.items.map { it as JsonValue.Obj }
        // Guard the fixture itself: it must contain text upstream values, or this
        // test would stop covering the bug.
        assertTrue(credits.any { it["upstream"] is JsonValue.Str })
        assertTrue(credits.none { it["upstream"] is JsonValue.Arr })
        assertEquals("evacup-pack-b77d1125a099", root.obj("signature")!!.str("keyId"))
    }

    @Test
    fun verifiesPublishedLongBeachManifestWithStringUpstream() {
        val manifest = readerFor(fixtureBytes()).loadManifest()
        assertEquals("long-beach-wa", manifest.packId)
        // Every text upstream value must survive parsing, because each one is
        // part of the bytes the signature covers.
        val root = Json.parse(String(fixtureBytes(), Charsets.UTF_8)) as JsonValue.Obj
        val expected = root.arr("attribution")!!.items.map { (it as JsonValue.Obj).str("upstream") }
        assertEquals(expected, manifest.attribution!!.map { it.upstream })
    }

    @Test
    fun rejectsTamperedUpstreamText() {
        val text = String(fixtureBytes(), Charsets.UTF_8)
        val root = Json.parse(text) as JsonValue.Obj
        val original = root.arr("attribution")!!.items
            .mapNotNull { (it as JsonValue.Obj).str("upstream") }
            .first()
        // Change one signed upstream string; the signature must then fail.
        val tampered = text.replace("\"upstream\":\"" + original + "\"", "\"upstream\":\"" + original + " (edited)\"")
        assertTrue(tampered != text)
        assertThrows(PackSignatureError::class.java) {
            readerFor(tampered.toByteArray(Charsets.UTF_8)).loadManifest()
        }
    }
}
