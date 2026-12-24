// Copyright 2026 RidgetopWalker LLC. Licensed under the Apache License, Version 2.0.
//
// Strict, self-contained XML parser built specifically for CAP 1.2 official alerts.
//
// Why we use a strict custom parser instead of Foundation's lenient XMLParser:
// - Rejects DOCTYPE / external entities (XXE defense-in-depth on untrusted network feeds).
// - Enforces nesting depth and size limits so a malformed feed cannot exhaust memory.
// - Rejects duplicate attributes and duplicate single-valued CAP fields rather than
//   silently choosing "first wins" or "last wins" on life-safety alert bulletins.

import Foundation

public struct XmlElement: Sendable {
    public let name: String
    public var text: [String]
    public var children: [XmlElement]

    public var localName: String {
        if let idx = name.lastIndex(of: ":") {
            return String(name[name.index(after: idx)...])
        }
        return name
    }

    public func hasName(_ expected: String) -> Bool {
        localName == expected
    }

    public func children(named expected: String) -> [XmlElement] {
        children.filter { $0.hasName(expected) }
    }

    /// Leaf element text. CAP fields never contain child elements, so nested children fail closed.
    public func elementText(preserveWhitespace: Bool = false) throws -> String {
        guard children.isEmpty else {
            throw XmlParseError("Unexpected nested content in \(name)")
        }
        let joined = text.joined()
        return preserveWhitespace ? joined : joined.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// Optional single-valued CAP field. Repeated occurrences fail closed.
    public func field(_ expected: String, preserveWhitespace: Bool = false) throws -> String? {
        let matches = children(named: expected)
        if matches.count > 1 {
            throw XmlParseError("Duplicate CAP field \(expected)")
        }
        guard let first = matches.first else { return nil }
        return try first.elementText(preserveWhitespace: preserveWhitespace)
    }
}

public struct XmlParseError: Error, LocalizedError, Sendable {
    public let message: String
    public init(_ message: String) { self.message = message }
    public var errorDescription: String? { message }
}

public enum StrictXmlParser {
    /// Default limits matching packages/core/src/cap/xml.ts.
    public static let defaultMaxBytes = 1_048_576
    public static let defaultMaxDepth = 64

    public static func parse(
        _ xml: String,
        maxBytes: Int = defaultMaxBytes,
        maxDepth: Int = defaultMaxDepth
    ) throws -> XmlElement {
        guard xml.utf8.count <= maxBytes else {
            throw XmlParseError("XML exceeds maximum size")
        }

        // Strip optional UTF-8 BOM and leading whitespace.
        var input = xml
        if input.hasPrefix("\u{FEFF}") {
            input.removeFirst()
        }

        var cursor = input.startIndex
        let end = input.endIndex

        func startsWith(_ prefix: String) -> Bool {
            input[cursor...].hasPrefix(prefix)
        }

        // Skip optional XML declaration (<?xml ... ?>).
        func skipWhitespace() {
            while cursor < end && input[cursor].isWhitespace {
                cursor = input.index(after: cursor)
            }
        }

        skipWhitespace()
        if startsWith("<?xml") {
            guard let closeRange = input[cursor...].range(of: "?>") else {
                throw XmlParseError("Unterminated XML declaration")
            }
            cursor = closeRange.upperBound
        }

        // Stack of open elements; index 0 is a synthetic document root.
        var stack: [XmlElement] = [XmlElement(name: "#document", text: [], children: [])]

        while cursor < end {
            if input[cursor] == "<" {
                if startsWith("<!--") {
                    guard let closeRange = input[cursor...].range(of: "-->") else {
                        throw XmlParseError("Unterminated XML comment")
                    }
                    cursor = closeRange.upperBound
                    continue
                }
                if startsWith("<![CDATA[") {
                    let contentStart = input.index(cursor, offsetBy: 9)
                    guard let closeRange = input[contentStart...].range(of: "]]>") else {
                        throw XmlParseError("Unterminated CDATA section")
                    }
                    if stack.count > 1 {
                        stack[stack.count - 1].text.append(String(input[contentStart..<closeRange.lowerBound]))
                    }
                    cursor = closeRange.upperBound
                    continue
                }
                if startsWith("<!") || startsWith("<?") {
                    throw XmlParseError("Unsupported XML declaration or DOCTYPE")
                }
                if startsWith("</") {
                    let nameStart = input.index(cursor, offsetBy: 2)
                    guard let gtIndex = input[nameStart...].firstIndex(of: ">") else {
                        throw XmlParseError("Unterminated closing XML tag")
                    }
                    let closeName = String(input[nameStart..<gtIndex]).trimmingCharacters(in: .whitespacesAndNewlines)
                    guard stack.count > 1, stack[stack.count - 1].name == closeName else {
                        throw XmlParseError("Mismatched closing tag </\(closeName)>")
                    }
                    let finished = stack.removeLast()
                    stack[stack.count - 1].children.append(finished)
                    cursor = input.index(after: gtIndex)
                    continue
                }

                // Opening or self-closing tag.
                let tagStart = input.index(after: cursor)
                guard let gtIndex = findTagEnd(in: input, from: tagStart) else {
                    throw XmlParseError("Unterminated XML start tag")
                }
                let rawTag = String(input[tagStart..<gtIndex])
                let isSelfClosing = rawTag.hasSuffix("/")
                let tagBody = isSelfClosing ? String(rawTag.dropLast()) : rawTag
                let (tagName, _) = try parseTagHeader(tagBody)

                if stack.count > maxDepth {
                    throw XmlParseError("XML nesting depth limit exceeded")
                }

                let element = XmlElement(name: tagName, text: [], children: [])
                if isSelfClosing {
                    stack[stack.count - 1].children.append(element)
                } else {
                    stack.append(element)
                }
                cursor = input.index(after: gtIndex)
            } else {
                let nextTag = input[cursor...].firstIndex(of: "<") ?? end
                let rawText = String(input[cursor..<nextTag])
                let decoded = try decodeEntities(rawText)
                if stack.count == 1 {
                    if !decoded.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                        throw XmlParseError("Unexpected text outside XML root element")
                    }
                } else {
                    stack[stack.count - 1].text.append(decoded)
                }
                cursor = nextTag
            }
        }

