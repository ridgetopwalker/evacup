// Copyright 2026 RidgetopWalker LLC. Licensed under the Apache License, Version 2.0.
//
// Official alert parsing and lifecycle folding for EvacUp.
//
// Normalizes both CAP 1.2 XML (National Tsunami Warning Center / NTWC) and
// National Weather Service (NWS) GeoJSON API alerts into one CapAlert shape,
// computes a 64-bit FNV-1a deduplication fingerprint, and folds Update/Cancel/Expiry
// sequences into the set of currently active alerts.
//
// Validation is intentionally strict: guessing at a malformed official alert's
// meaning is worse than reporting it as unreadable.

import Foundation

public struct CapXmlParseOptions: Sendable {
    public let preserveOfficialText: Bool
    public let maxBytes: Int
    public let maxDepth: Int

    public init(
        preserveOfficialText: Bool = false,
        maxBytes: Int = StrictXmlParser.defaultMaxBytes,
        maxDepth: Int = StrictXmlParser.defaultMaxDepth
    ) {
        self.preserveOfficialText = preserveOfficialText
        self.maxBytes = maxBytes
        self.maxDepth = maxDepth
    }
}

public enum CapParser {
    private struct InvalidField: Error {
        let path: String
        let message: String
    }

    private static let decimalRegex = try! NSRegularExpression(pattern: #"^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$"#)
    private static let ugcZoneRegex = try! NSRegularExpression(
        pattern: #"^(?:https://api\.weather\.gov/zones/[a-z]+/)?([A-Z]{2}[CZ]\d{3})$"#
    )

    private static func matchesDecimal(_ text: String) -> Bool {
        let range = NSRange(text.startIndex..., in: text)
        return decimalRegex.firstMatch(in: text, range: range) != nil
    }

    private static func requiredText(_ value: String?, path: String) throws -> String {
        guard let value else { throw InvalidField(path: path, message: "Expected nonempty text") }
        let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { throw InvalidField(path: path, message: "Expected nonempty text") }
        return trimmed
    }

    private static func optionalText(_ value: String?, path: String) throws -> String? {
        guard let value, !value.isEmpty else { return nil }
        return try requiredText(value, path: path)
    }

    private static func requiredTimestamp(_ value: String?, path: String) throws -> String {
        guard let value, Validation.isTimestamp(value) else {
            throw InvalidField(path: path, message: "Expected an ISO 8601 timestamp with an offset")
        }
        return value
    }

    private static func parseEnum<T: RawRepresentable & CaseIterable>(
        _ value: String?,
        type: T.Type,
        path: String
    ) throws -> T where T.RawValue == String {
        guard let value, let parsed = T(rawValue: value) else {
            let allowed = T.allCases.map(\.rawValue).joined(separator: ", ")
            throw InvalidField(path: path, message: "Expected one of \(allowed)")
        }
        return parsed
    }

    /// CAP writes coordinates as "latitude,longitude"; EvacUp stores [longitude, latitude].
    private static func capPosition(_ value: String) throws -> LngLat {
        let parts = value.split(separator: ",", omittingEmptySubsequences: false).map(String.init)
        guard parts.count == 2,
              matchesDecimal(parts[0]),
              matchesDecimal(parts[1]),
              let lat = Double(parts[0]),
              let lng = Double(parts[1]) else {
            throw InvalidField(path: "area", message: "Invalid CAP latitude,longitude pair")
        }
        let point = LngLat(lng: lng, lat: lat)
        guard Validation.isLngLat(point) else {
            throw InvalidField(path: "area", message: "Invalid CAP latitude,longitude pair")
        }
        return point
    }

    /// 64-bit FNV-1a non-cryptographic fingerprint over UTF-8 bytes, matching packages/core/src/cap/index.ts.
    /// Used solely to drop duplicate copies of the same alert; proves nothing about authenticity.
    public static func fnv1a64Hex(_ bytes: Data) -> String {
        var hash: UInt64 = 0xcbf29ce484222325
        let prime: UInt64 = 0x100000001b3
        for byte in bytes {
            hash ^= UInt64(byte)
            hash = hash &* prime
        }
        return String(format: "%016llx", hash)
    }

    private struct HashableAlertEnvelope: Encodable {
        let id: String
        let sender: String
        let sent: String
        let status: CapStatus
        let msgType: CapMsgType
        let scope: CapScope
        let references: [CapReference]
        let info: [CapInfo]
        let isLive: Bool
    }

    private static func buildAlert(
        id: String,
        sender: String,
        sent: String,
        status: CapStatus,
        msgType: CapMsgType,
        scope: CapScope,
        references: [CapReference],
        info: [CapInfo]
    ) throws -> CapAlert {
        let isLive = (status == .actual)
        let envelope = HashableAlertEnvelope(
            id: id,
            sender: sender,
            sent: sent,
            status: status,
            msgType: msgType,
            scope: scope,
            references: references,
            info: info,
            isLive: isLive
        )
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.withoutEscapingSlashes]
        let data = try encoder.encode(envelope)
        let hash = fnv1a64Hex(data)
        return CapAlert(
            id: id,
            sender: sender,
            sent: sent,
            status: status,
            msgType: msgType,
            scope: scope,
            references: references,
            info: info,
            isLive: isLive,
            contentHash: hash
        )
    }

