/*
 * Copyright 2026 RidgetopWalker LLC
 * Licensed under the Apache License, Version 2.0.
 */
package com.ridgetopwalker.evacup.core.pack

import com.ridgetopwalker.evacup.core.AreaGeometry
import com.ridgetopwalker.evacup.core.BBox
import com.ridgetopwalker.evacup.core.HazardZone
import com.ridgetopwalker.evacup.core.LngLat
import com.ridgetopwalker.evacup.core.PackAttributionEntry
import com.ridgetopwalker.evacup.core.PackDatasetSource
import com.ridgetopwalker.evacup.core.PackFile
import com.ridgetopwalker.evacup.core.PackFileError
import com.ridgetopwalker.evacup.core.PackLicenseMetadata
import com.ridgetopwalker.evacup.core.PackBuildProvenance
import com.ridgetopwalker.evacup.core.PackManifest
import com.ridgetopwalker.evacup.core.PackMultiSignature
import com.ridgetopwalker.evacup.core.PackSignature
import com.ridgetopwalker.evacup.core.PackSourceInput
import com.ridgetopwalker.evacup.core.PackVerificationResult
import com.ridgetopwalker.evacup.core.RoutingEdge
import com.ridgetopwalker.evacup.core.RoutingGraph
import com.ridgetopwalker.evacup.core.RoutingNode
import com.ridgetopwalker.evacup.core.SafePoint
import com.ridgetopwalker.evacup.core.TrustedPackKey
import com.ridgetopwalker.evacup.core.Validation
import com.ridgetopwalker.evacup.core.ZoneSet
import com.ridgetopwalker.evacup.core.cap.CapParser
import com.ridgetopwalker.evacup.core.json.Json
import com.ridgetopwalker.evacup.core.json.JsonValue
import java.io.FileNotFoundException
import java.nio.ByteBuffer
import java.nio.charset.CodingErrorAction
import java.security.KeyFactory
import java.security.MessageDigest
import java.security.PublicKey
import java.security.Signature
import java.security.spec.X509EncodedKeySpec
import java.util.Base64

/** Abstract byte source for a pack (disk folder, Android internal storage, HTTP, or test memory map). */
interface PackSource {
    fun getBytes(path: String): ByteArray
}

/**
 * Persists the newest verified build timestamp and schemaVersion 3 sequence per
 * packId so an attacker or broken cache cannot roll the device back to an older,
 * superseded pack. Sequence reads and writes are required: a silent no-op would
 * let a v3 pack be replaced by a later legacy download.
 */
interface RollbackStore {
    fun getMinimumBuiltAt(packId: String): String?
    fun setMinimumBuiltAt(packId: String, builtAt: String)
    fun getMinimumSequence(packId: String): Long?
    fun setMinimumSequence(packId: String, sequence: Long)
    /** Compare and advance builtAt and sequence together. Failure leaves both floors unchanged. */
    fun acceptFloors(packId: String, builtAt: String, sequence: Long?): Boolean
}

/** Functional interface for verifying a manifest's Ed25519 signature. */
fun interface PackSignatureVerifier {
    fun verify(payload: ByteArray, signature: PackSignature): Boolean
}

class PackSignatureError(val reason: String) : Exception(
    if (reason == "unsigned") "Pack manifest is unsigned" else "Pack manifest signature is invalid"
)

fun interface HybridPackVerifier {
    fun verify(payload: ByteArray, manifest: PackManifest): Boolean
}

data class PackReaderOptions(
    val minimumBuiltAt: String? = null,
    val minimumSequence: Long? = null,
    val now: String? = null,
    val verifySignature: PackSignatureVerifier? = null,
    val verifyHybrid: HybridPackVerifier? = null,
    val allowUnsigned: Boolean = false,
    val rollbackStore: RollbackStore? = null,
    /**
     * Staging verification reads the live floors so a downgrade is rejected, but
     * must not write them. Floors advance only after signature, hash, expiry,
     * publisher authorization, revocation, geographic scope, and trust-cache
     * checks all pass.
     */
    val commitRollbackFloors: Boolean = true,
    /**
     * Extra floor keys besides [PackManifest.packId], typically the catalog
     * areaId and a legacy lineage slug.
     */
    val rollbackIds: List<String> = emptyList(),
)

/**
 * Signed offline pack loader and cryptographic verifier.
 *
 * Trust chain (fail-closed at every step):
 * 1. Legacy v1/v2 manifests verify with the bundled Ed25519 public key.
 *    SchemaVersion 3 requires the publisher hybrid verifier (Ed25519 + ML-DSA-65
 *    for every algorithm listed on the signing key). An Ed25519-only verifier
 *    rejects schemaVersion 3.
 * 2. Rollback floor (minimumBuiltAt + sequence + RollbackStore) blocks downgrade
 *    attacks, including a v3-to-legacy replacement after a sequence floor exists.
 * 3. Every data file (zones.json, safe-points.json, graph.json, etc.) is checked
 *    for exact byte length and whole-file SHA-256 hash before parsing JSON.
 */
object PackCrypto {
    private val base64Ed25519Regex = Regex("""^[A-Za-z\d+/]{86}==$""")

