/*
 * Copyright 2026 RidgetopWalker LLC
 * Licensed under the Apache License, Version 2.0.
 */
package com.ridgetopwalker.evacup.core

import com.ridgetopwalker.evacup.core.json.Json
import com.ridgetopwalker.evacup.core.json.JsonValue
import com.ridgetopwalker.evacup.core.pack.HybridVerifier
import com.ridgetopwalker.evacup.core.pack.MlDsa65Verifier
import com.ridgetopwalker.evacup.core.pack.PackCrypto
import com.ridgetopwalker.evacup.core.pack.PackReader
import com.ridgetopwalker.evacup.core.pack.PackReaderOptions
import com.ridgetopwalker.evacup.core.pack.PackSource
import com.ridgetopwalker.evacup.core.pack.TrustedAlgorithmKey
import com.ridgetopwalker.evacup.core.pack.TrustedHybridKey
import com.ridgetopwalker.evacup.core.trust.TrustVerifier
import org.bouncycastle.jce.provider.BouncyCastleProvider
import org.bouncycastle.pqc.jcajce.provider.BouncyCastlePQCProvider
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.io.File
import java.security.Security

class TrustVectorsTest {
    private fun fixturesDir(): File {
        val configured = System.getProperty("evacup.fixtures.dir")
        return if (configured != null) File(configured) else File("../../fixtures").canonicalFile
    }

    @Test
    fun longBeachV2ManifestStillVerifies() {
        val bytes = File(fixturesDir(), "../apps/android/core/src/test/resources/signed-packs/long-beach-wa-manifest.json")
            .takeIf { it.exists() }
            ?: File("src/test/resources/signed-packs/long-beach-wa-manifest.json")
        val manifestBytes = if (bytes.exists()) bytes.readBytes()
        else javaClass.classLoader.getResourceAsStream("signed-packs/long-beach-wa-manifest.json")!!.readBytes()
        val reader = PackReader(
            object : PackSource {
                override fun getBytes(path: String) = manifestBytes
            },
            PackReaderOptions(verifySignature = PackCrypto.createEd25519Verifier(PackCrypto.loadBundledTrustedPackKeys())),
        )
        assertEquals("long-beach-wa", reader.loadManifest().packId)
        assertEquals(2, reader.loadManifest().schemaVersion)
    }

    @Test
    fun packManifestV3VectorsMatchExpectedOutcomes() {
        Security.addProvider(BouncyCastleProvider())
        Security.addProvider(BouncyCastlePQCProvider())
        val file = File(fixturesDir(), "vectors/pack-manifest-v3.v1.json")
        val root = Json.parse(file.readText()) as JsonValue.Obj
        val trusted = root.obj("trustedKey")!!
        val key = TrustedHybridKey(
            trusted.str("keyId")!!,
            trusted.arr("keys")!!.items.map {
                val o = it as JsonValue.Obj
                TrustedAlgorithmKey(o.str("alg")!!, o.str("publicKey")!!)
            },
        )
        val mlDsa = MlDsa65Verifier { pk, payload, sig ->
            try {
                val params = org.bouncycastle.pqc.crypto.mldsa.MLDSAPublicKeyParameters(
                    org.bouncycastle.pqc.crypto.mldsa.MLDSAParameters.ml_dsa_65, pk,
                )
                val signer = org.bouncycastle.pqc.crypto.mldsa.MLDSASigner()
                signer.init(false, params)
                signer.update(payload, 0, payload.size)
                signer.verifySignature(sig)
            } catch (_: Exception) {
                false
            }
        }
        val hybrid = HybridVerifier.create(listOf(key), BouncyCastleProvider(), mlDsa)
        for (item in root.arr("cases")!!.items) {
            val c = item as JsonValue.Obj
            val input = c.obj("input")!!
            val expected = (c.obj("expected")!!["ok"] as JsonValue.Bool).value
            val manifestJson = Json.stringify(input["manifest"]!!)
            val minSeq = (input["minimumSequence"] as? JsonValue.Num)?.asLong
            val keyOverride = input.str("keyId")
            val used = if (keyOverride != null) HybridVerifier.create(
                listOf(TrustedHybridKey(keyOverride, key.keys)), BouncyCastleProvider(), mlDsa,
            ) else hybrid
            val reader = PackReader(
                object : PackSource {
                    override fun getBytes(path: String) = manifestJson.toByteArray(Charsets.UTF_8)
                },
                PackReaderOptions(verifyHybrid = used, minimumSequence = minSeq),
            )
            val ok = try {
                reader.loadManifest()
                true
            } catch (_: Exception) {
                false
            }
            assertEquals(expected, ok, c.str("id"))
        }
    }

    @Test
    fun trustVectorsMatchExpectedOutcomes() {
        Security.addProvider(BouncyCastleProvider())
        val mlDsa = MlDsa65Verifier { pk, payload, sig ->
            try {
                val params = org.bouncycastle.pqc.crypto.mldsa.MLDSAPublicKeyParameters(
                    org.bouncycastle.pqc.crypto.mldsa.MLDSAParameters.ml_dsa_65, pk,
                )
                val signer = org.bouncycastle.pqc.crypto.mldsa.MLDSASigner()
                signer.init(false, params)
                signer.update(payload, 0, payload.size)
                signer.verifySignature(sig)
            } catch (_: Exception) {
                false
            }
        }
        val file = File(fixturesDir(), "vectors/trust.v1.json")
        val root = Json.parse(file.readText()) as JsonValue.Obj
        val now = root.str("now")!!
        for (item in root.arr("cases")!!.items) {
            val c = item as JsonValue.Obj
            val expected = (c.obj("expected")!!["ok"] as JsonValue.Bool).value
            val verifier = TrustVerifier(BouncyCastleProvider(), mlDsa)
            val ok = verifier.evaluate(c.obj("input")!!, now)
            assertEquals(expected, ok, c.str("id"))
        }
        assertTrue(root.arr("cases")!!.items.isNotEmpty())
    }
}
