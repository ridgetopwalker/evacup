/*
 * Copyright 2026 RidgetopWalker LLC
 * Licensed under the Apache License, Version 2.0.
 */
package com.ridgetopwalker.evacup.core.areas

/**
 * Ordered pack download sources. The default is today's single origin so
 * behavior with one source stays unchanged. A source that fails signature,
 * hash, sequence, or expiry checks is marked bad for the session.
 */
class PackSourceList(
    sources: List<String> = listOf(DEFAULT_PACK_BASE_URL),
) {
    companion object {
        const val DEFAULT_PACK_BASE_URL = "https://app.evacup.app/packs"
    }

    private val ordered = sources.map { it.trimEnd('/') }.filter { it.isNotEmpty() }.ifEmpty {
        listOf(DEFAULT_PACK_BASE_URL)
    }
    private val bad = linkedSetOf<String>()

    fun sources(): List<String> = ordered.filter { it !in bad }

    fun markBad(source: String) {
        bad.add(source.trimEnd('/'))
    }
}