    fun loadBundledTrustedPackKeys(): List<TrustedPackKey> {
        val stream = PackCrypto::class.java.classLoader.getResourceAsStream("trusted-pack-keys.json")
            ?: throw IllegalStateException("Bundled trusted-pack-keys.json resource is missing")
        val text = stream.bufferedReader(Charsets.UTF_8).use { it.readText() }
        val arr = Json.parse(text) as JsonValue.Arr
        return arr.items.map { item ->
            val o = item as JsonValue.Obj
            val key = TrustedPackKey(
                keyId = o.str("keyId") ?: throw IllegalArgumentException("Missing keyId"),
                algorithm = o.str("algorithm") ?: throw IllegalArgumentException("Missing algorithm"),
                publicKeySpkiBase64 = o.str("publicKeySpkiBase64") ?: throw IllegalArgumentException("Missing publicKeySpkiBase64"),
                createdAt = o.str("createdAt") ?: throw IllegalArgumentException("Missing createdAt"),
                purpose = o.str("purpose") ?: throw IllegalArgumentException("Missing purpose"),
            )
            require(key.algorithm == "Ed25519" && Validation.isTimestamp(key.createdAt)) {
                "Invalid trusted pack key entry"
            }
            key
        }
    }

    /**
     * Produces the exact canonical UTF-8 JSON bytes signed by the pack builder.
     * Field ordering matches @evacup/core/src/pack/index.ts packSignaturePayload().
     */
    fun packSignaturePayload(manifest: PackManifest): ByteArray {
        val v2 = manifest.schemaVersion >= 2
        val v3 = manifest.schemaVersion == 3
        fun licPairs(m: PackLicenseMetadata): Array<Pair<String, JsonValue?>> = arrayOf(
            "licenseUrl" to m.licenseUrl?.let { Json.str(it) },
            "offer" to m.offer?.let { Json.str(it) },
            "databaseType" to m.databaseType?.let { Json.str(it) },
            "disclaimer" to m.disclaimer?.let { Json.str(it) },
            "disclaimerKey" to m.disclaimerKey?.let { Json.str(it) },
            "assemblyLimitsKey" to m.assemblyLimitsKey?.let { Json.str(it) },
            "assemblyLimitsKeys" to m.assemblyLimitsKeys?.let { list -> Json.arr(list.map { Json.str(it) }) },
        )

        val sourcesJson = Json.arr(manifest.sources.map { s ->
            val pairs = mutableListOf<Pair<String, JsonValue?>>(
                "id" to Json.str(s.id),
                "dataset" to Json.str(s.dataset),
                "version" to Json.str(s.version),
                "license" to Json.str(s.license),
                "attribution" to Json.str(s.attribution),
                "retrievedAt" to if (v2) s.retrievedAt?.let { Json.str(it) } else null,
            )
            if (v2) {
                pairs.addAll(licPairs(s.licenseMeta))
                pairs.add("disclaimerSet" to s.disclaimerSet?.let { Json.str(it) })
                pairs.add("attributionKey" to s.attributionKey?.let { Json.str(it) })
                pairs.add("zoneSemantics" to s.zoneSemantics?.let { Json.str(it) })
                pairs.add("zoneSemanticsKey" to s.zoneSemanticsKey?.let { Json.str(it) })
            }
            val inp = if (v2) s.input else null
            pairs.add(
                "input" to inp?.let {
                    Json.obj(
                        "inputPath" to Json.str(it.inputPath),
                        "pinnedUrl" to it.pinnedUrl?.let { u -> Json.str(u) },
                        "archivePath" to it.archivePath?.let { a -> Json.str(a) },
                        "sha256" to Json.str(it.sha256),
                        "bytes" to Json.num(it.bytes),
                        "archiveSha256" to it.archiveSha256?.let { h -> Json.str(h) },
                        "archiveBytes" to it.archiveBytes?.let { b -> Json.num(b) },
                    )
                }
            )
            Json.obj(*pairs.toTypedArray())
        })

        val filesJson = Json.arr(manifest.files.map { f ->
            val pairs = mutableListOf<Pair<String, JsonValue?>>(
                "path" to Json.str(f.path),
                "sha256" to Json.str(f.sha256),
                "bytes" to Json.num(f.bytes),
                "class" to if (v2) f.fileClass?.let { Json.str(it) } else null,
            )
            if (v2) {
                pairs.add("sourceId" to f.sourceId?.let { Json.str(it) })
                pairs.add("license" to f.licenseMeta.license?.let { Json.str(it) })
                pairs.add("attribution" to f.licenseMeta.attribution?.let { Json.str(it) })
                pairs.addAll(licPairs(f.licenseMeta))
                pairs.add("landcoverDetected" to f.landcoverDetected?.let { Json.bool(it) })
            }
            Json.obj(*pairs.toTypedArray())
        })

        val rootPairs = mutableListOf<Pair<String, JsonValue?>>()
        if (v3) {
            rootPairs.add("_type" to Json.str(manifest.type ?: "evacup-pack-manifest"))
            rootPairs.add("specVersion" to Json.num(manifest.specVersion ?: 1))
        }
        rootPairs.addAll(
            listOf(
                "schemaVersion" to Json.num(manifest.schemaVersion),
                "packId" to Json.str(manifest.packId),
                "region" to Json.str(manifest.region),
                "builtAt" to Json.str(manifest.builtAt),
            ),
        )
        if (v3) {
            rootPairs.add("publisherId" to manifest.publisherId?.let { Json.str(it) })
            rootPairs.add("sequence" to manifest.sequence?.let { Json.num(it) })
            rootPairs.add("publishedAt" to manifest.publishedAt?.let { Json.str(it) })
            rootPairs.add("expires" to manifest.expires?.let { Json.str(it) })
        }
        rootPairs.add("sources" to sourcesJson)
        rootPairs.add("files" to filesJson)
        rootPairs.add("safetyInventory" to if (v2) manifest.safetyInventory?.let { Json.str(it) } else null)
        rootPairs.add("areaNames" to if (v2) manifest.areaNames?.let { Json.str(it) } else null)
        if (v2) {
            rootPairs.add("packVersion" to manifest.packVersion?.let { Json.str(it) })
            rootPairs.add("bounds" to manifest.bounds?.let { b ->
                Json.arr(listOf(Json.num(b.west), Json.num(b.south), Json.num(b.east), Json.num(b.north)))
            })
            rootPairs.add("distribution" to manifest.distribution?.let { Json.str(it) })
            rootPairs.add("license" to manifest.license?.let { Json.str(it) })
            rootPairs.add("attribution" to manifest.attribution?.let { list ->
                Json.arr(list.map { a ->
                    val aPairs = mutableListOf<Pair<String, JsonValue?>>(
                        "id" to Json.str(a.id),
                        "files" to Json.arr(a.files.map { Json.str(it) }),
                        "license" to Json.str(a.license),
                        "attribution" to Json.str(a.attribution),
                    )
                    aPairs.addAll(licPairs(a.licenseMeta))
                    aPairs.add("upstream" to a.upstream?.let { Json.str(it) })
                    aPairs.add("landcoverDetected" to a.landcoverDetected?.let { Json.bool(it) })
                    Json.obj(*aPairs.toTypedArray())
                })
            })
        }
        if (v3) {
            rootPairs.add("buildProvenance" to manifest.buildProvenance?.let { provenance ->
                Json.obj(
                    "builderVersion" to Json.str(provenance.builderVersion),
                    "reproducible" to Json.bool(provenance.reproducible),
                    "transparencyLogIndex" to provenance.transparencyLogIndex?.let { Json.num(it) },
                )
            })
            rootPairs.add("signatures" to Json.arr((manifest.signatures ?: emptyList()).map { signature ->
                Json.obj(
                    "alg" to Json.str(signature.alg),
                    "keyId" to Json.str(signature.keyId),
                )
            }))
        } else {
            rootPairs.add(
                "signature" to Json.obj(
                    "algorithm" to Json.str(manifest.signature.algorithm),
                    "keyId" to Json.str(manifest.signature.keyId),
                )
            )
        }
        return Json.stringify(Json.obj(*rootPairs.toTypedArray())).toByteArray(Charsets.UTF_8)
    }

