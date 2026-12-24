/*
 * Copyright 2026 RidgetopWalker LLC
 * Licensed under the Apache License, Version 2.0.
 */
package com.ridgetopwalker.evacup.core.trust

import com.ridgetopwalker.evacup.core.pack.PackCrypto

/**
 * Root 1 is the pinned trust anchor. A self-signed `root/1.json` fetched from a
 * pack source is not independently trusted. Production schemaVersion 3 ingestion
 * fails closed until an independently configured SHA-256 fingerprint is present.
 *
 * Discovery matches packages/trust and packages/mirror: walk through root 99 and
 * fail explicitly if root 100 exists.
 */
object RootPin {
    const val DISCOVERY_LIMIT = 99

    fun normalize(pin: String): String = pin.removePrefix("sha256:").trim().lowercase()

    fun requireConfigured(pin: String?): String {
        val value = pin?.trim().orEmpty()
        if (value.isEmpty()) {
            throw TrustException("root-unpinned", "Production v3 ingestion requires a pinned root fingerprint")
        }
        val hex = normalize(value)
        if (!hex.matches(Regex("^[a-f0-9]{64}$"))) {
            throw TrustException("root-unpinned", "Pinned root fingerprint is invalid")
        }
        return hex
    }

    fun matches(rootBytes: ByteArray, pin: String): Boolean =
        PackCrypto.sha256Hex(rootBytes) == normalize(pin)

    fun assertPinned(rootBytes: ByteArray, pin: String?) {
        val configured = requireConfigured(pin)
        if (!matches(rootBytes, configured)) {
            throw TrustException("root-pin", "Root pin does not match root/1.json")
        }
    }

    /**
     * [fetch] returns bytes for a present root, or null for HTTP 404.
     * Any other failure must throw. A present root 100 is a truncated chain.
     */
    fun discoverVersions(fetch: (Int) -> ByteArray?): List<Int> {
        val versions = mutableListOf(1)
        for (version in 2..(DISCOVERY_LIMIT + 1)) {
            val bytes = fetch(version) ?: break
            if (version > DISCOVERY_LIMIT) {
                throw TrustException("root-truncated", "Root chain exceeds the discovery limit of $DISCOVERY_LIMIT")
            }
            if (bytes.isEmpty()) {
                throw TrustException("root-invalid", "Root metadata is invalid")
            }
            versions.add(version)
        }
        return versions
    }
}