    private static func parseXmlArea(_ element: XmlElement) throws -> CapArea {
        let areaDesc = try requiredText(element.field("areaDesc"), path: "area.areaDesc")
        let polygons: [AreaGeometry] = try element.children(named: "polygon").map { polyEl in
            let text = try polyEl.elementText()
            let tokens = text.split(whereSeparator: { $0.isWhitespace }).map(String.init)
            let ring = try tokens.map(capPosition)
            guard Validation.isLinearRing(ring) else {
                throw InvalidField(path: "area.polygon", message: "Expected a closed ring of at least four positions")
            }
            return .polygon([ring])
        }
        let circles: [CapCircle] = try element.children(named: "circle").map { circleEl in
            let tokens = try circleEl.elementText().split(whereSeparator: { $0.isWhitespace }).map(String.init)
            guard tokens.count == 2,
                  matchesDecimal(tokens[1]),
                  let radiusKm = Double(tokens[1]),
                  radiusKm.isFinite && radiusKm >= 0 else {
                throw InvalidField(path: "area.circle", message: "Expected latitude,longitude and a nonnegative radius in km")
            }
            return CapCircle(center: try capPosition(tokens[0]), radiusKm: radiusKm)
        }
        let geocodes: [CapGeocode] = try element.children(named: "geocode").map { geoEl in
            let valueName = try requiredText(geoEl.field("valueName"), path: "area.geocode.valueName")
            let value = try requiredText(geoEl.field("value"), path: "area.geocode.value")
            return CapGeocode(valueName: valueName, value: value)
        }
        return CapArea(areaDesc: areaDesc, polygons: polygons, circles: circles, geocodes: geocodes)
    }

