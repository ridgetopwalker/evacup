/*
 * Copyright 2026 RidgetopWalker LLC
 * Licensed under the Apache License, Version 2.0.
 */
package com.ridgetopwalker.evacup.core.areas

object PackUrls {
    private const val HEX = "0123456789ABCDEF"

    fun catalog(base: String): String = base.trimEnd('/') + "/index.json"

    /** Preliminary downloads must never rewrite the staged manifest. */
    fun isPreliminaryPackFile(path: String): Boolean =
        path.isNotBlank() && path.lowercase() != "manifest.json"

    fun packBase(base: String, entry: AreaIndexEntry): String {
        val dir = entry.dir?.takeUnless { it.isBlank() } ?: entry.areaId
        require("://" !in dir) { "Absolute pack directory" }
        val folder = dir.removePrefix("/").removePrefix("packs/").removeSuffix("/")
        return file(base.trimEnd('/'), folder)
    }

    /** Encode raw path segments once, preserving only separators and RFC 3986 unreserved bytes. */
    fun file(packBase: String, path: String): String {
        require('\\' !in path) { "Backslash in pack path" }
        return path.split('/').joinToString("/", prefix = "$packBase/") { segment ->
            require(segment.isNotEmpty() && segment != "." && segment != "..") { "Invalid pack path segment" }
            encodeSegment(segment)
        }
    }

    private fun encodeSegment(segment: String): String = buildString {
        for (byte in segment.toByteArray(Charsets.UTF_8)) {
            val value = byte.toInt() and 0xff
            val char = value.toChar()
            if (char in 'A'..'Z' || char in 'a'..'z' || char in '0'..'9' || char in "-._~") {
                append(char)
            } else {
                append('%').append(HEX[value shr 4]).append(HEX[value and 15])
            }
        }
    }
}