        guard stack.count == 1, stack[0].children.count == 1 else {
            throw XmlParseError("XML must have one complete root element")
        }
        return stack[0].children[0]
    }

    /// Finds the closing '>' of a start tag while respecting single- and double-quoted attribute values.
    private static func findTagEnd(in input: String, from start: String.Index) -> String.Index? {
        var idx = start
        var quote: Character? = nil
        while idx < input.endIndex {
            let ch = input[idx]
            if let q = quote {
                if ch == q { quote = nil }
            } else {
                if ch == "\"" || ch == "'" {
                    quote = ch
                } else if ch == ">" {
                    return idx
                } else if ch == "<" {
                    return nil
                }
            }
            idx = input.index(after: idx)
        }
        return nil
    }

    /// Parses tag name and validates all attributes (rejecting duplicate attribute names or malformed quotes).
    private static func parseTagHeader(_ body: String) throws -> (String, [String: String]) {
        let trimmed = body.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { throw XmlParseError("Empty XML tag name") }

        var idx = trimmed.startIndex
        while idx < trimmed.endIndex && !trimmed[idx].isWhitespace {
            idx = trimmed.index(after: idx)
        }
        let name = String(trimmed[..<idx])
        guard isValidXmlName(name) else {
            throw XmlParseError("Invalid XML tag name: \(name)")
        }

        var attributes: [String: String] = [:]
        while idx < trimmed.endIndex {
            while idx < trimmed.endIndex && trimmed[idx].isWhitespace {
                idx = trimmed.index(after: idx)
            }
            if idx == trimmed.endIndex { break }

            let attrStart = idx
            while idx < trimmed.endIndex && trimmed[idx] != "=" && !trimmed[idx].isWhitespace {
                idx = trimmed.index(after: idx)
            }
            let attrName = String(trimmed[attrStart..<idx])
            guard isValidXmlName(attrName) else {
                throw XmlParseError("Invalid XML attribute name: \(attrName)")
            }
            while idx < trimmed.endIndex && trimmed[idx].isWhitespace {
                idx = trimmed.index(after: idx)
            }
            guard idx < trimmed.endIndex && trimmed[idx] == "=" else {
                throw XmlParseError("Expected '=' after XML attribute \(attrName)")
            }
            idx = trimmed.index(after: idx)
            while idx < trimmed.endIndex && trimmed[idx].isWhitespace {
                idx = trimmed.index(after: idx)
            }
            guard idx < trimmed.endIndex && (trimmed[idx] == "\"" || trimmed[idx] == "'") else {
                throw XmlParseError("Expected quoted value for XML attribute \(attrName)")
            }
            let quote = trimmed[idx]
            idx = trimmed.index(after: idx)
            let valStart = idx
            while idx < trimmed.endIndex && trimmed[idx] != quote {
                idx = trimmed.index(after: idx)
            }
            guard idx < trimmed.endIndex else {
                throw XmlParseError("Unterminated XML attribute value for \(attrName)")
            }
            let rawVal = String(trimmed[valStart..<idx])
            idx = trimmed.index(after: idx)
            if attributes[attrName] != nil {
                throw XmlParseError("Duplicate XML attribute \(attrName)")
            }
            attributes[attrName] = try decodeEntities(rawVal)
        }
        return (name, attributes)
    }

    private static func isValidXmlName(_ name: String) -> Bool {
        guard let first = name.first, first.isLetter || first == "_" || first == ":" else { return false }
        return name.allSatisfy { $0.isLetter || $0.isNumber || $0 == "_" || $0 == "-" || $0 == "." || $0 == ":" }
    }

    /// Decodes standard XML named and numeric character references, rejecting unknown entities.
    public static func decodeEntities(_ text: String) throws -> String {
        guard text.contains("&") else { return text }
        var result = ""
        result.reserveCapacity(text.count)
        var idx = text.startIndex
        while idx < text.endIndex {
            if text[idx] == "&" {
                guard let semi = text[idx...].firstIndex(of: ";") else {
                    throw XmlParseError("Unterminated XML entity")
                }
                let entity = String(text[text.index(after: idx)..<semi])
                switch entity {
                case "amp": result.append("&")
                case "lt": result.append("<")
                case "gt": result.append(">")
                case "quot": result.append("\"")
                case "apos": result.append("'")
                default:
                    if entity.hasPrefix("#x") || entity.hasPrefix("#X") {
                        guard let code = UInt32(entity.dropFirst(2), radix: 16),
                              let scalar = UnicodeScalar(code) else {
                            throw XmlParseError("Invalid hex XML entity &\(entity);")
                        }
                        result.append(Character(scalar))
                    } else if entity.hasPrefix("#") {
                        guard let code = UInt32(entity.dropFirst(1), radix: 10),
                              let scalar = UnicodeScalar(code) else {
                            throw XmlParseError("Invalid numeric XML entity &\(entity);")
                        }
                        result.append(Character(scalar))
                    } else {
                        throw XmlParseError("Unknown XML entity &\(entity);")
                    }
                }
                idx = text.index(after: semi)
            } else {
                result.append(text[idx])
                idx = text.index(after: idx)
            }
        }
        return result
    }
}