    /// Parses a CAP 1.2 XML alert bulletin. Never throws: failures return `.failure(errors)`.
    public static func parseCapXml(_ xml: String, options: CapXmlParseOptions = .init()) -> CapParseResult {
        do {
            let root = try StrictXmlParser.parse(xml, maxBytes: options.maxBytes, maxDepth: options.maxDepth)
            guard root.hasName("alert") else {
                throw InvalidField(path: "alert", message: "Expected a CAP alert root")
            }

            let id = try requiredText(root.field("identifier"), path: "identifier")
            let sender = try requiredText(root.field("sender"), path: "sender")
            let sent = try requiredTimestamp(root.field("sent"), path: "sent")
            let status = try parseEnum(root.field("status"), type: CapStatus.self, path: "status")
            let msgType = try parseEnum(root.field("msgType"), type: CapMsgType.self, path: "msgType")
            let scope = try parseEnum(root.field("scope"), type: CapScope.self, path: "scope")

            var references: [CapReference] = []
            if let refText = try root.field("references"), !refText.isEmpty {
                for item in refText.split(whereSeparator: { $0.isWhitespace }) {
                    let parts = item.split(separator: ",", omittingEmptySubsequences: false).map(String.init)
                    guard parts.count == 3 else {
                        throw InvalidField(path: "references", message: "Expected sender,identifier,sent triples")
                    }
                    references.append(CapReference(
                        sender: try requiredText(parts[0], path: "references.sender"),
                        identifier: try requiredText(parts[1], path: "references.identifier"),
                        sent: try requiredTimestamp(parts[2], path: "references.sent")
                    ))
                }
            }

            let infoList: [CapInfo] = try root.children(named: "info").map { entry in
                let rawCategories = try entry.children(named: "category").map { try $0.elementText() }
                guard !rawCategories.isEmpty else {
                    throw InvalidField(path: "info.category", message: "Expected one or more categories")
                }
                let categories = try rawCategories.map { try parseEnum($0, type: CapCategory.self, path: "info.category") }
                let event = try requiredText(entry.field("event"), path: "info.event")
                let urgency = try parseEnum(entry.field("urgency"), type: CapUrgency.self, path: "info.urgency")
                let severity = try parseEnum(entry.field("severity"), type: CapSeverity.self, path: "info.severity")
                let certainty = try parseEnum(entry.field("certainty"), type: CapCertainty.self, path: "info.certainty")
                let areas = try entry.children(named: "area").map(parseXmlArea)

                let language = try optionalText(entry.field("language"), path: "info.language")
                let web = try optionalText(entry.field("web"), path: "info.web")

                let headlineRaw = try entry.field("headline", preserveWhitespace: options.preserveOfficialText)
                let descriptionRaw = try entry.field("description", preserveWhitespace: options.preserveOfficialText)
                let instructionRaw = try entry.field("instruction", preserveWhitespace: options.preserveOfficialText)

                let headline = options.preserveOfficialText ? headlineRaw : try optionalText(headlineRaw, path: "info.headline")
                let description = options.preserveOfficialText ? descriptionRaw : try optionalText(descriptionRaw, path: "info.description")
                let instruction = options.preserveOfficialText ? instructionRaw : try optionalText(instructionRaw, path: "info.instruction")

                let effectiveRaw = try entry.field("effective")
                let onsetRaw = try entry.field("onset")
                let expiresRaw = try entry.field("expires")
                let effective = (effectiveRaw?.isEmpty == false) ? try requiredTimestamp(effectiveRaw, path: "info.effective") : nil
                let onset = (onsetRaw?.isEmpty == false) ? try requiredTimestamp(onsetRaw, path: "info.onset") : nil
                let expires = (expiresRaw?.isEmpty == false) ? try requiredTimestamp(expiresRaw, path: "info.expires") : nil

                return CapInfo(
                    event: event,
                    category: categories,
                    urgency: urgency,
                    severity: severity,
                    certainty: certainty,
                    areas: areas,
                    language: language,
                    headline: headline,
                    description: description,
                    instruction: instruction,
                    web: web,
                    effective: effective,
                    onset: onset,
                    expires: expires
                )
            }

            let alert = try buildAlert(
                id: id,
                sender: sender,
                sent: sent,
                status: status,
                msgType: msgType,
                scope: scope,
                references: references,
                info: infoList
            )
            return .ok(alert)
        } catch let fieldError as InvalidField {
            return .failure([CapParseError(message: fieldError.message, path: fieldError.path)])
        } catch {
            return .failure([CapParseError(message: error.localizedDescription)])
        }
    }

    // MARK: - NWS GeoJSON Alert Parsing

