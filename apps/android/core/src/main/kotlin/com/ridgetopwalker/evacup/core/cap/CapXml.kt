/*
 * Copyright 2026 RidgetopWalker LLC
 * Licensed under the Apache License, Version 2.0.
 */
package com.ridgetopwalker.evacup.core.cap

import com.ridgetopwalker.evacup.core.CapXmlParseOptions

/**
 * Deliberately small, safe XML reader for OASIS CAP 1.2 alert documents.
 *
 * Why not use the platform's general XML parser?
 * General XML parsers carry DTD and external-entity machinery that can be
 * abused (billion-laughs expansion, local file or network fetches). Official
 * tsunami bulletins (NTWC CAP XML) only need elements, text, CDATA, comments,
 * processing instructions, and the 5 predefined XML entities plus numeric
 * character references. Any <!DOCTYPE or unknown entity fails closed.
 */
internal object CapXml {
    data class Element(
        val name: String,
        val text: MutableList<String> = mutableListOf(),
        val children: MutableList<Element> = mutableListOf(),
    )

    private const val XML_NAME = "[A-Za-z_][\\w.-]*(?::[A-Za-z_][\\w.-]*)?"
    private val startTagRegex = Regex(
        "<(" + XML_NAME + ")((?:\\s+" + XML_NAME + "\\s*=\\s*(?:\"[^\"<]*\"|'[^'<]*'))*)\\s*(/?)>"
    )
    private val endTagRegex = Regex("</(" + XML_NAME + ")\\s*>")
    private val attributeRegex = Regex("(" + XML_NAME + ")\\s*=\\s*(?:\"([^\"]*)\"|'([^']*)')")
    private val entityRegex = Regex("&(?:#x[0-9a-fA-F]+;|#\\d+;|[A-Za-z]+;)?")

    private val predefinedEntities = mapOf(
        "amp" to "&",
        "lt" to "<",
        "gt" to ">",
        "quot" to "\"",
        "apos" to "'",
    )

    /** XML 1.0 Char production: tab, LF, CR, and allowed Unicode scalar ranges. */
    private fun validXmlCodePoint(cp: Int): Boolean =
        cp == 9 || cp == 10 || cp == 13
            || (cp in 0x20..0xD7FF)
            || (cp in 0xE000..0xFFFD)
            || (cp in 0x10000..0x10FFFF)

    private fun decodeEntities(text: String): String {
        return entityRegex.replace(text) { match ->
            val entity = match.value
            if (entity.startsWith("&#")) {
                val hex = entity.startsWith("&#x")
                val digits = entity.substring(if (hex) 3 else 2, entity.length - 1)
                val cp = digits.toIntOrNull(if (hex) 16 else 10)
                    ?: throw IllegalArgumentException("Invalid XML entity")
                if (!validXmlCodePoint(cp)) throw IllegalArgumentException("Invalid XML entity")
                String(Character.toChars(cp))
            } else if (entity.length >= 3 && entity.endsWith(";")) {
                predefinedEntities[entity.substring(1, entity.length - 1)]
                    ?: throw IllegalArgumentException("Invalid XML entity")
            } else {
                throw IllegalArgumentException("Invalid XML entity")
            }
        }
    }

