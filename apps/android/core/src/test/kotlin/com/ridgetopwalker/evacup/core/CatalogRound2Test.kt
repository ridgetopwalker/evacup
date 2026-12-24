/*
 * Copyright 2026 RidgetopWalker LLC
 * Licensed under the Apache License, Version 2.0.
 */
package com.ridgetopwalker.evacup.core

import com.ridgetopwalker.evacup.core.json.Json
import com.ridgetopwalker.evacup.core.json.JsonValue
import com.ridgetopwalker.evacup.core.pack.HybridPackVerifier
import com.ridgetopwalker.evacup.core.pack.HybridVerifier
import com.ridgetopwalker.evacup.core.pack.MlDsa65Verifier
import com.ridgetopwalker.evacup.core.pack.PackCrypto
import com.ridgetopwalker.evacup.core.pack.PackDownloadStaging
import com.ridgetopwalker.evacup.core.pack.PackReader
import com.ridgetopwalker.evacup.core.pack.PackReaderOptions
import com.ridgetopwalker.evacup.core.pack.TrustedAlgorithmKey
import com.ridgetopwalker.evacup.core.pack.TrustedHybridKey
import com.ridgetopwalker.evacup.core.trust.TrustException
import com.ridgetopwalker.evacup.core.trust.TrustVerifier
import com.ridgetopwalker.evacup.core.trust.V3CatalogPolicy
import org.bouncycastle.jce.provider.BouncyCastleProvider
import org.bouncycastle.pqc.jcajce.provider.BouncyCastlePQCProvider
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.io.File
import java.nio.file.Files
import java.security.Security

class CatalogRound2Test {
    @Test
    fun offlineReloadSucceedsAfterCachedCatalogExpires() {
        val fixture = installedPack()
        try {
            val expiredNow = "2027-03-09T00:00:00Z"
            val online = assertThrows(TrustException::class.java) {
                fixture.trust.verifyCatalog(fixture.signedCatalog, fixture.root, expiredNow, null, allowExpired = false)
            }
            assertEquals("catalog-expired", online.code)
            fixture.trust.verifyCatalog(fixture.signedCatalog, fixture.root, expiredNow, null, allowExpired = true)
            reloadInstalled(fixture, fixture.signedCatalog, offline = true, now = expiredNow)
        } finally {
            fixture.packDir.deleteRecursively()
        }
    }

    @Test
    fun areaAReloadsOfflineAfterAreaBCatalogOverwrite() {
        val fixture = installedPack()
        try {
            reloadInstalled(fixture, fixture.catalogV1, offline = false, now = fixture.now)
            val omitted = assertThrows(TrustException::class.java) {
                reloadInstalled(fixture, fixture.catalogV2Omitted, offline = false, now = fixture.now)
            }
            assertEquals("catalog-pack", omitted.code)
            reloadInstalled(fixture, fixture.catalogV2Omitted, offline = true, now = fixture.now)

            val bumped = assertThrows(TrustException::class.java) {
                reloadInstalled(fixture, fixture.catalogV2Bumped, offline = false, now = fixture.now)
            }
            assertEquals("catalog-sequence", bumped.code)
            reloadInstalled(fixture, fixture.catalogV2Bumped, offline = true, now = fixture.now)
        } finally {
            fixture.packDir.deleteRecursively()
        }
    }

    @Test
    fun onlineDownloadRejectsOlderCatalogVersion() {
        val fixture = installedPack()
        try {
            val error = assertThrows(TrustException::class.java) {
                fixture.trust.verifyCatalog(
                    fixture.signedCatalog, fixture.root, fixture.now,
                    minimumVersion = V3CatalogPolicy.minimumVersion(offline = false, stored = 3),
                    allowExpired = false,
                )
            }
            assertEquals("catalog-rollback", error.code)
            fixture.trust.verifyCatalog(
                fixture.signedCatalog, fixture.root, fixture.now,
                minimumVersion = V3CatalogPolicy.minimumVersion(offline = false, stored = 2),
                allowExpired = false,
            )
            assertEquals(3L, V3CatalogPolicy.acceptVersion(2, 3))
            val rollback = assertThrows(TrustException::class.java) { V3CatalogPolicy.acceptVersion(3, 2) }
            assertEquals("catalog-rollback", rollback.code)
        } finally {
            fixture.packDir.deleteRecursively()
        }
    }

    private fun reloadInstalled(fixture: InstalledPack, catalog: JsonValue.Obj, offline: Boolean, now: String) {
        val reader = PackReader(
            PackDownloadStaging.fileSource(fixture.packDir),
            PackReaderOptions(verifyHybrid = fixture.hybrid),
        )
        val manifest = reader.loadManifest()
        assertTrue(reader.verifyAllFiles().ok)
        V3CatalogPolicy.authorize(
            fixture.trust, manifest, fixture.directory, fixture.revocations, fixture.root, catalog,
            File(fixture.packDir, "manifest.json").readBytes(),
            ZoneSet(emptyList()),
            listOf(SafePoint("safe-1", "assembly-area", LngLat(-124.05, 46.35), "src")),
            now,
            areaId = "vector-pack", lineage = null, offline = offline,
        )
    }

