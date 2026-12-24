/*
 * Copyright 2026 RidgetopWalker LLC
 * Licensed under the Apache License, Version 2.0.
 */
package com.ridgetopwalker.evacup.core.trust

import com.ridgetopwalker.evacup.core.Validation
import com.ridgetopwalker.evacup.core.json.Json
import com.ridgetopwalker.evacup.core.json.JsonValue
import com.ridgetopwalker.evacup.core.PackManifest
import com.ridgetopwalker.evacup.core.PackMultiSignature
import com.ridgetopwalker.evacup.core.pack.HybridVerifier
import com.ridgetopwalker.evacup.core.pack.TrustedAlgorithmKey
import com.ridgetopwalker.evacup.core.pack.TrustedHybridKey
import org.bouncycastle.jce.provider.BouncyCastleProvider

/**
 * Replays trust golden vectors with the same fail-closed rules as @evacup/trust.
 * Canonical payloads use the same fixed field order as the TypeScript package.
 */
object TrustVerifier {
    fun evaluate(input: JsonValue.Obj, now: String): Boolean {
        return try {
            when (input.str("kind")) {
                "root" -> verifyRoot(input.obj("document")!!, now)
                "root-rotation" -> verifyRootRotation(input.obj("current")!!, input.obj("next")!!, now)
                "directory" -> verifySigned(input.obj("document")!!, input.obj("root")!!, "directory", now, directoryPayload(input.obj("document")!!))
                "revocations" -> verifySigned(input.obj("document")!!, input.obj("root")!!, "directory", now, revocationsPayload(input.obj("document")!!), checkExpiry = false)
                "catalog" -> {
                    val doc = input.obj("document")!!
                    if (expired(doc.str("expires")!!, now)) return false
                    verifySigned(doc, input.obj("root")!!, "snapshot", now, catalogPayload(doc), checkExpiry = false)
                }
                "overlay" -> verifyOverlay(input, now)
                else -> false
            }
        } catch (_: Exception) {
            false
        }
    }

    private fun verifyRoot(doc: JsonValue.Obj, now: String): Boolean {
        if (doc.str("_type") != "evacup-root" || (doc["specVersion"] as? JsonValue.Num)?.asInt != 1) return false
        if (expired(doc.str("expires")!!, now)) return false
        return threshold(rootPayload(doc), signatures(doc), keysFromRoot(doc), role(doc, "root"))
    }

    private fun verifyRootRotation(current: JsonValue.Obj, next: JsonValue.Obj, now: String): Boolean {
        val currentVersion = (current["version"] as JsonValue.Num).asInt!!
        val nextVersion = (next["version"] as JsonValue.Num).asInt!!
        if (nextVersion != currentVersion + 1) return false
        if (expired(next.str("expires")!!, now)) return false
        val payload = rootPayload(next)
        return threshold(payload, signatures(next), keysFromRoot(current), role(current, "root"))
            && threshold(payload, signatures(next), keysFromRoot(next), role(next, "root"))
    }

    private fun verifySigned(
        doc: JsonValue.Obj, root: JsonValue.Obj, roleName: String, now: String, payload: ByteArray, checkExpiry: Boolean = true,
    ): Boolean {
        if (checkExpiry && doc.str("expires") != null && expired(doc.str("expires")!!, now)) return false
        return threshold(payload, signatures(doc), keysFromRoot(root), role(root, roleName))
    }

    private fun verifyOverlay(input: JsonValue.Obj, now: String): Boolean {
        val overlay = input.obj("document")!!
        val directory = input.obj("directory")!!
        val revocations = input.obj("revocations")!!
        val baseSequence = (input["baseSequence"] as JsonValue.Num).asInt!!
        if (expired(overlay.str("expires")!!, now)) return false
        val minBase = (overlay["baseSequenceMin"] as JsonValue.Num).asInt!!
        if (minBase > baseSequence) return false
        val publisherId = overlay.str("publisherId")!!
        val publisher = directory.arr("publishers")!!.items.map { it as JsonValue.Obj }
            .firstOrNull { it.str("publisherId") == publisherId } ?: return false
        val revoked = revocations.arr("revoked")!!.items.map { (it as JsonValue.Obj).str("keyId") }.toSet()
        val keys = publisher.arr("keys")!!.items.map { keyObj ->
            val o = keyObj as JsonValue.Obj
            TrustedHybridKey(
                o.str("keyId")!!,
                o.arr("keys")!!.items.map {
                    val a = it as JsonValue.Obj
                    TrustedAlgorithmKey(a.str("alg")!!, a.str("publicKey")!!)
                },
            )
        }
        if (signatures(overlay).any { revoked.contains(it.keyId) }) return false
        val dummy = PackManifest(
            schemaVersion = 3, packId = overlay.str("packId")!!, region = "overlay", builtAt = overlay.str("publishedAt")!!,
            sources = emptyList(), files = emptyList(),
            signature = com.ridgetopwalker.evacup.core.PackSignature("Ed25519", signatures(overlay).first().keyId, "x"),
            signatures = signatures(overlay),
        )
        if (!HybridVerifier.create(keys, BouncyCastleProvider(), mlDsaVerifier()).verify(overlayPayload(overlay), dummy)) {
            return false
        }
        val bounds = ((publisher.arr("scopes")!!.items.first() as JsonValue.Obj).arr("bounds"))
        for (op in overlay.arr("operations")!!.items) {
            val operation = op as JsonValue.Obj
            if (operation.str("op") == "upsert-point") {
                val coords = (operation.obj("point")!!.arr("coordinates")!!).items
                val lng = (coords[0] as JsonValue.Num).value
                val lat = (coords[1] as JsonValue.Num).value
                if (bounds != null) {
                    val west = (bounds.items[0] as JsonValue.Num).value
                    val south = (bounds.items[1] as JsonValue.Num).value
                    val east = (bounds.items[2] as JsonValue.Num).value
                    val north = (bounds.items[3] as JsonValue.Num).value
                    if (lng < west || lng > east || lat < south || lat > north) return false
                }
            }
        }
        return true
    }