    fun parseXml(source: String, options: CapXmlParseOptions = CapXmlParseOptions()): Element {
        if (options.maxInputChars < 0 || options.maxElements < 0 || options.maxDepth < 0) {
            throw IllegalArgumentException("XML limits must be nonnegative safe integers")
        }
        if (source.length > options.maxInputChars) {
            throw IllegalArgumentException("XML input length limit exceeded")
        }
        val stripped = if (source.startsWith("\uFEFF")) source.substring(1) else source
        val xml = stripped.replace("\r\n", "\n").replace("\r", "\n")

        // Verify every Unicode code point (including surrogate pairs) is legal XML 1.0.
        var idx = 0
        while (idx < xml.length) {
            val cp = xml.codePointAt(idx)
            if (!validXmlCodePoint(cp)) throw IllegalArgumentException("Invalid XML character")
            idx += Character.charCount(cp)
        }

        val document = Element(name = "")
        val stack = ArrayDeque<Element>()
        stack.addLast(document)
        var elementCount = 0
        var cursor = 0

        while (cursor < xml.length) {
            val parent = stack.last()
            if (xml[cursor] != '<') {
                val next = xml.indexOf('<', cursor)
                val end = if (next == -1) xml.length else next
                val value = xml.substring(cursor, end)
                if (value.contains("]]>") || (parent === document && value.any { !it.isWhitespace() })) {
                    throw IllegalArgumentException("Unexpected XML text")
                }
                parent.text.add(decodeEntities(value))
                cursor = end
                continue
            }

            // Comments end at the first "--", which must be followed immediately by ">".
            if (xml.startsWith("<!--", cursor)) {
                val end = xml.indexOf("--", cursor + 4)
                if (end == -1 || end + 2 >= xml.length || xml[end + 2] != '>') {
                    throw IllegalArgumentException("Invalid XML comment")
                }
                cursor = end + 3
                continue
            }
            if (xml.startsWith("<?", cursor)) {
                val end = xml.indexOf("?>", cursor + 2)
                if (end == -1) throw IllegalArgumentException("Unterminated XML processing instruction")
                cursor = end + 2
                continue
            }
            if (xml.startsWith("<![CDATA[", cursor) && parent !== document) {
                val end = xml.indexOf("]]>", cursor + 9)
                if (end == -1) throw IllegalArgumentException("Unterminated XML CDATA")
                parent.text.add(xml.substring(cursor + 9, end))
                cursor = end + 3
                continue
            }
            if (xml.startsWith("</", cursor)) {
                val match = endTagRegex.matchAt(xml, cursor)
                    ?: throw IllegalArgumentException("Mismatched XML end tag")
                if (parent.name != match.groupValues[1]) {
                    throw IllegalArgumentException("Mismatched XML end tag")
                }
                stack.removeLast()
                cursor = match.range.last + 1
                continue
            }

            // Anything else starting with "<" must be a start tag; <!DOCTYPE fails here.
            val match = startTagRegex.matchAt(xml, cursor)
                ?: throw IllegalArgumentException("Invalid XML start tag or unsupported declaration")
            elementCount++
            if (elementCount > options.maxElements) {
                throw IllegalArgumentException("XML element count limit exceeded")
            }
            if (stack.size > options.maxDepth) {
                throw IllegalArgumentException("XML nesting depth limit exceeded")
            }
            val attrNames = HashSet<String>()
            for (attr in attributeRegex.findAll(match.groupValues[2])) {
                val name = attr.groupValues[1]
                if (!attrNames.add(name)) throw IllegalArgumentException("Duplicate XML attribute")
                val value = if (attr.groups[2] != null) attr.groupValues[2] else attr.groupValues[3]
                decodeEntities(value)
            }
            val element = Element(name = match.groupValues[1])
            parent.children.add(element)
            if (match.groupValues[3].isEmpty()) {
                stack.addLast(element)
            }
            cursor = match.range.last + 1
        }

        if (stack.size != 1 || document.children.size != 1) {
            throw IllegalArgumentException("XML must have one complete root element")
        }
        return document.children[0]
    }

    fun hasName(element: Element, localName: String): Boolean =
        element.name.substringAfterLast(':') == localName

    fun children(element: Element, localName: String): List<Element> =
        element.children.filter { hasName(it, localName) }

    fun elementText(element: Element, preserveWhitespace: Boolean = false): String {
        if (element.children.isNotEmpty()) {
            throw IllegalArgumentException("Unexpected nested content in " + element.name)
        }
        val text = element.text.joinToString("")
        return if (preserveWhitespace) text else text.trim()
    }

    fun field(element: Element, localName: String, preserveWhitespace: Boolean = false): String? {
        val matches = children(element, localName)
        if (matches.size > 1) throw IllegalArgumentException("Duplicate CAP field " + localName)
        return matches.firstOrNull()?.let { elementText(it, preserveWhitespace) }
    }
}
