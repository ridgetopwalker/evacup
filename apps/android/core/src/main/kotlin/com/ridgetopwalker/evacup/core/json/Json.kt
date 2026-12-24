/*
 * Copyright 2026 RidgetopWalker LLC
 * Licensed under the Apache License, Version 2.0.
 */
package com.ridgetopwalker.evacup.core.json

/**
 * Self-contained RFC 8259 JSON parser and JavaScript-compatible serializer.
 *
 * Why a custom zero-dependency JSON implementation in :core?
 * 1. Keeping :core free of external libraries avoids version clashes between
 *    JVM unit tests and Android builds.
 * 2. Both CAP alert deduplication (FNV-1a 64 over normalized JSON) and Ed25519
 *    pack manifest signing (packSignaturePayload) hash the exact UTF-8 bytes
 *    produced by JavaScript's JSON.stringify. Preserving LinkedHashMap insertion
 *    order and matching JS number formatting (for example "0" instead of "0.0")
 *    guarantees byte-for-byte parity with @evacup/core.
 */
sealed class JsonValue {
    data object Null : JsonValue()
    data class Bool(val value: Boolean) : JsonValue()
    class Num(val value: Double, val raw: String? = null) : JsonValue() {
        override fun equals(other: Any?): Boolean = other is Num && value == other.value
        override fun hashCode(): Int = value.hashCode()
        override fun toString(): String = "Num(" + value + ")"
        val asLong: Long?
            get() {
                if (!value.isFinite()) return null
                val l = value.toLong()
                return if (l.toDouble() == value) l else null
            }
        val asInt: Int?
            get() {
                val l = asLong ?: return null
                return if (l in Int.MIN_VALUE..Int.MAX_VALUE) l.toInt() else null
            }
    }
    data class Str(val value: String) : JsonValue()
    data class Arr(val items: List<JsonValue>) : JsonValue()
    data class Obj(val fields: LinkedHashMap<String, JsonValue>) : JsonValue() {
        operator fun get(key: String): JsonValue? = fields[key]
        fun containsKey(key: String): Boolean = fields.containsKey(key)
        fun str(key: String): String? = (fields[key] as? Str)?.value
        fun num(key: String): Double? = (fields[key] as? Num)?.value
        fun bool(key: String): Boolean? = (fields[key] as? Bool)?.value
        fun obj(key: String): Obj? = fields[key] as? Obj
        fun arr(key: String): Arr? = fields[key] as? Arr
    }
}

object Json {
    fun parse(input: String): JsonValue {
        val parser = Parser(input)
        val value = parser.parseValue()
        parser.skipWhitespace()
        if (!parser.eof()) throw IllegalArgumentException("Unexpected trailing JSON content at " + parser.pos)
        return value
    }

    /**
     * Serializes a JsonValue to compact JSON matching JavaScript's JSON.stringify
     * (no extra spaces, keys emitted in insertion order, integer-valued numbers
     * emitted without a ".0" suffix).
     */
    fun stringify(value: JsonValue): String {
        val sb = StringBuilder()
        writeValue(value, sb)
        return sb.toString()
    }

    fun obj(vararg pairs: Pair<String, JsonValue?>): JsonValue.Obj {
        val map = LinkedHashMap<String, JsonValue>()
        for ((k, v) in pairs) {
            // Matching JS JSON.stringify: undefined (null Kotlin Pair value) omits the key.
            if (v != null) map[k] = v
        }
        return JsonValue.Obj(map)
    }

    fun arr(items: List<JsonValue>): JsonValue.Arr = JsonValue.Arr(items)
    fun str(value: String): JsonValue.Str = JsonValue.Str(value)
    fun num(value: Double): JsonValue.Num = JsonValue.Num(value)
    fun num(value: Int): JsonValue.Num = JsonValue.Num(value.toDouble())
    fun num(value: Long): JsonValue.Num = JsonValue.Num(value.toDouble())
    fun bool(value: Boolean): JsonValue.Bool = JsonValue.Bool(value)

    private fun writeValue(value: JsonValue, sb: StringBuilder) {
        when (value) {
            is JsonValue.Null -> sb.append("null")
            is JsonValue.Bool -> sb.append(if (value.value) "true" else "false")
            is JsonValue.Num -> sb.append(formatJsNumber(value.value))
            is JsonValue.Str -> writeString(value.value, sb)
            is JsonValue.Arr -> {
                sb.append('[')
                for (i in value.items.indices) {
                    if (i > 0) sb.append(',')
                    writeValue(value.items[i], sb)
                }
                sb.append(']')
            }
            is JsonValue.Obj -> {
                sb.append('{')
                var first = true
                for ((k, v) in value.fields) {
                    if (!first) sb.append(',')
                    first = false
                    writeString(k, sb)
                    sb.append(':')
                    writeValue(v, sb)
                }
                sb.append('}')
            }
        }
    }

    private fun formatJsNumber(v: Double): String {
        if (!v.isFinite()) return "null"
        if (v == 0.0) return "0" // handles -0.0 like JS JSON.stringify
        val asLong = v.toLong()
        if (asLong.toDouble() == v && asLong in -9_007_199_254_740_991L..9_007_199_254_740_991L) {
            return asLong.toString()
        }
        val s = v.toString()
        return if (s.endsWith(".0")) s.dropLast(2) else s.replace("E", "e")
    }

    private fun writeString(s: String, sb: StringBuilder) {
        sb.append('"')
        for (ch in s) {
            when (ch) {
                '"' -> sb.append("\\\"")
                '\\' -> sb.append("\\\\")
                '\b' -> sb.append("\\b")
                '\u000C' -> sb.append("\\f")
                '\n' -> sb.append("\\n")
                '\r' -> sb.append("\\r")
                '\t' -> sb.append("\\t")
                else -> {
                    val code = ch.code
                    if (code < 0x20) {
                        sb.append("\\u")
                        sb.append(code.toString(16).padStart(4, '0'))
                    } else {
                        sb.append(ch)
                    }
                }
            }
        }
        sb.append('"')
    }

