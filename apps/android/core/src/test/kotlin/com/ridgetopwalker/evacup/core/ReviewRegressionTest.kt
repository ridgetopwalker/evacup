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
import com.ridgetopwalker.evacup.core.pack.PackSource
import com.ridgetopwalker.evacup.core.pack.TrustedAlgorithmKey
import com.ridgetopwalker.evacup.core.pack.TrustedHybridKey
import com.ridgetopwalker.evacup.core.trust.TrustException
import com.ridgetopwalker.evacup.core.trust.TrustVerifier
import org.bouncycastle.jce.provider.BouncyCastleProvider
import org.bouncycastle.pqc.jcajce.provider.BouncyCastlePQCProvider
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.io.File
import java.security.KeyPairGenerator
import java.security.Security
import java.security.Signature
import java.util.Base64

class ReviewRegressionTest {
    @Test
    fun missingMlDsaFailsOnlyThatHybridKey() {
        Security.addProvider(BouncyCastleProvider())
        Security.addProvider(BouncyCastlePQCProvider())
        val vector = Json.parse(File(fixturesDir(), "vectors/pack-manifest-v3.v1.json").readText()) as JsonValue.Obj
        val trusted = vector.obj("trustedKey")!!
        val hybridKey = TrustedHybridKey(
            trusted.str("keyId")!!,
            trusted.arr("keys")!!.items.map {
                val o = it as JsonValue.Obj
                TrustedAlgorithmKey(o.str("alg")!!, o.str("publicKey")!!)
            },
        )
        val valid = vector.arr("cases")!!.items.map { it as JsonValue.Obj }.first { it.str("id") == "v3-hybrid-valid" }
        val manifestJson = Json.stringify(valid.obj("input")!!.obj("manifest")!!)
        val manifest = PackReader(object : PackSource {
            override fun getBytes(path: String) = manifestJson.toByteArray(Charsets.UTF_8)
        }).loadManifest()
        val payload = PackCrypto.packSignaturePayload(manifest)
        val keys = KeyPairGenerator.getInstance("Ed25519").generateKeyPair()
        val signer = Signature.getInstance("Ed25519")
        signer.initSign(keys.private)
        signer.update(payload)
        val extra = PackMultiSignature(
            "Ed25519",
            "ed-only",
            Base64.getEncoder().encodeToString(signer.sign()),
        )
        val edOnly = TrustedHybridKey(
            "ed-only",
            listOf(TrustedAlgorithmKey("Ed25519", Base64.getEncoder().encodeToString(keys.public.encoded))),
        )
        val signatures = (manifest.signatures ?: emptyList()) + extra
        assertTrue(
            HybridVerifier.verifySignatures(
                listOf(hybridKey, edOnly), payload, signatures, BouncyCastleProvider(), mlDsa = null,
            ),
        )
        assertFalse(
            HybridVerifier.verifySignatures(
                listOf(hybridKey), payload, manifest.signatures ?: emptyList(), BouncyCastleProvider(), mlDsa = null,
            ),
        )
    }

    @Test
    fun catalogBindingsRejectMismatchedDirectoryBytes() {
        val directory = "directory-bytes".toByteArray()
        val revocations = "revocation-bytes".toByteArray()
        val catalog = Json.obj(
            "directory" to Json.obj(
                "version" to Json.num(1),
                "sha256" to Json.str(PackCrypto.sha256Hex(directory)),
                "bytes" to Json.num(directory.size),
            ),
            "revocations" to Json.obj(
                "version" to Json.num(2),
                "sha256" to Json.str(PackCrypto.sha256Hex(revocations)),
                "bytes" to Json.num(revocations.size),
            ),
        )
        val verifier = trustVerifier()
        verifier.assertCatalogBindings(catalog, directory, 1, revocations, 2)
        val error = assertThrows(TrustException::class.java) {
            verifier.assertCatalogBindings(catalog, "tampered".toByteArray(), 1, revocations, 2)
        }
        assertEquals("catalog-directory", error.code)
        val versionError = assertThrows(TrustException::class.java) {
            verifier.assertCatalogBindings(catalog, directory, 9, revocations, 2)
        }
        assertEquals("catalog-directory", versionError.code)
    }