    /**
     * Creates an Ed25519 signature verifier backed by JDK 17+ / Android API 33+ JCA
     * (or any registered JCA provider such as BouncyCastle on Android API 26-32).
     */
    /**
     * Same verifier, bound to a specific provider instance. Android ships a cut-down
     * BouncyCastle registered under the name "BC" that has no Ed25519, so looking the
     * provider up by name can reach that stripped copy instead of the bundled library.
     */
    fun createEd25519Verifier(trustedKeys: List<TrustedPackKey>, provider: java.security.Provider): PackSignatureVerifier {
        val keyFactory = KeyFactory.getInstance("Ed25519", provider)
        val keyMap = HashMap<String, PublicKey>()
        for (entry in trustedKeys) {
            if (entry.algorithm != "Ed25519") continue
            val spkiBytes = Base64.getDecoder().decode(entry.publicKeySpkiBase64)
            keyMap[entry.keyId] = keyFactory.generatePublic(X509EncodedKeySpec(spkiBytes))
        }
        return PackSignatureVerifier { payload, signature ->
            val key = keyMap[signature.keyId] ?: return@PackSignatureVerifier false
            if (signature.algorithm != "Ed25519" || !base64Ed25519Regex.matches(signature.value)) {
                return@PackSignatureVerifier false
            }
            try {
                val sigBytes = Base64.getDecoder().decode(signature.value)
                if (sigBytes.size != 64) return@PackSignatureVerifier false
                val verifier = Signature.getInstance("Ed25519", provider)
                verifier.initVerify(key)
                verifier.update(payload)
                verifier.verify(sigBytes)
            } catch (e: Exception) {
                false
            }
        }
    }

