/*
 * Copyright 2026 RidgetopWalker LLC
 * Licensed under the Apache License, Version 2.0.
 */
package com.ridgetopwalker.evacup.core.trust

import com.ridgetopwalker.evacup.core.BBox
import com.ridgetopwalker.evacup.core.LngLat
import com.ridgetopwalker.evacup.core.PackManifest
import com.ridgetopwalker.evacup.core.PackMultiSignature
import com.ridgetopwalker.evacup.core.SafePoint
import com.ridgetopwalker.evacup.core.Validation
import com.ridgetopwalker.evacup.core.ZoneSet
import com.ridgetopwalker.evacup.core.geo.OfficialPointHazard
import com.ridgetopwalker.evacup.core.json.Json
import com.ridgetopwalker.evacup.core.json.JsonValue
import com.ridgetopwalker.evacup.core.pack.HybridVerifier
import com.ridgetopwalker.evacup.core.pack.MlDsa65Verifier
import com.ridgetopwalker.evacup.core.pack.PackCrypto
import com.ridgetopwalker.evacup.core.pack.TrustedAlgorithmKey
import com.ridgetopwalker.evacup.core.pack.TrustedHybridKey

/**
 * Production trust verifier. Canonical payloads use the same fixed field order
 * as @evacup/trust. ML-DSA-65 is injected so :core stays free of a crypto library.
 */
class TrustException(val code: String, message: String) : Exception(message)

@ConsistentCopyVisibility
data class VerifiedOverlay internal constructor(
    val document: JsonValue.Obj,
    val replacementZones: ZoneSet,
    val authorizedPoints: List<SafePoint>?,
    val authorizedZones: ZoneSet?,
)

data class MergedPack(
    val points: List<SafePoint>,
    val zones: ZoneSet,
    val hazardClassifications: Map<String, OfficialPointHazard.Check>,
)