    /// Parses one NWS API GeoJSON Feature object (decoded via JSONSerialization) into a CapAlert.
    public static func parseNwsAlert(_ featureObj: Any, preserveOfficialText: Bool = false) -> CapParseResult {
        do {
            guard let feature = featureObj as? [String: Any],
                  (feature["type"] as? String) == "Feature",
                  let properties = feature["properties"] as? [String: Any] else {
                throw InvalidField(path: "feature", message: "Expected an NWS GeoJSON alert feature")
            }

            // Parse optional geometry (Polygon, MultiPolygon, or null).
            var polygons: [AreaGeometry] = []
            if let geomObj = feature["geometry"], !(geomObj is NSNull) {
                let geomData = try JSONSerialization.data(withJSONObject: geomObj)
                guard let areaGeom = try? JSONDecoder().decode(AreaGeometry.self, from: geomData),
                      Validation.isAreaGeometry(areaGeom) else {
                    throw InvalidField(path: "geometry", message: "Expected a Polygon, MultiPolygon, or null geometry")
                }
                polygons = [areaGeom]
            }

            // Parse references.
            var references: [CapReference] = []
            if let refsRaw = properties["references"], !(refsRaw is NSNull) {
                guard let refsArray = refsRaw as? [Any] else {
                    throw InvalidField(path: "properties.references", message: "Expected a reference list")
                }
                for refItem in refsArray {
                    guard let refDict = refItem as? [String: Any] else {
                        throw InvalidField(path: "properties.references", message: "Expected a reference object")
                    }
                    references.append(CapReference(
                        sender: try requiredText(refDict["sender"] as? String, path: "references.sender"),
                        identifier: try requiredText(refDict["identifier"] as? String, path: "references.identifier"),
                        sent: try requiredTimestamp(refDict["sent"] as? String, path: "references.sent")
                    ))
                }
            }

            // Parse geocodes map sorted by key name, then append any UGC codes from affectedZones.
            var geocodes: [CapGeocode] = []
            if let geoRaw = properties["geocode"], !(geoRaw is NSNull) {
                guard let geoMap = geoRaw as? [String: Any] else {
                    throw InvalidField(path: "properties.geocode", message: "Expected a geocode map")
                }
                for valueName in geoMap.keys.sorted() {
                    guard let codes = geoMap[valueName] as? [Any] else {
                        throw InvalidField(path: "properties.geocode", message: "Expected a geocode list")
                    }
                    for code in codes {
                        let codeStr = try requiredText(code as? String, path: "properties.geocode")
                        geocodes.append(CapGeocode(valueName: valueName, value: codeStr))
                    }
                }
            }
            if let affectedZones = properties["affectedZones"] as? [Any] {
                let existingUgc = Set(geocodes.filter { $0.valueName == "UGC" }.map(\.value))
                var extraZones: Set<String> = []
                for item in affectedZones {
                    guard let url = item as? String else { continue }
                    let nsRange = NSRange(url.startIndex..., in: url)
                    if let match = ugcZoneRegex.firstMatch(in: url, range: nsRange),
                       let codeRange = Range(match.range(at: 1), in: url) {
                        let code = String(url[codeRange])
                        if !existingUgc.contains(code) {
                            extraZones.insert(code)
                        }
                    }
                }
                for code in extraZones.sorted() {
                    geocodes.append(CapGeocode(valueName: "UGC", value: code))
                }
            }

            let msgTypeStr = properties["messageType"] as? String
            let msgType = try parseEnum(msgTypeStr, type: CapMsgType.self, path: "msgType")
            let status = try parseEnum(properties["status"] as? String, type: CapStatus.self, path: "status")
            // Public NWS API often omits scope; default to Public per docs/ARCHITECTURE.md.
            let scopeStr = (properties["scope"] as? String) ?? "Public"
            let scope = try parseEnum(scopeStr, type: CapScope.self, path: "scope")
            let identifier = try requiredText(
                (properties["id"] as? String) ?? (feature["id"] as? String),
                path: "identifier"
            )
            let sender = try requiredText(properties["sender"] as? String, path: "sender")
            let sent = try requiredTimestamp(properties["sent"] as? String, path: "sent")

            let areaDesc = try optionalText(properties["areaDesc"] as? String, path: "properties.areaDesc")
            let areas: [CapArea] = (areaDesc != nil || !polygons.isEmpty || !geocodes.isEmpty)
                ? [CapArea(areaDesc: areaDesc ?? "", polygons: polygons, circles: [], geocodes: geocodes)]
                : []

            let eventObj = properties["event"]
            let isEventMissing = (eventObj == nil || eventObj is NSNull)
            let infoList: [CapInfo]
            if isEventMissing && (msgType == .cancel || msgType == .ack || msgType == .error) {
                infoList = []
            } else {
                let event = try requiredText(eventObj as? String, path: "info.event")
                let category = try parseEnum(properties["category"] as? String, type: CapCategory.self, path: "info.category")
                let urgency = try parseEnum(properties["urgency"] as? String, type: CapUrgency.self, path: "info.urgency")
                let severity = try parseEnum(properties["severity"] as? String, type: CapSeverity.self, path: "info.severity")
                let certainty = try parseEnum(properties["certainty"] as? String, type: CapCertainty.self, path: "info.certainty")

                let language = try optionalText(properties["language"] as? String, path: "info.language")
                let web = try optionalText(properties["web"] as? String, path: "info.web")

                let headlineRaw = properties["headline"] as? String
                let descriptionRaw = properties["description"] as? String
                let instructionRaw = properties["instruction"] as? String
                let headline = preserveOfficialText ? headlineRaw : try optionalText(headlineRaw, path: "info.headline")
                let description = preserveOfficialText ? descriptionRaw : try optionalText(descriptionRaw, path: "info.description")
                let instruction = preserveOfficialText ? instructionRaw : try optionalText(instructionRaw, path: "info.instruction")

                let effectiveRaw = properties["effective"] as? String
                let onsetRaw = properties["onset"] as? String
                let expiresRaw = properties["expires"] as? String
                let effective = (effectiveRaw?.isEmpty == false) ? try requiredTimestamp(effectiveRaw, path: "info.effective") : nil
                let onset = (onsetRaw?.isEmpty == false) ? try requiredTimestamp(onsetRaw, path: "info.onset") : nil
                let expires = (expiresRaw?.isEmpty == false) ? try requiredTimestamp(expiresRaw, path: "info.expires") : nil

                infoList = [CapInfo(
                    event: event,
                    category: [category],
                    urgency: urgency,
                    severity: severity,
                    certainty: certainty,
                    areas: areas,
                    language: language,
                    headline: headline,
                    description: description,
                    instruction: instruction,
                    web: web,
                    effective: effective,
                    onset: onset,
                    expires: expires
                )]
            }

            let alert = try buildAlert(
                id: identifier,
                sender: sender,
                sent: sent,
                status: status,
                msgType: msgType,
                scope: scope,
                references: references,
                info: infoList
            )
            return .ok(alert)
        } catch let fieldError as InvalidField {
            return .failure([CapParseError(message: fieldError.message, path: fieldError.path)])
        } catch {
            return .failure([CapParseError(message: error.localizedDescription)])
        }
    }