    @Test
    fun catalogManifestBindingRejectsMismatchedBytes() {
        val manifest = "manifest-bytes".toByteArray()
        val area = Json.obj(
            "manifest" to Json.obj(
                "sha256" to Json.str(PackCrypto.sha256Hex(manifest)),
                "bytes" to Json.num(manifest.size),
            ),
        )
        val verifier = trustVerifier()
        verifier.assertCatalogManifest(area, manifest)
        val error = assertThrows(TrustException::class.java) {
            verifier.assertCatalogManifest(area, "other".toByteArray())
        }
        assertEquals("catalog-manifest", error.code)
    }

    @Test
    fun overlayForwardsFipsAndRejectsDuplicatePointIds() {
        val overlay = overlayValid()
        val verifier = trustVerifier()
        val now = trustNow()
        verifier.verifyOverlay(overlay, now)

        val fipsScope = Json.obj(
            "type" to Json.str("fips"),
            "codes" to Json.arr(listOf(Json.str("53049"))),
        )
        val publisher = overlay.obj("directory")!!.arr("publishers")!!.items[0] as JsonValue.Obj
        (publisher.arr("scopes")!!.items as MutableList<JsonValue>).add(fipsScope)
        val missingFips = assertThrows(TrustException::class.java) { verifier.verifyOverlay(overlay, now) }
        assertEquals("out-of-scope", missingFips.code)
        overlay.fields["fips"] = Json.arr(listOf(Json.str("53049")))
        verifier.verifyOverlay(overlay, now)

        overlay.fields["basePoints"] = Json.arr(
            listOf(
                Json.obj(
                    "id" to Json.str("safe-1"),
                    "coordinates" to Json.arr(listOf(Json.num(-124.05), Json.num(46.35))),
                ),
                Json.obj(
                    "id" to Json.str("safe-1"),
                    "coordinates" to Json.arr(listOf(Json.num(-124.05), Json.num(46.35))),
                ),
            ),
        )
        val duplicate = assertThrows(TrustException::class.java) { verifier.verifyOverlay(overlay, now) }
        assertEquals("overlay-invalid", duplicate.code)
    }

    @Test
    fun revokedChecksEveryMatchingKeyId() {
        val overlay = overlayValid()
        val revocations = overlay.obj("revocations")!!
        revocations.fields["revoked"] = Json.arr(
            listOf(
                Json.obj(
                    "keyId" to Json.str("pcem-2027-a"),
                    "revokedAt" to Json.str("2027-04-01T00:00:00Z"),
                    "reason" to Json.str("later"),
                    "invalidatesSignedAfter" to Json.str("2028-01-01T00:00:00Z"),
                ),
                Json.obj(
                    "keyId" to Json.str("pcem-2027-a"),
                    "revokedAt" to Json.str("2027-02-01T00:00:00Z"),
                    "reason" to Json.str("now"),
                ),
            ),
        )
        val error = assertThrows(TrustException::class.java) { trustVerifier().verifyOverlay(overlay, trustNow()) }
        assertEquals("overlay-revoked", error.code)
    }

    private fun overlayValid(): JsonValue.Obj {
        val root = Json.parse(File(fixturesDir(), "vectors/trust.v1.json").readText()) as JsonValue.Obj
        val entry = root.arr("cases")!!.items.map { it as JsonValue.Obj }.first { it.str("id") == "overlay-valid" }
        return Json.parse(Json.stringify(entry.obj("input")!!)) as JsonValue.Obj
    }

    private fun trustNow(): String {
        val root = Json.parse(File(fixturesDir(), "vectors/trust.v1.json").readText()) as JsonValue.Obj
        return root.str("now")!!
    }

    private fun trustVerifier(): TrustVerifier {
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
        return TrustVerifier(BouncyCastleProvider(), mlDsa)
    }

    private fun fixturesDir(): File {
        val configured = System.getProperty("evacup.fixtures.dir")
        return if (configured != null) File(configured) else File("../../fixtures").canonicalFile
    }
}