class TrustVerifier(
    private val ed25519Provider: java.security.Provider? = null,
    private val mlDsa: MlDsa65Verifier,
) {
    fun evaluate(input: JsonValue.Obj, now: String): Boolean = try {
        when (input.str("kind")) {
            "root" -> { verifyRoot(input.obj("document")!!, now, allowExpired = false); true }
            "root-rotation" -> { verifyRootRotation(input.obj("current")!!, input.obj("next")!!, now); true }
            "directory" -> { verifyDirectory(input.obj("document")!!, input.obj("root")!!, now); true }
            "revocations" -> { verifyRevocations(input.obj("document")!!, input.obj("root")!!); true }
            "catalog" -> { verifyCatalog(input.obj("document")!!, input.obj("root")!!, now, null, allowExpired = false); true }
            "mirrors" -> { verifyMirrors(input.obj("document")!!, input.obj("root")!!, now); true }
            "overlay" -> { verifyOverlay(overlayInput(input), now); true }
            "overlay-merge" -> {
                val verified = verifyOverlay(overlayInput(input), now)
                mergeOverlay(mergeBase(input), verified)
                true
            }
            else -> false
        }
    } catch (_: Exception) {
        false
    }

    fun verifyRoot(doc: JsonValue.Obj, now: String, allowExpired: Boolean = false) {
        requireType(doc, "evacup-root")
        if (!allowExpired && expired(doc.str("expires")!!, now)) throw TrustException("root-expired", "Root metadata is expired")
        threshold(rootPayload(doc), signatures(doc), keysFromRoot(doc), role(doc, "root"))
        assertRootPolicy(doc, now)
    }

    fun verifyRootRotation(current: JsonValue.Obj, next: JsonValue.Obj, now: String, allowExpired: Boolean = false) {
        requireType(next, "evacup-root")
        val currentVersion = (current["version"] as JsonValue.Num).asLong!!
        val nextVersion = (next["version"] as JsonValue.Num).asLong!!
        if (nextVersion != currentVersion + 1) throw TrustException("root-skip", "Root version must be exactly current+1")
        if (!allowExpired && expired(next.str("expires")!!, now)) {
            throw TrustException("root-expired", "Next root metadata is expired")
        }
        val payload = rootPayload(next)
        threshold(payload, signatures(next), keysFromRoot(current), role(current, "root"))
        threshold(payload, signatures(next), keysFromRoot(next), role(next, "root"))
        assertRootPolicy(next, now)
    }

    fun walkRootChain(
        start: JsonValue.Obj,
        successive: List<JsonValue.Obj>,
        now: String,
        allowExpired: Boolean = false,
    ): JsonValue.Obj {
        verifyRoot(start, now, allowExpired = successive.isNotEmpty() || allowExpired)
        var current = start
        for ((index, next) in successive.withIndex()) {
            val last = index == successive.lastIndex
            verifyRootRotation(current, next, now, allowExpired = !last || allowExpired)
            current = next
        }
        if (!allowExpired && expired(current.str("expires")!!, now)) {
            throw TrustException("root-expired", "Current root metadata is expired")
        }
        return current
    }

    fun verifyDirectory(doc: JsonValue.Obj, root: JsonValue.Obj, now: String, allowExpired: Boolean = false) {
        requireType(doc, "evacup-trust-directory")
        if (!allowExpired && expired(doc.str("expires")!!, now)) {
            throw TrustException("directory-expired", "Trust directory is expired")
        }
        threshold(directoryPayload(doc), signatures(doc), keysFromRoot(root), role(root, "directory"))
    }

    fun verifyRevocations(doc: JsonValue.Obj, root: JsonValue.Obj) {
        requireType(doc, "evacup-revocations")
        threshold(revocationsPayload(doc), signatures(doc), keysFromRoot(root), role(root, "directory"))
    }

    fun verifyCatalog(
        doc: JsonValue.Obj,
        root: JsonValue.Obj,
        now: String,
        minimumVersion: Long?,
        allowExpired: Boolean = false,
    ) {
        requireType(doc, "evacup-catalog")
        if (!allowExpired && expired(doc.str("expires")!!, now)) {
            throw TrustException("catalog-expired", "Catalog is expired")
        }
        val version = (doc["version"] as JsonValue.Num).asLong!!
        if (minimumVersion != null && version < minimumVersion) {
            throw TrustException("catalog-rollback", "Catalog version is older than the trusted minimum")
        }
        threshold(catalogPayload(doc), signatures(doc), keysFromRoot(root), role(root, "snapshot"))
    }

    fun assertCatalogBindings(
        catalog: JsonValue.Obj,
        directoryBytes: ByteArray,
        directoryVersion: Long,
        revocationBytes: ByteArray,
        revocationVersion: Long,
    ) {
        assertCatalogFile(catalog.obj("directory")!!, directoryBytes, directoryVersion, "directory")
        assertCatalogFile(catalog.obj("revocations")!!, revocationBytes, revocationVersion, "revocations")
    }

    fun catalogArea(catalog: JsonValue.Obj, packId: String, areaId: String, lineage: String?): JsonValue.Obj {
        val areas = catalog.arr("areas")!!.items.map { it as JsonValue.Obj }
        return areas.firstOrNull { area ->
            val catalogPackId = area.str("packId")
            val catalogAreaId = area.str("areaId")
            catalogPackId == packId || catalogAreaId == packId || catalogAreaId == areaId
                || (!lineage.isNullOrBlank() && (catalogPackId == lineage || catalogAreaId == lineage))
        } ?: throw TrustException("catalog-pack", "Pack is not listed in the signed catalog")
    }

    fun assertCatalogManifest(area: JsonValue.Obj, manifestBytes: ByteArray) {
        val manifest = area.obj("manifest")
            ?: throw TrustException("catalog-manifest", "Catalog manifest hash does not match")
        val expectedBytes = (manifest["bytes"] as? JsonValue.Num)?.asLong
        val expectedHash = manifest.str("sha256")?.lowercase()
        if (expectedBytes == null || expectedHash == null
            || manifestBytes.size.toLong() != expectedBytes
            || PackCrypto.sha256Hex(manifestBytes) != expectedHash
        ) {
            throw TrustException("catalog-manifest", "Catalog manifest hash does not match")
        }
    }

    private fun assertCatalogFile(ref: JsonValue.Obj, bytes: ByteArray, version: Long, label: String) {
        val expectedBytes = (ref["bytes"] as? JsonValue.Num)?.asLong
        val expectedVersion = (ref["version"] as? JsonValue.Num)?.asLong
        val expectedHash = ref.str("sha256")?.lowercase()
        if (expectedBytes == null || expectedVersion == null || expectedHash == null
            || bytes.size.toLong() != expectedBytes
            || version != expectedVersion
            || PackCrypto.sha256Hex(bytes) != expectedHash
        ) {
            throw TrustException("catalog-" + label, "Catalog " + label + " hash does not match")
        }
    }

    fun verifyMirrors(doc: JsonValue.Obj, root: JsonValue.Obj, now: String) {
        requireType(doc, "evacup-mirrors")
        if (expired(doc.str("expires")!!, now)) throw TrustException("mirrors-expired", "Mirrors report is expired")
        threshold(mirrorsPayload(doc), signatures(doc), keysFromRoot(root), role(root, "timestamp"))
    }

    fun authorizePack(
        manifest: PackManifest,
        directory: JsonValue.Obj,
        revocations: JsonValue.Obj,
        root: JsonValue.Obj,
        zones: ZoneSet,
        points: List<SafePoint>,
        now: String,
        catalogPackId: String? = null,
        catalogPublisherId: String? = null,
        catalogSequence: Long? = null,
        floodZones: ZoneSet? = null,
        fips: List<String>? = null,
    ) {
        if (manifest.schemaVersion != 3 || manifest.publisherId.isNullOrBlank() || manifest.sequence == null || manifest.publishedAt == null) {
            throw TrustException("pack-legacy", "Directory authorization applies to schemaVersion 3 packs")
        }
        if (catalogPackId != null && catalogPackId != manifest.packId) throw TrustException("catalog-pack", "Catalog packId mismatch")
        if (catalogPublisherId != null && catalogPublisherId != manifest.publisherId) {
            throw TrustException("catalog-publisher", "Catalog publisher mismatch")
        }
        if (catalogSequence != null && catalogSequence != manifest.sequence) {
            throw TrustException("catalog-sequence", "Catalog sequence mismatch")
        }
        val publisher = publisher(directory, manifest.publisherId!!)
        if (publisher.bool("witnessRequired") == true) throw TrustException("witness-required", "Publisher requires a witness")
        if (publisher.str("status") != "active") throw TrustException("publisher-inactive", "Publisher is not active")
        val capabilities = publisher.arr("capabilities")!!.items.map { (it as JsonValue.Str).value }
        if ("pack" !in capabilities) throw TrustException("capability", "Publisher lacks pack capability")
        val payload = PackCrypto.packSignaturePayload(manifest)
        val signatures = manifest.signatures ?: emptyList()
        val keyIds = signatures.map { it.keyId }.toSet()
        if (keyIds.isEmpty()) throw TrustException("pack-unsigned", "Pack is unsigned")
        for (keyId in keyIds) {
            val key = publisherKey(publisher, keyId)
            assertKeyPolicy(key, root, now)
            if (!inWindow(publisher, keyId, manifest.publishedAt!!)) throw TrustException("pack-key-window", "Pack key is outside its window")
            if (revoked(revocations, keyId, manifest.publishedAt!!)) throw TrustException("pack-revoked", "Pack key is revoked")
            if (!hybrid(listOf(key), payload, signatures)) {
                throw TrustException("pack-signature", "Pack signature is invalid")
            }
        }
        val scopedZones = authorizationZones(zones, floodZones)
        assertScope(publisher, manifest.bounds, points.map { it.coordinates } + zonePoints(scopedZones), fips)
    }

    fun verifyOverlay(input: JsonValue.Obj, now: String): VerifiedOverlay {
        val overlay = input.obj("document")!!
        requireType(overlay, "evacup-overlay")
        val packId = input.str("packId") ?: overlay.str("packId")!!
        if (overlay.str("packId") != packId) throw TrustException("overlay-pack", "Overlay packId mismatch")
        if (expired(overlay.str("expires")!!, now)) throw TrustException("overlay-expired", "Overlay is expired")
        val baseSequence = (input["baseSequence"] as JsonValue.Num).asLong!!
        if ((overlay["baseSequenceMin"] as JsonValue.Num).asLong!! > baseSequence) {
            throw TrustException("overlay-base", "Overlay requires a newer base pack")
        }
        val minimumOverlaySequence = (input["minimumOverlaySequence"] as? JsonValue.Num)?.asLong
        if (minimumOverlaySequence != null && (overlay["sequence"] as JsonValue.Num).asLong!! < minimumOverlaySequence) {
            throw TrustException("overlay-rollback", "Overlay sequence is older than the trusted minimum")
        }
        val directory = input.obj("directory")!!
        val revocations = input.obj("revocations")!!
        val root = input.obj("root")
            ?: throw TrustException("policy", "Root policy is required for overlay authorization")
        val publisher = publisher(directory, overlay.str("publisherId")!!)
        if (publisher.bool("witnessRequired") == true) throw TrustException("witness-required", "Publisher requires a witness")
        if (publisher.str("status") != "active") throw TrustException("publisher-inactive", "Publisher is not active")
        val operations = overlay.arr("operations")!!.items.map { it as JsonValue.Obj }
        val needsZones = operations.any { it.str("op") == "replace-zone" }
        val needsPoints = operations.any { it.str("op") == "upsert-point" || it.str("op") == "retire-point" }
        val capabilities = publisher.arr("capabilities")!!.items.map { (it as JsonValue.Str).value }
        if (needsPoints && "overlay:points" !in capabilities) throw TrustException("capability", "Missing overlay:points")
        if (needsZones && "overlay:zones" !in capabilities) throw TrustException("capability", "Missing overlay:zones")
        val overlaySignatures = signatures(overlay)
        val keyIds = overlaySignatures.map { it.keyId }.toSet()
        if (keyIds.isEmpty()) throw TrustException("overlay-unsigned", "Overlay is unsigned")
        val payload = overlayPayload(overlay)
        for (keyId in keyIds) {
            val key = publisherKey(publisher, keyId)
            assertKeyPolicy(key, root, now)
            if (!inWindow(publisher, keyId, overlay.str("publishedAt")!!)) throw TrustException("overlay-key-window", "Overlay key window")
            if (revoked(revocations, keyId, overlay.str("publishedAt")!!)) throw TrustException("overlay-revoked", "Overlay key revoked")
            if (!hybrid(listOf(key), payload, overlaySignatures)) throw TrustException("overlay-signature", "Overlay signature invalid")
        }
        val basePointRecords = (input.arr("basePoints") ?: input.arr("points"))?.items.orEmpty()
        if (needsPoints && input.arr("basePoints") == null && input.arr("points") == null) {
            throw TrustException("overlay-base-points", "Base pack points are required to verify overlay point operations")
        }
        val basePoints = linkedMapOf<String, LngLat>()
        for (item in basePointRecords) {
            val point = item as JsonValue.Obj
            val id = point.str("id") ?: throw TrustException("overlay-invalid", "Overlay point is invalid")
            if (basePoints.containsKey(id)) {
                throw TrustException("overlay-invalid", "Duplicate point id")
            }
            val coords = point.arr("coordinates")!!.items
            basePoints[id] = LngLat((coords[0] as JsonValue.Num).value, (coords[1] as JsonValue.Num).value)
        }
        val scopedPoints = mutableListOf<LngLat>()
        for (operation in operations) {
            when (operation.str("op")) {
                "upsert-point" -> {
                    val coords = operation.obj("point")!!.arr("coordinates")!!.items
                    scopedPoints.add(LngLat((coords[0] as JsonValue.Num).value, (coords[1] as JsonValue.Num).value))
                    val existing = basePoints[operation.obj("point")!!.str("id")]
                    if (existing != null) scopedPoints.add(existing)
                }
                "retire-point" -> {
                    val existing = basePoints[operation.str("id")]
                        ?: throw TrustException("overlay-retire", "Retired point is not in the base pack")
                    scopedPoints.add(existing)
                }
            }
        }
        val baseZones = input.obj("zones")?.let { parseZones(it) }
        if (needsZones && baseZones == null) {
            throw TrustException("overlay-base-zones", "Base pack zones are required to verify overlay zone replacements")
        }
        val replacementZones = mutableListOf<com.ridgetopwalker.evacup.core.HazardZone>()
        val scopedZones = mutableListOf<com.ridgetopwalker.evacup.core.HazardZone>()
        if (needsZones) {
            val files = input.obj("replacementFiles")
                ?: throw TrustException("overlay-zone-file", "Replacement zone files are required")
            for (operation in operations) {
                if (operation.str("op") != "replace-zone") continue
                val file = operation.obj("file")!!
                val path = file.str("path")!!
                if (!isOverlayReplacementPath(path)) {
                    throw TrustException("overlay-zone-file", "Replacement path is not allowed")
                }
                val encoded = files.str(path)
                    ?: throw TrustException("overlay-zone-file", "Replacement zone file is missing")
                val bytes = java.util.Base64.getDecoder().decode(encoded)
                val digest = java.security.MessageDigest.getInstance("SHA-256").digest(bytes)
                    .joinToString("") { "%02x".format(it) }
                if (bytes.size.toLong() != (file["bytes"] as JsonValue.Num).asLong || digest != file.str("sha256")!!.lowercase()) {
                    throw TrustException("overlay-zone-hash", "Replacement zone file hash does not match")
                }
                val zoneId = operation.str("zoneId")!!
                val targets = baseZones!!.zones.filter { it.id == zoneId }
                if (targets.size != 1) throw TrustException("overlay-zone-missing", "Expected exactly one base zone to replace")
                val replacement = parseZones(Json.parse(String(bytes, Charsets.UTF_8)) as JsonValue.Obj)
                if (replacement.zones.size != 1) {
                    throw TrustException("overlay-zone-file", "Replacement file must contain one valid zone")
                }
                val next = replacement.zones[0]
                if (next.id != zoneId) {
                    throw TrustException("overlay-zone-missing", "Replacement zone is missing from the supplied file")
                }
                val original = targets[0]
                if (next.hazard != original.hazard || (next.outsideHazard == true) != (original.outsideHazard == true)
                    || next.sourceId != original.sourceId
                ) {
                    throw TrustException("overlay-zone-file", "Replacement zone hazard or source is invalid")
                }
                replacementZones.add(next)
                scopedZones.add(original)
                scopedZones.add(next)
            }
        }
        val fips = input.arr("fips")?.items?.map { (it as JsonValue.Str).value }
        assertScope(publisher, null, scopedPoints + zonePoints(ZoneSet(scopedZones)), fips)
        val authorizedPoints = if (needsPoints) mergeBase(input).first else null
        return VerifiedOverlay(
            document = overlay,
            replacementZones = ZoneSet(replacementZones),
            authorizedPoints = authorizedPoints,
            authorizedZones = if (needsZones) baseZones else null,
        )
    }

    fun mergeOverlay(base: Pair<List<SafePoint>, ZoneSet>, verified: VerifiedOverlay): MergedPack {
        if (verified.authorizedPoints != null && verified.authorizedPoints != base.first) {
            throw TrustException("overlay-unverified", "Overlay was not verified for this base")
        }
        if (verified.authorizedZones != null && verified.authorizedZones != base.second) {
            throw TrustException("overlay-unverified", "Overlay was not verified for this base")
        }
        val overlay = verified.document
        val points = linkedMapOf<String, SafePoint>()
        for (point in base.first) points[point.id] = point
        var zones = base.second
        for (operation in overlay.arr("operations")!!.items) {
            val op = operation as JsonValue.Obj
            when (op.str("op")) {
                "retire-point" -> {
                    if (points.remove(op.str("id")) == null) {
                        throw TrustException("overlay-retire", "Retired point is not in the base pack")
                    }
                }
                "upsert-point" -> {
                    val point = op.obj("point")!!
                    val coords = point.arr("coordinates")!!.items
                    points[point.str("id")!!] = SafePoint(
                        id = point.str("id")!!,
                        kind = point.str("kind")!!,
                        coordinates = LngLat((coords[0] as JsonValue.Num).value, (coords[1] as JsonValue.Num).value),
                        sourceId = point.str("sourceId") ?: overlay.str("publisherId")!!,
                        name = point.str("name"),
                    )
                }
                "replace-zone" -> {
                    val zoneId = op.str("zoneId")!!
                    val next = verified.replacementZones.zones.firstOrNull { it.id == zoneId }
                        ?: throw TrustException("overlay-zone-missing", "Replacement zone is missing from the verified overlay")
                    if (zones.zones.none { it.id == zoneId }) {
                        throw TrustException("overlay-zone-missing", "Base pack does not contain the zone being replaced")
                    }
                    zones = ZoneSet(zones.zones.filter { it.id != zoneId } + next)
                }
            }
        }
        val mergedPoints = points.values.toList()
        val classifications = mergedPoints.associate { point ->
            point.id to OfficialPointHazard.classify(point.coordinates, zones)
        }
        if (classifications.values.any { it.placement == OfficialPointHazard.Placement.DANGER }) {
            throw TrustException("overlay-hazard", "Overlay placed an official point more than 10 m inside the hazard")
        }
        return MergedPack(mergedPoints, zones, classifications)
    }

    private fun overlayInput(input: JsonValue.Obj): JsonValue.Obj = input

    private fun mergeBase(input: JsonValue.Obj): Pair<List<SafePoint>, ZoneSet> {
        val zones = input.obj("zones")?.let { parseZones(it) } ?: ZoneSet(emptyList())
        val points = (input.arr("basePoints") ?: input.arr("points"))?.items.orEmpty().map { item ->
            val point = item as JsonValue.Obj
            val coords = point.arr("coordinates")!!.items
            SafePoint(
                id = point.str("id")!!,
                kind = point.str("kind") ?: "assembly-area",
                coordinates = LngLat((coords[0] as JsonValue.Num).value, (coords[1] as JsonValue.Num).value),
                sourceId = point.str("sourceId") ?: "base",
                name = point.str("name"),
            )
        }
        return points to zones
    }

    private fun authorizationZones(zones: ZoneSet, floodZones: ZoneSet?): ZoneSet {
        if (floodZones == null || floodZones.zones.isEmpty()) return zones
        return ZoneSet(zones.zones + floodZones.zones)
    }

    private fun isOverlayReplacementPath(value: String): Boolean {
        if (value.isEmpty() || value.startsWith("/") || value.contains("\\") || value.contains('\u0000') || value.contains("..")) {
            return false
        }
        val reserved = setOf(
            "root", "packs", "overlays", "catalog.json", "trust-directory.json", "revoked-keys.json",
            "mirrors.json", "mirror-state.json", "manifest.json",
        )
        val parts = value.split("/")
        if (parts.any { it.isEmpty() || it == "." || it == ".." }) return false
        if (parts[0].lowercase() in reserved) return false
        return parts.all { part -> !part.endsWith(".") && part.matches(Regex("^[a-zA-Z0-9][a-zA-Z0-9._-]*$")) }
    }

    private fun parseZones(obj: JsonValue.Obj): ZoneSet {
        // Hazard vectors carry the same zones.json shape the pack reader accepts.
        val zones = obj.arr("zones")!!.items.map { item ->
            val z = item as JsonValue.Obj
            com.ridgetopwalker.evacup.core.HazardZone(
                id = z.str("id")!!,
                hazard = z.str("hazard")!!,
                name = z.str("name"),
                sourceId = z.str("sourceId") ?: "src",
                geometry = com.ridgetopwalker.evacup.core.cap.CapParser.jsonToAreaGeometry(z["geometry"]!!)!!,
                outsideHazard = z.bool("outsideHazard"),
            )
        }
        return ZoneSet(zones)
    }

    private fun assertRootPolicy(root: JsonValue.Obj, now: String) {
        val keys = root.obj("keys")!!
        for ((_, value) in keys.fields) {
            val record = value as JsonValue.Obj
            assertAlgorithms(record.arr("keys")!!.items.map { (it as JsonValue.Obj).str("alg")!! }, root, now)
        }
    }

    private fun assertKeyPolicy(key: TrustedHybridKey, root: JsonValue.Obj, now: String) {
        assertAlgorithms(key.keys.map { it.alg }, root, now)
    }

    private fun assertAlgorithms(algs: List<String>, root: JsonValue.Obj, now: String) {
        val policy = root.obj("policy")!!
        val mode = policy.str("minClientSignaturePolicy")
        if (mode != "ed25519" && mode != "hybrid") throw TrustException("policy", "Unknown signature policy")
        val after = policy.str("hybridRequiredAfter")
        val required = mode == "hybrid" || (
            after != null && Validation.parseTimestampMillis(after) != null &&
                Validation.parseTimestampMillis(now)!! >= Validation.parseTimestampMillis(after)!!
            )
        if (required && ("Ed25519" !in algs || "ML-DSA-65" !in algs)) {
            throw TrustException("policy-hybrid", "Root policy requires a hybrid key")
        }
    }

    private fun hybrid(keys: List<TrustedHybridKey>, payload: ByteArray, signatures: List<PackMultiSignature>): Boolean =
        HybridVerifier.verifySignatures(keys, payload, signatures, ed25519Provider, mlDsa)

    private fun threshold(
        payload: ByteArray, signatures: List<PackMultiSignature>, keys: List<TrustedHybridKey>, role: Pair<List<String>, Int>,
    ) {
        val distinctRoleKeyIds = role.first.toSet()
        if (role.second < 1 || role.second > distinctRoleKeyIds.size) {
            throw TrustException("threshold", "Role threshold is invalid")
        }
        val allowed = keys.filter { distinctRoleKeyIds.contains(it.keyId) }
        val valid = allowed.count { key -> hybrid(listOf(key), payload, signatures.filter { it.keyId == key.keyId }) }
        if (valid < role.second) throw TrustException("threshold", "Signature threshold was not met")
    }

    private fun publisher(directory: JsonValue.Obj, publisherId: String): JsonValue.Obj =
        directory.arr("publishers")!!.items.map { it as JsonValue.Obj }
            .firstOrNull { it.str("publisherId") == publisherId }
            ?: throw TrustException("publisher-unknown", "Publisher is not in the directory")

    private fun publisherKey(publisher: JsonValue.Obj, keyId: String): TrustedHybridKey {
        val record = publisher.arr("keys")!!.items.map { it as JsonValue.Obj }.firstOrNull { it.str("keyId") == keyId }
            ?: throw TrustException("pack-key", "Key is not listed for the publisher")
        return TrustedHybridKey(
            keyId,
            record.arr("keys")!!.items.map {
                val o = it as JsonValue.Obj
                TrustedAlgorithmKey(o.str("alg")!!, o.str("publicKey")!!)
            },
        )
    }

    private fun inWindow(publisher: JsonValue.Obj, keyId: String, signedAt: String): Boolean {
        val record = publisher.arr("keys")!!.items.map { it as JsonValue.Obj }.first { it.str("keyId") == keyId }
        val time = Validation.parseTimestampMillis(signedAt) ?: return false
        val notBefore = Validation.parseTimestampMillis(record.str("notBefore")!!) ?: return false
        val notAfter = Validation.parseTimestampMillis(record.str("notAfter")!!) ?: return false
        return time >= notBefore && time <= notAfter
    }

    private fun revoked(revocations: JsonValue.Obj, keyId: String, signedAt: String): Boolean {
        val signedMs = Validation.parseTimestampMillis(signedAt) ?: return true
        return revocations.arr("revoked")!!.items.map { it as JsonValue.Obj }.any { entry ->
            if (entry.str("keyId") != keyId) return@any false
            val after = entry.str("invalidatesSignedAfter") ?: return@any true
            val afterMs = Validation.parseTimestampMillis(after) ?: return@any true
            signedMs >= afterMs
        }
    }

    private fun assertScope(publisher: JsonValue.Obj, bounds: BBox?, points: List<LngLat>, fips: List<String>?) {
        val scopes = publisher.arr("scopes")!!.items.map { it as JsonValue.Obj }
        val boxes = scopes.filter { it.str("type") == "bbox" }.map { scope ->
            val b = scope.arr("bounds")!!.items
            BBox(
                (b[0] as JsonValue.Num).value, (b[1] as JsonValue.Num).value,
                (b[2] as JsonValue.Num).value, (b[3] as JsonValue.Num).value,
            )
        }
        if (boxes.isEmpty()) throw TrustException("out-of-scope", "Publisher has no bounding box")
        val required = scopes.filter { it.str("type") == "fips" }.flatMap { scope ->
            scope.arr("codes")!!.items.map { (it as JsonValue.Str).value }
        }
        if (required.isNotEmpty() && fips?.any { it in required } != true) {
            throw TrustException("out-of-scope", "FIPS codes do not match")
        }
        val fits = boxes.any { box ->
            val boundsOk = bounds == null || (bounds.west >= box.west && bounds.south >= box.south && bounds.east <= box.east && bounds.north <= box.north)
            boundsOk && points.all { it.lng >= box.west && it.lng <= box.east && it.lat >= box.south && it.lat <= box.north }
        }
        if (!fits) throw TrustException("out-of-scope", "Geometry is outside the publisher scope")
    }

    private fun zonePoints(zones: ZoneSet): List<LngLat> = zones.zones.flatMap { zone ->
        when (val geometry = zone.geometry) {
            is com.ridgetopwalker.evacup.core.AreaGeometry.Polygon -> geometry.coordinates.flatten()
            is com.ridgetopwalker.evacup.core.AreaGeometry.MultiPolygon -> geometry.coordinates.flatten().flatten()
        }
    }

    private fun requireType(doc: JsonValue.Obj, type: String) {
        if (doc.str("_type") != type || (doc["specVersion"] as? JsonValue.Num)?.asInt != 1) {
            throw TrustException("invalid", "Unexpected signed object type")
        }
    }

    private fun expired(expires: String, now: String): Boolean {
        val exp = Validation.parseTimestampMillis(expires) ?: return true
        val current = Validation.parseTimestampMillis(now) ?: return true
        return exp < current
    }

    private fun signatures(doc: JsonValue.Obj): List<PackMultiSignature> =
        doc.arr("signatures")!!.items.map {
            val o = it as JsonValue.Obj
            PackMultiSignature(o.str("alg")!!, o.str("keyId")!!, o.str("value")!!)
        }

    private fun role(root: JsonValue.Obj, name: String): Pair<List<String>, Int> {
        val role = root.obj("roles")?.obj(name)
            ?: throw TrustException("invalid", "Root role is missing")
        val keyIds = role.arr("keyIds")?.items?.map { (it as JsonValue.Str).value }
            ?: throw TrustException("invalid", "Root role keyIds are missing")
        val threshold = (role["threshold"] as? JsonValue.Num)?.asInt
            ?: throw TrustException("threshold", "Role threshold is invalid")
        val distinct = keyIds.toSet()
        if (threshold < 1 || threshold > distinct.size || distinct.size != keyIds.size) {
            throw TrustException("threshold", "Role threshold is invalid")
        }
        return keyIds to threshold
    }

    private fun keysFromRoot(root: JsonValue.Obj): List<TrustedHybridKey> =
        root.obj("keys")!!.fields.map { (keyId, value) ->
            val record = value as JsonValue.Obj
            TrustedHybridKey(keyId, record.arr("keys")!!.items.map {
                val o = it as JsonValue.Obj
                TrustedAlgorithmKey(o.str("alg")!!, o.str("publicKey")!!)
            })
        }

    private fun pairs(doc: JsonValue.Obj) = Json.arr(signatures(doc).map {
        Json.obj("alg" to Json.str(it.alg), "keyId" to Json.str(it.keyId))
    })

    private fun rootPayload(doc: JsonValue.Obj): ByteArray {
        val steward = doc.obj("steward")!!
        val roles = doc.obj("roles")!!
        fun roleJson(name: String) = Json.obj(
            "keyIds" to Json.arr(roles.obj(name)!!.arr("keyIds")!!.items),
            "threshold" to roles.obj(name)!!["threshold"],
        )
        val keys = doc.obj("keys")!!
        val ordered = JsonValue.Obj(LinkedHashMap(keys.fields.toList().sortedBy { it.first }.associate { (id, value) ->
            val record = value as JsonValue.Obj
            id to Json.obj("keys" to Json.arr(record.arr("keys")!!.items.map {
                val o = it as JsonValue.Obj
                Json.obj("alg" to Json.str(o.str("alg")!!), "publicKey" to Json.str(o.str("publicKey")!!))
            }))
        }))
        val policy = doc.obj("policy")!!
        return Json.stringify(
            Json.obj(
                "_type" to Json.str(doc.str("_type")!!),
                "specVersion" to doc["specVersion"],
                "version" to doc["version"],
                "publishedAt" to Json.str(doc.str("publishedAt")!!),
                "expires" to Json.str(doc.str("expires")!!),
                "steward" to Json.obj("name" to Json.str(steward.str("name")!!), "contact" to Json.str(steward.str("contact")!!)),
                "roles" to Json.obj(
                    "root" to roleJson("root"), "directory" to roleJson("directory"),
                    "snapshot" to roleJson("snapshot"), "timestamp" to roleJson("timestamp"),
                ),
                "keys" to ordered,
                "policy" to Json.obj(
                    "minClientSignaturePolicy" to Json.str(policy.str("minClientSignaturePolicy")!!),
                    "hybridRequiredAfter" to (policy["hybridRequiredAfter"] ?: JsonValue.Null),
                ),
                "signatures" to pairs(doc),
            ),
        ).toByteArray(Charsets.UTF_8)
    }

    private fun directoryPayload(doc: JsonValue.Obj): ByteArray = Json.stringify(
        Json.obj(
            "_type" to Json.str(doc.str("_type")!!),
            "specVersion" to doc["specVersion"],
            "version" to doc["version"],
            "publishedAt" to Json.str(doc.str("publishedAt")!!),
            "expires" to Json.str(doc.str("expires")!!),
            "publishers" to Json.arr(doc.arr("publishers")!!.items.map { canonicalPublisher(it as JsonValue.Obj) }),
            "witnesses" to doc["witnesses"],
            "mirrors" to Json.arr(doc.arr("mirrors")!!.items.map {
                val m = it as JsonValue.Obj
                Json.obj("url" to Json.str(m.str("url")!!), "operator" to Json.str(m.str("operator")!!))
            }),
            "signatures" to pairs(doc),
        ),
    ).toByteArray(Charsets.UTF_8)

    private fun canonicalPublisher(publisher: JsonValue.Obj): JsonValue.Obj = Json.obj(
        "publisherId" to Json.str(publisher.str("publisherId")!!),
        "displayName" to Json.str(publisher.str("displayName")!!),
        "kind" to Json.str(publisher.str("kind")!!),
        "domains" to publisher["domains"],
        "status" to Json.str(publisher.str("status")!!),
        "keys" to Json.arr(publisher.arr("keys")!!.items.map { key ->
            val k = key as JsonValue.Obj
            Json.obj(
                "keyId" to Json.str(k.str("keyId")!!),
                "keys" to Json.arr(k.arr("keys")!!.items.map {
                    val a = it as JsonValue.Obj
                    Json.obj("alg" to Json.str(a.str("alg")!!), "publicKey" to Json.str(a.str("publicKey")!!))
                }),
                "notBefore" to Json.str(k.str("notBefore")!!),
                "notAfter" to Json.str(k.str("notAfter")!!),
                "delegatedBy" to k.str("delegatedBy")?.let { Json.str(it) },
            )
        }),
        "scopes" to Json.arr(publisher.arr("scopes")!!.items.map { scope ->
            val s = scope as JsonValue.Obj
            if (s.str("type") == "bbox") Json.obj("type" to Json.str("bbox"), "bounds" to s["bounds"])
            else Json.obj("type" to Json.str("fips"), "codes" to s["codes"])
        }),
        "capabilities" to publisher["capabilities"],
        "witnessRequired" to Json.bool(publisher.bool("witnessRequired") == true),
    )

    private fun revocationsPayload(doc: JsonValue.Obj) = Json.stringify(
        Json.obj(
            "_type" to Json.str(doc.str("_type")!!),
            "specVersion" to doc["specVersion"],
            "version" to doc["version"],
            "publishedAt" to Json.str(doc.str("publishedAt")!!),
            "revoked" to Json.arr(doc.arr("revoked")!!.items.map {
                val e = it as JsonValue.Obj
                Json.obj(
                    "keyId" to Json.str(e.str("keyId")!!),
                    "revokedAt" to Json.str(e.str("revokedAt")!!),
                    "reason" to Json.str(e.str("reason")!!),
                    "invalidatesSignedAfter" to e.str("invalidatesSignedAfter")?.let { value -> Json.str(value) },
                )
            }),
            "signatures" to pairs(doc),
        ),
    ).toByteArray(Charsets.UTF_8)

    private fun catalogPayload(doc: JsonValue.Obj) = Json.stringify(
        Json.obj(
            "_type" to Json.str(doc.str("_type")!!),
            "specVersion" to doc["specVersion"],
            "version" to doc["version"],
            "publishedAt" to Json.str(doc.str("publishedAt")!!),
            "expires" to Json.str(doc.str("expires")!!),
            "directory" to fileRef(doc.obj("directory")!!, version = true),
            "revocations" to fileRef(doc.obj("revocations")!!, version = true),
            "areasIndex" to doc.obj("areasIndex")?.let { fileRef(it, version = false) },
            "areas" to Json.arr(doc.arr("areas")!!.items.map { areaValue ->
                val area = areaValue as JsonValue.Obj
                Json.obj(
                    "areaId" to Json.str(area.str("areaId")!!),
                    "packId" to Json.str(area.str("packId")!!),
                    "publisherId" to Json.str(area.str("publisherId")!!),
                    "sequence" to area["sequence"],
                    "manifest" to fileRef(area.obj("manifest")!!, version = false),
                    "overlays" to Json.arr(area.arr("overlays")!!.items.map {
                        val overlay = it as JsonValue.Obj
                        Json.obj(
                            "overlayId" to Json.str(overlay.str("overlayId")!!),
                            "sequence" to overlay["sequence"],
                            "sha256" to Json.str(overlay.str("sha256")!!),
                            "bytes" to overlay["bytes"],
                        )
                    }),
                )
            }),
            "mirrors" to fileRef(doc.obj("mirrors")!!, version = false),
            "signatures" to pairs(doc),
        ),
    ).toByteArray(Charsets.UTF_8)

    private fun fileRef(ref: JsonValue.Obj, version: Boolean) = if (version) {
        Json.obj("version" to ref["version"], "sha256" to Json.str(ref.str("sha256")!!), "bytes" to ref["bytes"])
    } else {
        Json.obj("sha256" to Json.str(ref.str("sha256")!!), "bytes" to ref["bytes"])
    }

    private fun mirrorsPayload(doc: JsonValue.Obj) = Json.stringify(
        Json.obj(
            "_type" to Json.str(doc.str("_type")!!),
            "specVersion" to doc["specVersion"],
            "version" to doc["version"],
            "publishedAt" to Json.str(doc.str("publishedAt")!!),
            "expires" to Json.str(doc.str("expires")!!),
            "newestCatalogVersion" to doc["newestCatalogVersion"],
            "mirrors" to Json.arr(doc.arr("mirrors")!!.items.map {
                val entry = it as JsonValue.Obj
                Json.obj(
                    "url" to Json.str(entry.str("url")!!),
                    "status" to Json.str(entry.str("status")!!),
                    "reason" to entry.str("reason")?.let { value -> Json.str(value) },
                    "latencyMs" to entry["latencyMs"],
                    "catalogVersion" to entry["catalogVersion"],
                    "checkedAt" to Json.str(entry.str("checkedAt")!!),
                )
            }),
            "signatures" to pairs(doc),
        ),
    ).toByteArray(Charsets.UTF_8)

    private fun overlayPayload(doc: JsonValue.Obj) = Json.stringify(
        Json.obj(
            "_type" to Json.str(doc.str("_type")!!),
            "specVersion" to doc["specVersion"],
            "overlayId" to Json.str(doc.str("overlayId")!!),
            "packId" to Json.str(doc.str("packId")!!),
            "baseSequenceMin" to doc["baseSequenceMin"],
            "publisherId" to Json.str(doc.str("publisherId")!!),
            "sequence" to doc["sequence"],
            "publishedAt" to Json.str(doc.str("publishedAt")!!),
            "expires" to Json.str(doc.str("expires")!!),
            "operations" to Json.arr(doc.arr("operations")!!.items.map { canonicalOperation(it as JsonValue.Obj) }),
            "signatures" to pairs(doc),
        ),
    ).toByteArray(Charsets.UTF_8)

    private fun canonicalOperation(operation: JsonValue.Obj): JsonValue.Obj = when (operation.str("op")) {
        "upsert-point" -> {
            val point = operation.obj("point")!!
            Json.obj(
                "op" to Json.str("upsert-point"),
                "point" to Json.obj(
                    "id" to Json.str(point.str("id")!!),
                    "name" to point.str("name")?.let { Json.str(it) },
                    "coordinates" to point["coordinates"],
                    "kind" to Json.str(point.str("kind")!!),
                    "sourceId" to point.str("sourceId")?.let { Json.str(it) },
                ),
            )
        }
        "retire-point" -> Json.obj("op" to Json.str("retire-point"), "id" to Json.str(operation.str("id")!!))
        else -> Json.obj(
            "op" to Json.str("replace-zone"),
            "zoneId" to Json.str(operation.str("zoneId")!!),
            "file" to Json.obj(
                "path" to Json.str(operation.obj("file")!!.str("path")!!),
                "bytes" to operation.obj("file")!!["bytes"],
                "sha256" to Json.str(operation.obj("file")!!.str("sha256")!!),
            ),
        )
    }
}