    /// Parses an NWS GeoJSON FeatureCollection, returning one result per feature so one bad
    /// feature cannot hide valid alerts.
    public static func parseNwsAlertCollection(
        _ collectionData: Data,
        maxFeatures: Int = 1_000,
        preserveOfficialText: Bool = false
    ) -> [CapParseResult] {
        guard let obj = try? JSONSerialization.jsonObject(with: collectionData) as? [String: Any],
              (obj["type"] as? String) == "FeatureCollection",
              let features = obj["features"] as? [Any] else {
            return [.failure([CapParseError(message: "Expected an NWS GeoJSON FeatureCollection", path: "features")])]
        }
        guard maxFeatures >= 0 else {
            return [.failure([CapParseError(message: "NWS feature limit must be nonnegative", path: "features")])]
        }
        guard features.count <= maxFeatures else {
            return [.failure([CapParseError(message: "NWS feature count limit exceeded", path: "features")])]
        }
        return features.map { parseNwsAlert($0, preserveOfficialText: preserveOfficialText) }
    }

    // MARK: - Deduplication & Active Alert Folding

    /// Drops exact repeats (same ID and same content hash), keeping the first copy.
    public static func deduplicateAlerts(_ alerts: [CapAlert]) -> [CapAlert] {
        struct Key: Hashable { let id: String; let hash: String }
        var seen: Set<Key> = []
        var result: [CapAlert] = []
        for alert in alerts {
            if seen.insert(Key(id: alert.id, hash: alert.contentHash)).inserted {
                result.append(alert)
            }
        }
        return result
    }