    fun createEd25519Verifier(trustedKeys: List<TrustedPackKey>, providerName: String? = null): PackSignatureVerifier {
        val keyFactory = if (providerName != null) {
            KeyFactory.getInstance("Ed25519", providerName)
        } else {
            KeyFactory.getInstance("Ed25519")
        }
        val keyMap = HashMap<String, PublicKey>()
        for (entry in trustedKeys) {
            if (entry.algorithm != "Ed25519") continue
            val spkiBytes = Base64.getDecoder().decode(entry.publicKeySpkiBase64)
            keyMap[entry.keyId] = keyFactory.generatePublic(X509EncodedKeySpec(spkiBytes))
        }
        return PackSignatureVerifier { payload, signature ->
            val key = keyMap[signature.keyId] ?: return@PackSignatureVerifier false
            if (signature.algorithm != "Ed25519" || !base64Ed25519Regex.matches(signature.value)) {
                return@PackSignatureVerifier false
            }
            try {
                val sigBytes = Base64.getDecoder().decode(signature.value)
                if (sigBytes.size != 64) return@PackSignatureVerifier false
                val verifier = if (providerName != null) {
                    Signature.getInstance("Ed25519", providerName)
                } else {
                    Signature.getInstance("Ed25519")
                }
                verifier.initVerify(key)
                verifier.update(payload)
                verifier.verify(sigBytes)
            } catch (_: Exception) {
                false
            }
        }
    }

    fun sha256Hex(bytes: ByteArray): String {
        val digest = MessageDigest.getInstance("SHA-256").digest(bytes)
        val sb = StringBuilder(64)
        for (b in digest) {
            sb.append(((b.toInt() ushr 4) and 0xF).toString(16))
            sb.append((b.toInt() and 0xF).toString(16))
        }
        return sb.toString()
    }
}