    private fun mlDsaVerifier() = com.ridgetopwalker.evacup.core.pack.MlDsa65Verifier { pk, payload, sig ->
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
        val role = root.obj("roles")!!.obj(name)!!
        return role.arr("keyIds")!!.items.map { (it as JsonValue.Str).value } to (role["threshold"] as JsonValue.Num).asInt!!
    }

    private fun keysFromRoot(root: JsonValue.Obj): List<TrustedHybridKey> {
        val keys = root.obj("keys")!!
        return keys.fields.map { (keyId, value) ->
            val record = value as JsonValue.Obj
            TrustedHybridKey(
                keyId,
                record.arr("keys")!!.items.map {
                    val o = it as JsonValue.Obj
                    TrustedAlgorithmKey(o.str("alg")!!, o.str("publicKey")!!)
                },
            )
        }
    }

    private fun threshold(
        payload: ByteArray, signatures: List<PackMultiSignature>, keys: List<TrustedHybridKey>, role: Pair<List<String>, Int>,
    ): Boolean {
        val allowed = keys.filter { role.first.contains(it.keyId) }
        val dummy = PackManifest(
            schemaVersion = 3, packId = "trust", region = "trust", builtAt = "2027-01-01T00:00:00Z",
            sources = emptyList(), files = emptyList(),
            signature = com.ridgetopwalker.evacup.core.PackSignature("Ed25519", "trust", "x"),
            signatures = signatures,
        )
        val valid = allowed.count { key ->
            HybridVerifier.create(listOf(key), BouncyCastleProvider(), mlDsaVerifier())
                .verify(payload, dummy.copy(signatures = signatures.filter { it.keyId == key.keyId }))
        }
        return valid >= role.second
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
                    "root" to roleJson("root"),
                    "directory" to roleJson("directory"),
                    "snapshot" to roleJson("snapshot"),
                    "timestamp" to roleJson("timestamp"),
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

    private fun directoryPayload(doc: JsonValue.Obj) = Json.stringify(doc).toByteArray() // replaced below if needed
        .let { canonicalDirectory(doc) }

    private fun canonicalDirectory(doc: JsonValue.Obj): ByteArray {
        // Rebuild with the TypeScript field order so signatures verify.
        return Json.stringify(
            Json.obj(
                "_type" to Json.str(doc.str("_type")!!),
                "specVersion" to doc["specVersion"],
                "version" to doc["version"],
                "publishedAt" to Json.str(doc.str("publishedAt")!!),
                "expires" to Json.str(doc.str("expires")!!),
                "publishers" to doc["publishers"],
                "witnesses" to doc["witnesses"],
                "mirrors" to doc["mirrors"],
                "signatures" to pairs(doc),
            ),
        ).toByteArray(Charsets.UTF_8)
    }

    private fun revocationsPayload(doc: JsonValue.Obj) = Json.stringify(
        Json.obj(
            "_type" to Json.str(doc.str("_type")!!),
            "specVersion" to doc["specVersion"],
            "version" to doc["version"],
            "publishedAt" to Json.str(doc.str("publishedAt")!!),
            "revoked" to doc["revoked"],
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
            "directory" to doc["directory"],
            "revocations" to doc["revocations"],
            "areas" to doc["areas"],
            "mirrors" to doc["mirrors"],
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
            "operations" to doc["operations"],
            "signatures" to pairs(doc),
        ),
    ).toByteArray(Charsets.UTF_8)
}