    private static func messageOrder(_ msgType: CapMsgType) -> Int {
        switch msgType {
        case .alert: return 0
        case .update: return 1
        case .cancel: return 2
        case .ack: return 3
        case .error: return 4
        }
    }

    private struct MessageKey: Hashable {
        let status: CapStatus
        let sender: String
        let id: String
        let sentMillis: Int64
    }

    private static func millis(_ date: Date) -> Int64 {
        Int64((date.timeIntervalSince1970 * 1000.0).rounded())
    }

    /// Folds a batch of CAP/NWS alerts into the set of alerts active at `now`.
    /// - Replays messages in chronological send order (Alert before Update before Cancel on ties).
    /// - Partitions by `status` so an Exercise or Test Cancel can never cancel an Actual alert.
    /// - Drops info blocks at or past their expiry; drops an alert if all its info blocks expired.
    public static func getActiveAlerts(_ alerts: [CapAlert], now: String) -> [CapAlert] {
        guard let nowDate = Validation.parseTimestamp(now) else { return [] }
        let nowMs = millis(nowDate)

        let ordered = deduplicateAlerts(alerts)
            .compactMap { alert -> (CapAlert, Int64)? in
                guard let sentDate = Validation.parseTimestamp(alert.sent) else { return nil }
                let sentMs = millis(sentDate)
                guard sentMs <= nowMs else { return nil }
                return (alert, sentMs)
            }
            .sorted { lhs, rhs in
                if lhs.1 != rhs.1 { return lhs.1 < rhs.1 }
                return messageOrder(lhs.0.msgType) < messageOrder(rhs.0.msgType)
            }

        var activeKeys: [MessageKey] = []
        var activeMap: [MessageKey: CapAlert] = [:]
        var superseded: Set<MessageKey> = []

        for (alert, sentMs) in ordered {
            if alert.msgType == .update || alert.msgType == .cancel {
                for ref in alert.references {
                    guard let refDate = Validation.parseTimestamp(ref.sent) else { continue }
                    let refKey = MessageKey(status: alert.status, sender: ref.sender, id: ref.identifier, sentMillis: millis(refDate))
                    superseded.insert(refKey)
                    activeMap.removeValue(forKey: refKey)
                }
            }
            guard alert.msgType == .alert || alert.msgType == .update else { continue }
            let key = MessageKey(status: alert.status, sender: alert.sender, id: alert.id, sentMillis: sentMs)
            if !superseded.contains(key) {
                if activeMap[key] == nil {
                    activeKeys.append(key)
                }
                activeMap[key] = alert
            }
        }

        var result: [CapAlert] = []
        for key in activeKeys {
            guard let alert = activeMap[key] else { continue }
            let unexpired = alert.info.filter { entry in
                guard let expires = entry.expires else { return true }
                guard let expDate = Validation.parseTimestamp(expires) else { return false }
                return millis(expDate) > nowMs
            }
            if unexpired.count == alert.info.count {
                result.append(alert)
            } else if !unexpired.isEmpty {
                result.append(CapAlert(
                    id: alert.id,
                    sender: alert.sender,
                    sent: alert.sent,
                    status: alert.status,
                    msgType: alert.msgType,
                    scope: alert.scope,
                    references: alert.references,
                    info: unexpired,
                    isLive: alert.isLive,
                    contentHash: alert.contentHash
                ))
            }
        }
        return result
    }
}