    private class Parser(private val src: String) {
        var pos: Int = 0
        fun eof(): Boolean = pos >= src.length

        fun skipWhitespace() {
            while (pos < src.length) {
                when (src[pos]) {
                    ' ', '\t', '\r', '\n' -> pos++
                    else -> return
                }
            }
        }

        fun parseValue(): JsonValue {
            skipWhitespace()
            if (eof()) throw IllegalArgumentException("Unexpected end of JSON")
            return when (src[pos]) {
                '{' -> parseObject()
                '[' -> parseArray()
                '"' -> JsonValue.Str(parseString())
                't' -> parseLiteral("true", JsonValue.Bool(true))
                'f' -> parseLiteral("false", JsonValue.Bool(false))
                'n' -> parseLiteral("null", JsonValue.Null)
                '-', in '0'..'9' -> parseNumber()
                else -> throw IllegalArgumentException("Unexpected character '" + src[pos] + "' at " + pos)
            }
        }

        private fun parseLiteral(expected: String, result: JsonValue): JsonValue {
            if (!src.startsWith(expected, pos)) {
                throw IllegalArgumentException("Expected '" + expected + "' at " + pos)
            }
            pos += expected.length
            return result
        }

        private fun parseObject(): JsonValue.Obj {
            pos++ // '{'
            val map = LinkedHashMap<String, JsonValue>()
            skipWhitespace()
            if (!eof() && src[pos] == '}') {
                pos++
                return JsonValue.Obj(map)
            }
            while (true) {
                skipWhitespace()
                if (eof() || src[pos] != '"') throw IllegalArgumentException("Expected string key at " + pos)
                val key = parseString()
                skipWhitespace()
                if (eof() || src[pos] != ':') throw IllegalArgumentException("Expected ':' at " + pos)
                pos++
                val value = parseValue()
                map[key] = value
                skipWhitespace()
                if (eof()) throw IllegalArgumentException("Unterminated JSON object")
                when (src[pos]) {
                    ',' -> pos++
                    '}' -> {
                        pos++
                        return JsonValue.Obj(map)
                    }
                    else -> throw IllegalArgumentException("Expected ',' or '}' at " + pos)
                }
            }
        }

        private fun parseArray(): JsonValue.Arr {
            pos++ // '['
            val list = ArrayList<JsonValue>()
            skipWhitespace()
            if (!eof() && src[pos] == ']') {
                pos++
                return JsonValue.Arr(list)
            }
            while (true) {
                list.add(parseValue())
                skipWhitespace()
                if (eof()) throw IllegalArgumentException("Unterminated JSON array")
                when (src[pos]) {
                    ',' -> pos++
                    ']' -> {
                        pos++
                        return JsonValue.Arr(list)
                    }
                    else -> throw IllegalArgumentException("Expected ',' or ']' at " + pos)
                }
            }
        }

        private fun parseString(): String {
            pos++ // '"'
            val sb = StringBuilder()
            while (pos < src.length) {
                val ch = src[pos++]
                when {
                    ch == '"' -> return sb.toString()
                    ch == '\\' -> {
                        if (pos >= src.length) throw IllegalArgumentException("Unterminated escape")
                        when (val esc = src[pos++]) {
                            '"' -> sb.append('"')
                            '\\' -> sb.append('\\')
                            '/' -> sb.append('/')
                            'b' -> sb.append('\b')
                            'f' -> sb.append('\u000C')
                            'n' -> sb.append('\n')
                            'r' -> sb.append('\r')
                            't' -> sb.append('\t')
                            'u' -> {
                                if (pos + 4 > src.length) throw IllegalArgumentException("Invalid unicode escape")
                                val hex = src.substring(pos, pos + 4)
                                val code = hex.toIntOrNull(16)
                                    ?: throw IllegalArgumentException("Invalid unicode escape \\u" + hex)
                                sb.append(code.toChar())
                                pos += 4
                            }
                            else -> throw IllegalArgumentException("Invalid escape \\" + esc)
                        }
                    }
                    ch.code < 0x20 -> throw IllegalArgumentException("Unescaped control character in JSON string")
                    else -> sb.append(ch)
                }
            }
            throw IllegalArgumentException("Unterminated JSON string")
        }

        private fun parseNumber(): JsonValue.Num {
            val start = pos
            if (src[pos] == '-') pos++
            if (eof()) throw IllegalArgumentException("Invalid number at " + start)
            if (src[pos] == '0') {
                pos++
            } else if (src[pos] in '1'..'9') {
                while (!eof() && src[pos] in '0'..'9') pos++
            } else {
                throw IllegalArgumentException("Invalid number at " + start)
            }
            if (!eof() && src[pos] == '.') {
                pos++
                if (eof() || src[pos] !in '0'..'9') throw IllegalArgumentException("Invalid fraction at " + pos)
                while (!eof() && src[pos] in '0'..'9') pos++
            }
            if (!eof() && (src[pos] == 'e' || src[pos] == 'E')) {
                pos++
                if (!eof() && (src[pos] == '+' || src[pos] == '-')) pos++
                if (eof() || src[pos] !in '0'..'9') throw IllegalArgumentException("Invalid exponent at " + pos)
                while (!eof() && src[pos] in '0'..'9') pos++
            }
            val raw = src.substring(start, pos)
            val parsed = raw.toDoubleOrNull() ?: throw IllegalArgumentException("Invalid number '" + raw + "'")
            return JsonValue.Num(parsed, raw)
        }
    }
}