    private fun installedPack(): InstalledPack {
        Security.addProvider(BouncyCastleProvider())
        Security.addProvider(BouncyCastlePQCProvider())
        val trustVectors = Json.parse(File(fixturesDir(), "vectors/trust.v1.json").readText()) as JsonValue.Obj
        val cases = trustVectors.arr("cases")!!.items.map { it as JsonValue.Obj }
        val catalogCase = cases.first { it.str("id") == "catalog-valid" }
        val signedCatalog = catalogCase.obj("input")!!.obj("document")!!
        val root = catalogCase.obj("input")!!.obj("root")!!
        val revocations = cases.first { it.str("id") == "revocations-valid" }.obj("input")!!.obj("document")!!
        val packVectors = Json.parse(File(fixturesDir(), "vectors/pack-manifest-v3.v1.json").readText()) as JsonValue.Obj
        val trusted = packVectors.obj("trustedKey")!!
        val hybridKey = TrustedHybridKey(
            trusted.str("keyId")!!,
            trusted.arr("keys")!!.items.map {
                val o = it as JsonValue.Obj
                TrustedAlgorithmKey(o.str("alg")!!, o.str("publicKey")!!)
            },
        )
        val valid = packVectors.arr("cases")!!.items.map { it as JsonValue.Obj }
            .first { it.str("id") == "v3-hybrid-valid" }
        val manifestBytes = Json.stringify(valid.obj("input")!!.obj("manifest")!!).toByteArray(Charsets.UTF_8)
        val packDir = Files.createTempDirectory("evacup-v3-a").toFile()
        File(packDir, "manifest.json").writeBytes(manifestBytes)
        File(packDir, "safety-inventory.json").writeBytes("{}".toByteArray(Charsets.UTF_8))
        val directory = Json.parse(
            """
            {"publishers":[{
              "publisherId":"ridgetopwalker","status":"active","witnessRequired":false,
              "capabilities":["pack"],
              "keys":[{
                "keyId":"${hybridKey.keyId}",
                "notBefore":"2027-01-01T00:00:00Z","notAfter":"2027-12-31T00:00:00Z",
                "keys":[
                  {"alg":"Ed25519","publicKey":"${hybridKey.keys[0].publicKey}"},
                  {"alg":"ML-DSA-65","publicKey":"${hybridKey.keys[1].publicKey}"}
                ]
              }],
              "scopes":[{"type":"bbox","bounds":[-124.2,46.2,-123.4,46.8]}]
            }]}
            """.trimIndent(),
        ) as JsonValue.Obj
        val mlDsa = mlDsa()
        return InstalledPack(
            packDir = packDir,
            trust = TrustVerifier(BouncyCastleProvider(), mlDsa),
            hybrid = HybridVerifier.create(listOf(hybridKey), BouncyCastleProvider(), mlDsa),
            directory = directory,
            revocations = revocations,
            root = root,
            signedCatalog = signedCatalog,
            catalogV1 = catalog(manifestBytes, sequence = 4, includeAreaA = true),
            catalogV2Omitted = catalog(manifestBytes, sequence = 4, includeAreaA = false),
            catalogV2Bumped = catalog(manifestBytes, sequence = 9, includeAreaA = true),
            now = trustVectors.str("now")!!,
        )
    }

    private fun catalog(manifestBytes: ByteArray, sequence: Int, includeAreaA: Boolean): JsonValue.Obj {
        val areas = if (!includeAreaA) {
            """[{"areaId":"area-b","packId":"area-b","publisherId":"ridgetopwalker","sequence":1,
                "manifest":{"sha256":"${PackCrypto.sha256Hex(manifestBytes)}","bytes":${manifestBytes.size}}}]"""
        } else {
            """[{"areaId":"vector-pack","packId":"vector-pack","publisherId":"ridgetopwalker","sequence":$sequence,
                "manifest":{"sha256":"${PackCrypto.sha256Hex(manifestBytes)}","bytes":${manifestBytes.size}}}]"""
        }
        return Json.parse("""{"version":2,"areas":$areas}""") as JsonValue.Obj
    }

    private fun mlDsa() = MlDsa65Verifier { pk, payload, sig ->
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

    private fun fixturesDir(): File {
        val configured = System.getProperty("evacup.fixtures.dir")
        return if (configured != null) File(configured) else File("../../fixtures").canonicalFile
    }

    private data class InstalledPack(
        val packDir: File,
        val trust: TrustVerifier,
        val hybrid: HybridPackVerifier,
        val directory: JsonValue.Obj,
        val revocations: JsonValue.Obj,
        val root: JsonValue.Obj,
        val signedCatalog: JsonValue.Obj,
        val catalogV1: JsonValue.Obj,
        val catalogV2Omitted: JsonValue.Obj,
        val catalogV2Bumped: JsonValue.Obj,
        val now: String,
    )
}