class PackReader(
    private val source: PackSource,
    private val options: PackReaderOptions = PackReaderOptions(),
) {
    companion object {
        private val digestRegex = Regex("""^[a-f0-9]{64}$""", RegexOption.IGNORE_CASE)
        private val safeSegmentRegex = Regex("""^[a-zA-Z\d_](?:[a-zA-Z\d._@ -]*[a-zA-Z\d._@-])?$""")
        private val hazards = setOf("tsunami", "earthquake", "tornado", "flood", "hurricane", "volcano")
        private val edgeModes = setOf("walk", "drive")
        private val edgeFlags = setOf("bridge", "closed", "unpaved", "water")
    }

    private var cachedManifest: PackManifest? = null
    private var signatureFailure: PackSignatureError? = null

    init {
        if (options.minimumBuiltAt != null && !Validation.isTimestamp(options.minimumBuiltAt)) {
            throw IllegalArgumentException("Invalid minimum pack build timestamp")
        }
    }

    private fun safePath(path: String?): Boolean =
        path != null && path.isNotEmpty() && path.split("/").all { safeSegmentRegex.matches(it) }

    private fun decodeStrictUtf8(bytes: ByteArray): String {
        val decoder = Charsets.UTF_8.newDecoder()
            .onMalformedInput(CodingErrorAction.REPORT)
            .onUnmappableCharacter(CodingErrorAction.REPORT)
        return decoder.decode(ByteBuffer.wrap(bytes)).toString()
    }

    private fun parseLicenseMeta(obj: JsonValue.Obj): PackLicenseMetadata = PackLicenseMetadata(
        license = obj.str("license"),
        attribution = obj.str("attribution"),
        licenseUrl = obj.str("licenseUrl"),
        offer = obj.str("offer"),
        databaseType = obj.str("databaseType"),
        disclaimer = obj.str("disclaimer"),
        disclaimerKey = obj.str("disclaimerKey"),
        assemblyLimitsKey = obj.str("assemblyLimitsKey"),
        assemblyLimitsKeys = obj.arr("assemblyLimitsKeys")?.items?.map { (it as JsonValue.Str).value },
    )

    private fun parseManifestJson(bytes: ByteArray): PackManifest {
        val root = Json.parse(decodeStrictUtf8(bytes)) as? JsonValue.Obj
            ?: throw IllegalArgumentException("Invalid pack manifest")
        val schemaVersion = (root["schemaVersion"] as? JsonValue.Num)?.asInt
            ?: throw IllegalArgumentException("Invalid pack manifest")
        if (schemaVersion != 1 && schemaVersion != 2 && schemaVersion != 3) {
            throw IllegalArgumentException("Unsupported schemaVersion")
        }
        val packId = root.str("packId")?.takeIf { it.isNotBlank() } ?: throw IllegalArgumentException("Missing packId")
        val region = root.str("region")?.takeIf { it.isNotBlank() } ?: throw IllegalArgumentException("Missing region")
        val builtAt = root.str("builtAt")?.takeIf { Validation.isTimestamp(it) }
            ?: throw IllegalArgumentException("Invalid builtAt")

        val sourcesArr = root.arr("sources") ?: throw IllegalArgumentException("Missing sources")
        val sources = sourcesArr.items.map { item ->
            val s = item as? JsonValue.Obj ?: throw IllegalArgumentException("Invalid source entry")
            val inpObj = s.obj("input")
            PackDatasetSource(
                id = s.str("id")?.takeIf { it.isNotBlank() } ?: throw IllegalArgumentException("Missing source id"),
                dataset = s.str("dataset")?.takeIf { it.isNotBlank() } ?: throw IllegalArgumentException("Missing dataset"),
                version = s.str("version")?.takeIf { it.isNotBlank() } ?: throw IllegalArgumentException("Missing version"),
                license = s.str("license")?.takeIf { it.isNotBlank() } ?: throw IllegalArgumentException("Missing license"),
                attribution = s.str("attribution")?.takeIf { it.isNotBlank() } ?: throw IllegalArgumentException("Missing attribution"),
                retrievedAt = s.str("retrievedAt"),
                licenseMeta = parseLicenseMeta(s),
                disclaimerSet = s.str("disclaimerSet"),
                attributionKey = s.str("attributionKey"),
                zoneSemantics = s.str("zoneSemantics"),
                zoneSemanticsKey = s.str("zoneSemanticsKey"),
                input = inpObj?.let {
                    PackSourceInput(
                        inputPath = it.str("inputPath") ?: throw IllegalArgumentException("Missing inputPath"),
                        pinnedUrl = it.str("pinnedUrl"),
                        archivePath = it.str("archivePath"),
                        sha256 = it.str("sha256") ?: throw IllegalArgumentException("Missing input sha256"),
                        bytes = (it["bytes"] as? JsonValue.Num)?.asLong ?: throw IllegalArgumentException("Missing input bytes"),
                        archiveSha256 = it.str("archiveSha256"),
                        archiveBytes = (it["archiveBytes"] as? JsonValue.Num)?.asLong,
                    )
                },
            )
        }
        if (sources.map { it.id }.toSet().size != sources.size) throw IllegalArgumentException("Duplicate source IDs")

        val filesArr = root.arr("files") ?: throw IllegalArgumentException("Missing files")
        val files = filesArr.items.map { item ->
            val f = item as? JsonValue.Obj ?: throw IllegalArgumentException("Invalid file entry")
            val path = f.str("path")
            val sha = f.str("sha256")
            val fileBytes = (f["bytes"] as? JsonValue.Num)?.asLong
            if (!safePath(path) || path == "manifest.json" || sha == null || !digestRegex.matches(sha) || fileBytes == null || fileBytes < 0L) {
                throw IllegalArgumentException("Invalid pack file entry: " + path)
            }
            PackFile(
                path = path!!,
                sha256 = sha,
                bytes = fileBytes,
                fileClass = f.str("class"),
                sourceId = f.str("sourceId"),
                licenseMeta = parseLicenseMeta(f),
                landcoverDetected = f.bool("landcoverDetected"),
            )
        }
        if (files.map { it.path }.toSet().size != files.size) throw IllegalArgumentException("Duplicate pack file paths")

        val signatures = root.arr("signatures")?.items?.map { item ->
            val s = item as? JsonValue.Obj ?: throw IllegalArgumentException("Invalid signatures entry")
            val alg = s.str("alg")
            val keyId = s.str("keyId")
            val value = s.str("value")
            if ((alg != "Ed25519" && alg != "ML-DSA-65") || keyId.isNullOrBlank() || value == null) {
                throw IllegalArgumentException("Invalid pack signature metadata")
            }
            PackMultiSignature(alg, keyId, value)
        }
        val sigObj = root.obj("signature")
        val synthesized = signatures?.firstOrNull { it.alg == "Ed25519" }?.let {
            PackSignature("Ed25519", it.keyId, it.value)
        }
        val sigAlg = sigObj?.str("algorithm") ?: synthesized?.algorithm
        val sigKey = sigObj?.str("keyId") ?: synthesized?.keyId
        val sigVal = sigObj?.str("value") ?: synthesized?.value
        if (schemaVersion == 3) {
            if (signatures.isNullOrEmpty()) throw IllegalArgumentException("Missing signatures")
        } else if (sigAlg != "Ed25519" || sigKey.isNullOrBlank() || sigVal == null) {
            throw IllegalArgumentException("Invalid pack signature metadata")
        }
        if (sigAlg != "Ed25519" || sigKey.isNullOrBlank() || sigVal == null) {
            throw IllegalArgumentException("Invalid pack signature metadata")
        }
        val publisherId = root.str("publisherId")
        val sequence = (root["sequence"] as? JsonValue.Num)?.asLong
        val publishedAt = root.str("publishedAt")
        val expires = root.str("expires")
        val provenanceObj = root.obj("buildProvenance")
        val buildProvenance = provenanceObj?.let {
            PackBuildProvenance(
                builderVersion = it.str("builderVersion") ?: throw IllegalArgumentException("Invalid buildProvenance"),
                reproducible = it.bool("reproducible") ?: throw IllegalArgumentException("Invalid buildProvenance"),
                transparencyLogIndex = (it["transparencyLogIndex"] as? JsonValue.Num)?.asLong,
            )
        }
        val type = root.str("_type")
        val specVersion = (root["specVersion"] as? JsonValue.Num)?.asInt
        if (schemaVersion == 3) {
            if (type != "evacup-pack-manifest" || specVersion != 1
                || publisherId.isNullOrBlank() || sequence == null || sequence < 1L || sequence > 9007199254740991L
                || publishedAt == null || !Validation.isTimestamp(publishedAt)
                || expires == null || !Validation.isTimestamp(expires)
                || buildProvenance == null
                || signatures == null || signatures.isEmpty()
                || signatures.map { it.alg + "\u0000" + it.keyId }.toSet().size != signatures.size
                || buildProvenance.builderVersion.isBlank()
            ) {
                throw IllegalArgumentException("Invalid schemaVersion 3 manifest")
            }
        }

        val boundsArr = root.arr("bounds")
        val bounds = boundsArr?.let {
            if (it.items.size != 4) throw IllegalArgumentException("Invalid bounds")
            val b = BBox(
                (it.items[0] as JsonValue.Num).value,
                (it.items[1] as JsonValue.Num).value,
                (it.items[2] as JsonValue.Num).value,
                (it.items[3] as JsonValue.Num).value,
            )
            if (!Validation.isBounds(b)) throw IllegalArgumentException("Invalid bounds")
            b
        }

        val attribution = root.arr("attribution")?.items?.map { item ->
            val a = item as JsonValue.Obj
            PackAttributionEntry(
                id = a.str("id")!!,
                files = a.arr("files")!!.items.map { (it as JsonValue.Str).value },
                license = a.str("license")!!,
                attribution = a.str("attribution")!!,
                licenseMeta = parseLicenseMeta(a),
                // upstream is a text string in the signed manifest, not a list.
                upstream = a.str("upstream"),
                landcoverDetected = a.bool("landcoverDetected"),
            )
        }

        return PackManifest(
            schemaVersion = schemaVersion,
            packId = packId,
            region = region,
            builtAt = builtAt,
            sources = sources,
            files = files,
            signature = PackSignature(algorithm = sigAlg, keyId = sigKey, value = sigVal),
            safetyInventory = root.str("safetyInventory"),
            areaNames = root.str("areaNames"),
            packVersion = root.str("packVersion"),
            bounds = bounds,
            distribution = root.str("distribution"),
            license = root.str("license"),
            attribution = attribution,
            publisherId = publisherId,
            sequence = sequence,
            publishedAt = publishedAt,
            expires = expires,
            buildProvenance = buildProvenance,
            signatures = signatures,
            type = type,
            specVersion = specVersion,
        )
    }

    private fun tooOld(manifest: PackManifest): Boolean {
        val builtMs = Validation.parseTimestampMillis(manifest.builtAt) ?: return true
        val minStatic = options.minimumBuiltAt
        if (minStatic != null) {
            val minMs = Validation.parseTimestampMillis(minStatic) ?: throw IllegalArgumentException("Invalid minimumBuiltAt")
            if (builtMs < minMs) return true
        }
        val floorIds = (listOf(manifest.packId) + options.rollbackIds).distinct()
        for (id in floorIds) {
            val persisted = options.rollbackStore?.getMinimumBuiltAt(id) ?: continue
            val persistedMs = Validation.parseTimestampMillis(persisted)
                ?: throw IllegalArgumentException("Invalid persisted pack build timestamp")
            if (builtMs < persistedMs) return true
        }
        // A configured or stored v3 sequence floor rejects v1/v2 replacements
        // regardless of build time. Ignore any unsigned sequence on legacy manifests.
        val sequence = if (manifest.schemaVersion == 3) manifest.sequence else null
        if (options.minimumSequence != null && (sequence == null || sequence < options.minimumSequence)) return true
        for (id in floorIds) {
            val persistedSequence = options.rollbackStore?.getMinimumSequence(id) ?: continue
            if (sequence == null || sequence < persistedSequence) return true
        }
        return false
    }

    private fun verifyBytes(file: PackFile, bytes: ByteArray): String? {
        if (bytes.size.toLong() != file.bytes) return "size-mismatch"
        val hex = PackCrypto.sha256Hex(bytes)
        return if (hex == file.sha256.lowercase()) null else "hash-mismatch"
    }

    fun loadManifest(): PackManifest {
        signatureFailure?.let { throw it }
        cachedManifest?.let { return it }

        val manifest = parseManifestJson(source.getBytes("manifest.json"))
        if (tooOld(manifest)) throw IllegalStateException("Pack build timestamp is older than rollback floor")

        val verifier = options.verifySignature
        val hybrid = options.verifyHybrid
        if (verifier != null || hybrid != null) {
            val unsigned = if (manifest.schemaVersion == 3) {
                manifest.signatures.isNullOrEmpty() || manifest.signatures!!.none { it.value.isNotEmpty() }
            } else {
                manifest.signature.value.isEmpty()
            }
            if (unsigned) {
                if (!options.allowUnsigned) {
                    val err = PackSignatureError("unsigned")
                    signatureFailure = err
                    throw err
                }
            } else {
                val ok = try {
                    val payload = PackCrypto.packSignaturePayload(manifest)
                    if (manifest.schemaVersion == 3) {
                        // An Ed25519-only verifier cannot tell whether the key also requires ML-DSA-65.
                        hybrid?.verify(payload, manifest) == true
                    } else {
                        verifier?.verify(payload, manifest.signature) == true
                    }
                } catch (_: Exception) {
                    false
                }
                if (!ok) {
                    val err = PackSignatureError("invalid")
                    signatureFailure = err
                    throw err
                }
            }
        }

        // Persist the new rollback floor ONLY after signature AND every listed file hash pass.
        // Staging sets commitRollbackFloors=false so a later authorization failure cannot
        // raise the floor and lock out the last-known-good pack.
        if (options.rollbackStore != null) {
            val verification = verifyFilesAgainst(manifest)
            if (!verification.ok) {
                throw IllegalStateException("Pack file verification failed: " + verification.errors.first().path)
            }
            if (options.commitRollbackFloors) {
                val sequence = if (manifest.schemaVersion == 3) manifest.sequence else null
                val floorIds = (listOf(manifest.packId) + options.rollbackIds).distinct()
                if (!PackRollbackFloors.acceptAll(options.rollbackStore, floorIds, manifest.builtAt, sequence)) {
                    throw IllegalStateException("Pack build timestamp is older than rollback floor")
                }
            }
        }

        cachedManifest = manifest
        return manifest
    }

    private fun verifyFilesAgainst(manifest: PackManifest): PackVerificationResult {
        val errors = mutableListOf<PackFileError>()
        for (file in manifest.files) {
            val bytes = try {
                source.getBytes(file.path)
            } catch (_: FileNotFoundException) {
                errors.add(PackFileError(file.path, "missing"))
                continue
            } catch (_: Exception) {
                errors.add(PackFileError(file.path, "missing"))
                continue
            }
            val reason = verifyBytes(file, bytes)
            if (reason != null) errors.add(PackFileError(file.path, reason))
        }
        return PackVerificationResult(ok = errors.isEmpty(), errors = errors)
    }

    fun verifyAllFiles(): PackVerificationResult = verifyFilesAgainst(loadManifest())

    /** Expired schemaVersion 3 packs stay usable offline and report `stale`. */
    fun readFreshness(): String {
        val manifest = loadManifest()
        if (manifest.schemaVersion != 3 || manifest.expires == null) return "fresh"
        val expires = Validation.parseTimestampMillis(manifest.expires) ?: return "stale"
        val now = Validation.parseTimestampMillis(options.now ?: java.time.Instant.now().toString())
            ?: return "stale"
        return if (expires < now) "stale" else "fresh"
    }

    private fun loadVerifiedJson(path: String): Pair<PackManifest, JsonValue> {
        val manifest = loadManifest()
        val entry = manifest.files.firstOrNull { it.path == path }
            ?: throw IllegalStateException("Pack file not listed in manifest: " + path)
        val bytes = source.getBytes(path)
        val reason = verifyBytes(entry, bytes)
        if (reason != null) throw IllegalStateException("Pack file integrity check failed (" + reason + "): " + path)
        return manifest to Json.parse(decodeStrictUtf8(bytes))
    }

    /** Optional flood-zones.json. Absent files return null. */
    fun loadFloodZones(): ZoneSet? {
        val manifest = loadManifest()
        if (manifest.files.none { it.path == "flood-zones.json" }) return null
        return loadZones("flood-zones.json")
    }

    fun loadZones(path: String = "zones.json"): ZoneSet {
        val (manifest, json) = loadVerifiedJson(path)
        val sourceIds = manifest.sources.map { it.id }.toSet()
        val obj = json as? JsonValue.Obj ?: throw IllegalArgumentException("Invalid zones.json")
        val arr = obj.arr("zones") ?: throw IllegalArgumentException("Invalid zones.json")
        val zones = arr.items.map { item ->
            val z = item as? JsonValue.Obj ?: throw IllegalArgumentException("Invalid zone entry")
            val id = z.str("id")?.takeIf { it.isNotBlank() } ?: throw IllegalArgumentException("Missing zone id")
            val hazard = z.str("hazard")?.takeIf { it in hazards } ?: throw IllegalArgumentException("Invalid hazard")
            // Name is optional in the shared schema; keep it only when the pack gives one.
            val name = z.str("name")?.takeIf { it.isNotBlank() }
            val sourceId = z.str("sourceId")?.takeIf { it in sourceIds } ?: throw IllegalArgumentException("Unknown zone source")
            val geom = z["geometry"]?.let { CapParser.jsonToAreaGeometry(it) }
                ?: throw IllegalArgumentException("Invalid zone geometry")
            // Match the shared core validator: tsunamiSource, when present, is "local" or "distant".
            val tsunamiSource = z.str("tsunamiSource")
            if (z.containsKey("tsunamiSource") && tsunamiSource != "local" && tsunamiSource != "distant") {
                throw IllegalArgumentException("Invalid zone tsunamiSource")
            }
            val zoneSemantics = z.str("zoneSemantics")
            if (z.containsKey("zoneSemantics") && !Validation.isZoneSemantics(zoneSemantics)) {
                throw IllegalArgumentException("Invalid zone zoneSemantics")
            }
            HazardZone(id, hazard, name, sourceId, geom, z.bool("outsideHazard"), tsunamiSource, zoneSemantics)
        }
        if (zones.map { it.id }.toSet().size != zones.size) throw IllegalArgumentException("Duplicate zone IDs")
        return ZoneSet(zones)
    }

    fun loadSafePoints(): List<SafePoint> {
        val (manifest, json) = loadVerifiedJson("safe-points.json")
        val sourceIds = manifest.sources.map { it.id }.toSet()
        val arr = if (manifest.schemaVersion >= 2 && json is JsonValue.Obj) {
            json.arr("safePoints")
        } else {
            json as? JsonValue.Arr
        } ?: throw IllegalArgumentException("Invalid safe-points.json")

        val points = arr.items.map { item ->
            val p = item as? JsonValue.Obj ?: throw IllegalArgumentException("Invalid safe point")
            val id = p.str("id")?.takeIf { it.isNotBlank() } ?: throw IllegalArgumentException("Missing safe point id")
            val sourceId = p.str("sourceId")?.takeIf { it in sourceIds } ?: throw IllegalArgumentException("Unknown safe point source")
            val kind = p.str("kind")?.takeIf { Validation.isSafePointKind(it) } ?: throw IllegalArgumentException("Invalid safe point kind")
            val coordsArr = p.arr("coordinates") ?: throw IllegalArgumentException("Missing coordinates")
            if (coordsArr.items.size != 2) throw IllegalArgumentException("Invalid coordinates")
            val coords = LngLat((coordsArr.items[0] as JsonValue.Num).value, (coordsArr.items[1] as JsonValue.Num).value)
            if (!Validation.isLngLat(coords)) throw IllegalArgumentException("Invalid coordinates")
            SafePoint(
                id = id,
                kind = kind,
                coordinates = coords,
                sourceId = sourceId,
                name = p.str("name"),
                nodeId = p.str("nodeId"),
                sourceTier = (p["sourceTier"] as? JsonValue.Num)?.asInt,
                locationAccuracy = p.str("locationAccuracy"),
                attribution = p.str("attribution"),
                sourceUrl = p.str("sourceUrl"),
            )
        }
        if (points.map { it.id }.toSet().size != points.size) throw IllegalArgumentException("Duplicate safe point IDs")
        return points
    }

    fun loadGraph(): RoutingGraph {
        val (_, json) = loadVerifiedJson("graph.json")
        val obj = json as? JsonValue.Obj ?: throw IllegalArgumentException("Invalid graph.json")
        val nodesArr = obj.arr("nodes") ?: throw IllegalArgumentException("Invalid graph nodes")
        val edgesArr = obj.arr("edges") ?: throw IllegalArgumentException("Invalid graph edges")

        val nodes = nodesArr.items.map { item ->
            val n = item as? JsonValue.Obj ?: throw IllegalArgumentException("Invalid node")
            val id = n.str("id")?.takeIf { it.isNotBlank() } ?: throw IllegalArgumentException("Missing node id")
            val c = n.arr("coordinates") ?: throw IllegalArgumentException("Missing node coords")
            if (c.items.size != 2) throw IllegalArgumentException("Invalid node coords")
            val pt = LngLat((c.items[0] as JsonValue.Num).value, (c.items[1] as JsonValue.Num).value)
            val elev = n.num("elevationM") ?: throw IllegalArgumentException("Missing elevationM")
            if (!Validation.isLngLat(pt) || !elev.isFinite()) throw IllegalArgumentException("Invalid node data")
            RoutingNode(id, pt, elev)
        }
        val nodeIds = nodes.map { it.id }.toSet()
        if (nodeIds.size != nodes.size) throw IllegalArgumentException("Duplicate node IDs")

        val edges = edgesArr.items.map { item ->
            val e = item as? JsonValue.Obj ?: throw IllegalArgumentException("Invalid edge")
            val id = e.str("id")?.takeIf { it.isNotBlank() } ?: throw IllegalArgumentException("Missing edge id")
            val from = e.str("from")?.takeIf { it in nodeIds } ?: throw IllegalArgumentException("Invalid edge from")
            val to = e.str("to")?.takeIf { it in nodeIds } ?: throw IllegalArgumentException("Invalid edge to")
            val lengthM = e.num("lengthM")?.takeIf { it.isFinite() && it > 0.0 }
                ?: throw IllegalArgumentException("Invalid edge lengthM")
            val modes = e.arr("modes")?.items?.map { (it as JsonValue.Str).value }
                ?.takeIf { it.isNotEmpty() && it.all { m -> m in edgeModes } }
                ?: throw IllegalArgumentException("Invalid edge modes")
            val flags = e.arr("flags")?.items?.map { (it as JsonValue.Str).value }
                ?.takeIf { it.all { f -> f in edgeFlags } }
                ?: throw IllegalArgumentException("Invalid edge flags")
            val coords = e.arr("coordinates")?.items?.map { ptVal ->
                val a = ptVal as JsonValue.Arr
                val pt = LngLat((a.items[0] as JsonValue.Num).value, (a.items[1] as JsonValue.Num).value)
                if (!Validation.isLngLat(pt)) throw IllegalArgumentException("Invalid edge coord")
                pt
            }
            if (coords != null && coords.size < 2) throw IllegalArgumentException("Invalid edge coordinates")
            RoutingEdge(id, from, to, lengthM, modes, flags, e.str("name"), e.str("ref"), coords)
        }
        if (edges.map { it.id }.toSet().size != edges.size) throw IllegalArgumentException("Duplicate edge IDs")
        return RoutingGraph(nodes, edges)
    }
}
