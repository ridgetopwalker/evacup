/*
 * Copyright 2026 RidgetopWalker LLC
 * Licensed under the Apache License, Version 2.0.
 */
package com.ridgetopwalker.evacup.core.pack

import com.ridgetopwalker.evacup.core.PackManifest
import java.security.KeyFactory
import java.security.PublicKey
import java.security.Signature
import java.security.spec.X509EncodedKeySpec
import java.util.Base64

data class TrustedAlgorithmKey(val alg: String, val publicKey: String)
data class TrustedHybridKey(val keyId: String, val keys: List<TrustedAlgorithmKey>)

/**
 * Hybrid verifier. A key is valid only when every algorithm listed for it
 * verifies. ML-DSA-65 is checked with the injected verifier so :core stays
 * free of a hard BouncyCastle runtime dependency.
 */
fun interface MlDsa65Verifier {
    fun verify(publicKey: ByteArray, payload: ByteArray, signature: ByteArray): Boolean
}

object HybridVerifier {
    fun create(
        trustedKeys: List<TrustedHybridKey>,
        ed25519Provider: java.security.Provider? = null,
        mlDsa: MlDsa65Verifier? = null,
    ): HybridPackVerifier {
        return HybridPackVerifier { payload, manifest ->
            verifySignatures(trustedKeys, payload, manifest.signatures ?: emptyList(), ed25519Provider, mlDsa)
        }
    }

    /** Verify a signed payload without constructing a pack manifest. */
    fun verifySignatures(
        trustedKeys: List<TrustedHybridKey>,
        payload: ByteArray,
        signatures: List<com.ridgetopwalker.evacup.core.PackMultiSignature>,
        ed25519Provider: java.security.Provider? = null,
        mlDsa: MlDsa65Verifier? = null,
    ): Boolean {
        if (signatures.isEmpty()) return false
        if (trustedKeys.map { it.keyId }.toSet().size != trustedKeys.size) return false
        val byId = trustedKeys.associateBy { it.keyId }
        val grouped = signatures.groupBy { it.keyId }
        var anyValid = false
        for ((keyId, group) in grouped) {
            val trusted = byId[keyId] ?: continue
            var allPassed = trusted.keys.isNotEmpty()
            for (algorithm in trusted.keys) {
                val match = group.firstOrNull { it.alg == algorithm.alg }
                if (match == null || match.value.isEmpty()) {
                    allPassed = false
                    break
                }
                val ok = when (algorithm.alg) {
                    "Ed25519" -> verifyEd25519(algorithm.publicKey, payload, match.value, ed25519Provider)
                    "ML-DSA-65" -> {
                        val verifier = mlDsa
                        if (verifier == null) {
                            false
                        } else {
                            try {
                                verifier.verify(
                                    Base64.getDecoder().decode(algorithm.publicKey),
                                    payload,
                                    Base64.getDecoder().decode(match.value),
                                )
                            } catch (_: Exception) {
                                false
                            }
                        }
                    }
                    else -> false
                }
                if (!ok) {
                    allPassed = false
                    break
                }
            }
            if (allPassed) anyValid = true
        }
        return anyValid
    }

    private fun verifyEd25519(
        spkiBase64: String, payload: ByteArray, value: String, provider: java.security.Provider?,
    ): Boolean {
        return try {
            val keyFactory = if (provider != null) KeyFactory.getInstance("Ed25519", provider)
            else KeyFactory.getInstance("Ed25519")
            val key: PublicKey = keyFactory.generatePublic(X509EncodedKeySpec(Base64.getDecoder().decode(spkiBase64)))
            val sigBytes = Base64.getDecoder().decode(value)
            if (sigBytes.size != 64) return false
            val verifier = if (provider != null) Signature.getInstance("Ed25519", provider)
            else Signature.getInstance("Ed25519")
            verifier.initVerify(key)
            verifier.update(payload)
            verifier.verify(sigBytes)
        } catch (_: Exception) {
            false
        }
    }
}
