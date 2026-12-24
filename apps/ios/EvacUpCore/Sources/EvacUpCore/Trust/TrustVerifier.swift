// Copyright 2026 RidgetopWalker LLC. Licensed under the Apache License, Version 2.0.
//
// Production trust verifier. Canonical payloads use the same fixed field order
// as @evacup/trust. Hosting a document never grants trust.

import Foundation

public struct TrustError: Error, Equatable, Sendable {
    public let code: String
    public let message: String
}

public struct TrustVerifier: Sendable {
    private let mlDsa: MlDsa65Verifying

    public init(mlDsa: MlDsa65Verifying = CryptoMlDsa65Verifier()) {
        self.mlDsa = mlDsa
    }

    public func evaluate(_ input: [String: Any], now: String) -> Bool {
        do {
            switch input["kind"] as? String {
            case "root":
                try verifyRoot(input["document"] as! [String: Any], now: now, allowExpired: false)
            case "root-rotation":
                try verifyRootRotation(current: input["current"] as! [String: Any], next: input["next"] as! [String: Any], now: now)
            case "directory":
                try verifyDirectory(input["document"] as! [String: Any], root: input["root"] as! [String: Any], now: now)
            case "revocations":
                try verifyRevocations(input["document"] as! [String: Any], root: input["root"] as! [String: Any])
            case "catalog":
                try verifyCatalog(input["document"] as! [String: Any], root: input["root"] as! [String: Any], now: now, minimumVersion: nil)
            case "mirrors":
                try verifyMirrors(input["document"] as! [String: Any], root: input["root"] as! [String: Any], now: now)
            case "overlay":
                try verifyOverlay(input, now: now)
            case "overlay-merge":
                try mergeOverlay(input, now: now)
            default:
                return false
            }
            return true
        } catch {
            return false
        }
    }

    public func verifyRoot(_ doc: [String: Any], now: String, allowExpired: Bool) throws {
        try requireType(doc, "evacup-root")
        if !allowExpired && expired(doc["expires"] as? String, now) {
            throw TrustError(code: "root-expired", message: "Root metadata is expired")
        }
        try threshold(rootPayload(doc), signatures(doc), keysFromRoot(doc), role(doc, "root"))
        try assertRootPolicy(doc, now: now)
    }

    public func verifyRootRotation(current: [String: Any], next: [String: Any], now: String) throws {
        try requireType(next, "evacup-root")
        let currentVersion = intValue(current["version"])
        let nextVersion = intValue(next["version"])
        if nextVersion != currentVersion + 1 {
            throw TrustError(code: "root-skip", message: "Root version must be exactly current+1")
        }
        if expired(next["expires"] as? String, now) {
            throw TrustError(code: "root-expired", message: "Next root metadata is expired")
        }
        let payload = rootPayload(next)
        try threshold(payload, signatures(next), keysFromRoot(current), role(current, "root"))
        try threshold(payload, signatures(next), keysFromRoot(next), role(next, "root"))
        try assertRootPolicy(next, now: now)
    }

    public func walkRootChain(start: [String: Any], successive: [[String: Any]], now: String) throws -> [String: Any] {
        try verifyRoot(start, now: now, allowExpired: !successive.isEmpty)
        var current = start
        for next in successive {
            try verifyRootRotation(current: current, next: next, now: now)
            current = next
        }
        if expired(current["expires"] as? String, now) {
            throw TrustError(code: "root-expired", message: "Current root metadata is expired")
        }
        return current
    }

    public func verifyDirectory(_ doc: [String: Any], root: [String: Any], now: String) throws {
        try requireType(doc, "evacup-trust-directory")
        if expired(doc["expires"] as? String, now) {
            throw TrustError(code: "directory-expired", message: "Trust directory is expired")
        }
        try threshold(directoryPayload(doc), signatures(doc), keysFromRoot(root), role(root, "directory"))
    }

    public func verifyRevocations(_ doc: [String: Any], root: [String: Any]) throws {
        try requireType(doc, "evacup-revocations")
        try threshold(revocationsPayload(doc), signatures(doc), keysFromRoot(root), role(root, "directory"))
    }

    public func verifyCatalog(_ doc: [String: Any], root: [String: Any], now: String, minimumVersion: Int?) throws {
        try requireType(doc, "evacup-catalog")
        if expired(doc["expires"] as? String, now) {
            throw TrustError(code: "catalog-expired", message: "Catalog is expired")
        }
        if let minimumVersion, intValue(doc["version"]) < minimumVersion {
            throw TrustError(code: "catalog-rollback", message: "Catalog version is older than the trusted minimum")
        }
        try threshold(catalogPayload(doc), signatures(doc), keysFromRoot(root), role(root, "snapshot"))
    }

    public func verifyMirrors(_ doc: [String: Any], root: [String: Any], now: String) throws {
        try requireType(doc, "evacup-mirrors")
        if expired(doc["expires"] as? String, now) {
            throw TrustError(code: "mirrors-expired", message: "Mirrors report is expired")
        }
        try threshold(mirrorsPayload(doc), signatures(doc), keysFromRoot(root), role(root, "timestamp"))
    }

    public func authorizePack(
        manifest: PackManifest,
        directory: [String: Any],
        revocations: [String: Any],
        root: [String: Any],
        zones: ZoneSet,
        points: [SafePoint],
        now: String,
        catalogPackId: String? = nil,
        catalogPublisherId: String? = nil,
        catalogSequence: Int64? = nil
    ) throws {
        guard manifest.schemaVersion == 3, let publisherId = manifest.publisherId,
              let sequence = manifest.sequence, let publishedAt = manifest.publishedAt else {
            throw TrustError(code: "pack-legacy", message: "Directory authorization applies to schemaVersion 3 packs")
        }
        if let catalogPackId, catalogPackId != manifest.packId {
            throw TrustError(code: "catalog-pack", message: "Catalog packId mismatch")
        }
        if let catalogPublisherId, catalogPublisherId != publisherId {
            throw TrustError(code: "catalog-publisher", message: "Catalog publisher mismatch")
        }
        if let catalogSequence, catalogSequence != sequence {
            throw TrustError(code: "catalog-sequence", message: "Catalog sequence mismatch")
        }
        let publisher = try publisher(directory, publisherId)
        if publisher["witnessRequired"] as? Bool == true {
            throw TrustError(code: "witness-required", message: "Publisher requires a witness")
        }
        if publisher["status"] as? String != "active" {
            throw TrustError(code: "publisher-inactive", message: "Publisher is not active")
        }
        let capabilities = (publisher["capabilities"] as? [String]) ?? []
        if !capabilities.contains("pack") {
            throw TrustError(code: "capability", message: "Publisher lacks pack capability")
        }
        let payload = PackCrypto.signaturePayload(for: manifest)
        let keyIds = Set((manifest.signatures ?? []).map(\.keyId))
        if keyIds.isEmpty { throw TrustError(code: "pack-unsigned", message: "Pack is unsigned") }
        for keyId in keyIds {
            let key = try publisherKey(publisher, keyId)
            try assertKeyPolicy(key, root: root, now: now)
            if !inWindow(publisher, keyId: keyId, signedAt: publishedAt) {
                throw TrustError(code: "pack-key-window", message: "Pack key is outside its window")
            }
            if revoked(revocations, keyId: keyId, signedAt: publishedAt) {
                throw TrustError(code: "pack-revoked", message: "Pack key is revoked")
            }
            if !HybridPackVerifier(trustedKeys: [key], mlDsa: mlDsa).verify(payload: payload, signatures: manifest.signatures ?? []) {
                throw TrustError(code: "pack-signature", message: "Pack signature is invalid")
            }
        }
        try assertScope(publisher, bounds: manifest.bounds, points: points.map(\.coordinates) + zonePoints(zones))
    }

    private func verifyOverlay(_ input: [String: Any], now: String) throws {
        let overlay = input["document"] as! [String: Any]
        try requireType(overlay, "evacup-overlay")
        let packId = (input["packId"] as? String) ?? (overlay["packId"] as? String) ?? ""
        if overlay["packId"] as? String != packId {
            throw TrustError(code: "overlay-pack", message: "Overlay packId mismatch")
        }
        if expired(overlay["expires"] as? String, now) {
            throw TrustError(code: "overlay-expired", message: "Overlay is expired")
        }
        if intValue(overlay["baseSequenceMin"]) > intValue(input["baseSequence"]) {
            throw TrustError(code: "overlay-base", message: "Overlay requires a newer base pack")
        }
        if let minimum = input["minimumOverlaySequence"], intValue(overlay["sequence"]) < intValue(minimum) {
            throw TrustError(code: "overlay-rollback", message: "Overlay sequence is older than the trusted minimum")
        }
        let directory = input["directory"] as! [String: Any]
        let revocations = input["revocations"] as! [String: Any]
        let publisher = try publisher(directory, overlay["publisherId"] as? String ?? "")
        if publisher["witnessRequired"] as? Bool == true {
            throw TrustError(code: "witness-required", message: "Publisher requires a witness")
        }
        let operations = (overlay["operations"] as? [[String: Any]]) ?? []
        let needsZones = operations.contains { $0["op"] as? String == "replace-zone" }
        let needsPoints = operations.contains { ($0["op"] as? String) == "upsert-point" || ($0["op"] as? String) == "retire-point" }
        let capabilities = (publisher["capabilities"] as? [String]) ?? []
        if needsPoints && !capabilities.contains("overlay:points") {
            throw TrustError(code: "capability", message: "Missing overlay:points")
        }
        if needsZones && !capabilities.contains("overlay:zones") {
            throw TrustError(code: "capability", message: "Missing overlay:zones")
        }
        let payload = overlayPayload(overlay)
        let sigs = signatures(overlay)
        for keyId in Set(sigs.map(\.keyId)) {
            let key = try publisherKey(publisher, keyId)
            if let root = input["root"] as? [String: Any] {
                try assertKeyPolicy(key, root: root, now: now)
            }
            if !inWindow(publisher, keyId: keyId, signedAt: overlay["publishedAt"] as? String ?? "") {
                throw TrustError(code: "overlay-key-window", message: "Overlay key window")
            }
            if revoked(revocations, keyId: keyId, signedAt: overlay["publishedAt"] as? String ?? "") {
                throw TrustError(code: "overlay-revoked", message: "Overlay key revoked")
            }
            if !HybridPackVerifier(trustedKeys: [key], mlDsa: mlDsa).verify(payload: payload, signatures: sigs) {
                throw TrustError(code: "overlay-signature", message: "Overlay signature invalid")
            }
        }
        var points: [LngLat] = []
        let basePoints = Dictionary(uniqueKeysWithValues: ((input["points"] as? [[String: Any]]) ?? []).compactMap { point -> (String, LngLat)? in
            guard let id = point["id"] as? String, let coords = point["coordinates"] as? [Double], coords.count == 2 else { return nil }
            return (id, LngLat(coords[0], coords[1]))
        })
        for operation in operations {
            if operation["op"] as? String == "upsert-point",
               let point = operation["point"] as? [String: Any],
               let coords = point["coordinates"] as? [Double], coords.count == 2 {
                points.append(LngLat(coords[0], coords[1]))
            }
            if operation["op"] as? String == "retire-point" {
                guard let id = operation["id"] as? String, let existing = basePoints[id] else {
                    throw TrustError(code: "overlay-retire", message: "Retired point is not in the base pack")
                }
                points.append(existing)
            }
        }
        var scopedPoints = points
        if let zonesObject = input["zones"] as? [String: Any] {
            scopedPoints.append(contentsOf: zonePoints(try parseZones(zonesObject)))
        }
        if needsZones {
            guard let files = input["replacementFiles"] as? [String: String] else {
                throw TrustError(code: "overlay-zone-file", message: "Replacement zone files are required")
            }
            for operation in operations where operation["op"] as? String == "replace-zone" {
                guard let file = operation["file"] as? [String: Any],
                      let path = file["path"] as? String,
                      let encoded = files[path],
                      let bytes = Data(base64Encoded: encoded) else {
                    throw TrustError(code: "overlay-zone-file", message: "Replacement zone file is missing")
                }
                if bytes.count != intValue(file["bytes"]) || PackCrypto.sha256Hex(bytes) != (file["sha256"] as? String)?.lowercased() {
                    throw TrustError(code: "overlay-zone-hash", message: "Replacement zone file hash does not match")
                }
                guard let zoneObject = try JSONSerialization.jsonObject(with: bytes) as? [String: Any] else {
                    throw TrustError(code: "overlay-zone-file", message: "Replacement zone file is invalid")
                }
                let replacement = try parseZones(zoneObject)
                guard let zoneId = operation["zoneId"] as? String,
                      let next = replacement.zones.first(where: { $0.id == zoneId }) else {
                    throw TrustError(code: "overlay-zone-missing", message: "Replacement zone is missing from the supplied file")
                }
                scopedPoints.append(contentsOf: zonePoints(ZoneSet(zones: [next])))
            }
        }
        try assertScope(publisher, bounds: nil, points: scopedPoints)
    }

    private func mergeOverlay(_ input: [String: Any], now: String) throws {
        try verifyOverlay(input, now: now)
        let overlay = input["document"] as! [String: Any]
        guard let zonesObject = input["zones"] as? [String: Any] else {
            throw TrustError(code: "overlay-zone-file", message: "Merge case requires zones")
        }
        var zones = try parseZones(zonesObject)
        var points: [String: SafePoint] = [:]
        for item in (input["points"] as? [[String: Any]]) ?? [] {
            guard let id = item["id"] as? String, let coords = item["coordinates"] as? [Double], coords.count == 2 else { continue }
            points[id] = SafePoint(
                id: id, name: item["name"] as? String,
                kind: SafePointKind(rawValue: item["kind"] as? String ?? "assembly-area") ?? .assemblyArea,
                coordinates: LngLat(coords[0], coords[1]), sourceId: item["sourceId"] as? String
            )
        }
        for operation in (overlay["operations"] as? [[String: Any]]) ?? [] {
            switch operation["op"] as? String {
            case "retire-point":
                guard let id = operation["id"] as? String, points.removeValue(forKey: id) != nil else {
                    throw TrustError(code: "overlay-retire", message: "Retired point is not in the base pack")
                }
            case "upsert-point":
                guard let point = operation["point"] as? [String: Any],
                      let id = point["id"] as? String,
                      let coords = point["coordinates"] as? [Double], coords.count == 2 else {
                    throw TrustError(code: "overlay-invalid", message: "Overlay point is invalid")
                }
                points[id] = SafePoint(
                    id: id, name: point["name"] as? String,
                    kind: SafePointKind(rawValue: point["kind"] as? String ?? "") ?? .assemblyArea,
                    coordinates: LngLat(coords[0], coords[1]),
                    sourceId: (point["sourceId"] as? String) ?? (overlay["publisherId"] as? String)
                )
            case "replace-zone":
                guard let zoneId = operation["zoneId"] as? String,
                      let replacementObject = input["replacementZones"] as? [String: Any] else {
                    throw TrustError(code: "overlay-zone-file", message: "Replacement zone file is required")
                }
                let replacement = try parseZones(replacementObject)
                guard let next = replacement.zones.first(where: { $0.id == zoneId }) else {
                    throw TrustError(code: "overlay-zone-missing", message: "Replacement zone is missing")
                }
                guard zones.zones.contains(where: { $0.id == zoneId }) else {
                    throw TrustError(code: "overlay-zone-missing", message: "Base pack does not contain the zone being replaced")
                }
                zones = ZoneSet(zones: zones.zones.filter { $0.id != zoneId } + [next])
            default:
                break
            }
        }
        for point in points.values {
            if OfficialPointHazard.classify(point.coordinates, zones: zones).placement == .danger {
                throw TrustError(code: "overlay-hazard", message: "Overlay placed an official point more than 10 m inside the hazard")
            }
        }
    }

    private func parseZones(_ object: [String: Any]) throws -> ZoneSet {
        let data = try JSONSerialization.data(withJSONObject: object)
        return try JSONDecoder().decode(ZoneSet.self, from: data)
    }

    private func assertRootPolicy(_ root: [String: Any], now: String) throws {
        let keys = root["keys"] as? [String: Any] ?? [:]
        for value in keys.values {
            let record = value as? [String: Any] ?? [:]
            let algs = ((record["keys"] as? [[String: Any]]) ?? []).compactMap { $0["alg"] as? String }
            try assertAlgorithms(algs, root: root, now: now)
        }
    }

    private func assertKeyPolicy(_ key: TrustedHybridKey, root: [String: Any], now: String) throws {
        try assertAlgorithms(key.keys.map(\.alg), root: root, now: now)
    }

    private func assertAlgorithms(_ algs: [String], root: [String: Any], now: String) throws {
        let policy = root["policy"] as? [String: Any] ?? [:]
        let mode = policy["minClientSignaturePolicy"] as? String
        if mode != "ed25519" && mode != "hybrid" {
            throw TrustError(code: "policy", message: "Unknown signature policy")
        }
        let after = policy["hybridRequiredAfter"] as? String
        let required = mode == "hybrid" || (after != nil && date(now) >= date(after!))
        if required && (!algs.contains("Ed25519") || !algs.contains("ML-DSA-65")) {
            throw TrustError(code: "policy-hybrid", message: "Root policy requires a hybrid key")
        }
    }

    private func threshold(
        _ payload: Data, _ signatures: [PackMultiSignature], _ keys: [TrustedHybridKey], _ role: (ids: [String], threshold: Int)
    ) throws {
        let allowed = keys.filter { role.ids.contains($0.keyId) }
        let valid = allowed.filter { key in
            HybridPackVerifier(trustedKeys: [key], mlDsa: mlDsa).verify(
                payload: payload, signatures: signatures.filter { $0.keyId == key.keyId }
            )
        }.count
        if valid < role.threshold {
            throw TrustError(code: "threshold", message: "Signature threshold was not met")
        }
    }

    private func publisher(_ directory: [String: Any], _ publisherId: String) throws -> [String: Any] {
        let publishers = directory["publishers"] as? [[String: Any]] ?? []
        guard let match = publishers.first(where: { $0["publisherId"] as? String == publisherId }) else {
            throw TrustError(code: "publisher-unknown", message: "Publisher is not in the directory")
        }
        return match
    }

    private func publisherKey(_ publisher: [String: Any], _ keyId: String) throws -> TrustedHybridKey {
        let keys = publisher["keys"] as? [[String: Any]] ?? []
        guard let record = keys.first(where: { $0["keyId"] as? String == keyId }) else {
            throw TrustError(code: "pack-key", message: "Key is not listed for the publisher")
        }
        let algorithms = ((record["keys"] as? [[String: Any]]) ?? []).map {
            TrustedAlgorithmKey(alg: $0["alg"] as? String ?? "", publicKey: $0["publicKey"] as? String ?? "")
        }
        return TrustedHybridKey(keyId: keyId, keys: algorithms)
    }

    private func inWindow(_ publisher: [String: Any], keyId: String, signedAt: String) -> Bool {
        let keys = publisher["keys"] as? [[String: Any]] ?? []
        guard let record = keys.first(where: { $0["keyId"] as? String == keyId }),
              let notBefore = record["notBefore"] as? String,
              let notAfter = record["notAfter"] as? String else { return false }
        let time = date(signedAt)
        return time >= date(notBefore) && time <= date(notAfter)
    }

    private func revoked(_ revocations: [String: Any], keyId: String, signedAt: String) -> Bool {
        let entries = revocations["revoked"] as? [[String: Any]] ?? []
        guard let entry = entries.first(where: { $0["keyId"] as? String == keyId }) else { return false }
        guard let after = entry["invalidatesSignedAfter"] as? String else { return true }
        return date(signedAt) >= date(after)
    }

    private func assertScope(_ publisher: [String: Any], bounds: BBox?, points: [LngLat]) throws {
        let scopes = publisher["scopes"] as? [[String: Any]] ?? []
        let boxes: [BBox] = scopes.compactMap { scope in
            guard scope["type"] as? String == "bbox", let values = scope["bounds"] as? [Double], values.count == 4 else { return nil }
            return BBox(west: values[0], south: values[1], east: values[2], north: values[3])
        }
        if boxes.isEmpty { throw TrustError(code: "out-of-scope", message: "Publisher has no bounding box") }
        let required = scopes.filter { $0["type"] as? String == "fips" }.flatMap { ($0["codes"] as? [String]) ?? [] }
        if !required.isEmpty {
            throw TrustError(code: "out-of-scope", message: "FIPS codes do not match")
        }
        let fits = boxes.contains { box in
            let boundsOk = bounds == nil || (
                bounds!.west >= box.west && bounds!.south >= box.south && bounds!.east <= box.east && bounds!.north <= box.north
            )
            return boundsOk && points.allSatisfy { $0.lng >= box.west && $0.lng <= box.east && $0.lat >= box.south && $0.lat <= box.north }
        }
        if !fits { throw TrustError(code: "out-of-scope", message: "Geometry is outside the publisher scope") }
    }

    private func zonePoints(_ zones: ZoneSet) -> [LngLat] {
        zones.zones.flatMap { zone -> [LngLat] in
            switch zone.geometry {
            case .polygon(let rings): return rings.flatMap { $0 }
            case .multiPolygon(let polygons): return polygons.flatMap { $0.flatMap { $0 } }
            }
        }
    }

    private func requireType(_ doc: [String: Any], _ type: String) throws {
        if doc["_type"] as? String != type || intValue(doc["specVersion"]) != 1 {
            throw TrustError(code: "invalid", message: "Unexpected signed object type")
        }
    }

    private func expired(_ expires: String?, _ now: String) -> Bool {
        guard let expires, let expiry = Validation.parseTimestamp(expires), let current = Validation.parseTimestamp(now) else {
            return true
        }
        return expiry < current
    }

    private func date(_ value: String) -> Date {
        Validation.parseTimestamp(value) ?? .distantPast
    }

    private func signatures(_ doc: [String: Any]) -> [PackMultiSignature] {
        ((doc["signatures"] as? [[String: Any]]) ?? []).map {
            PackMultiSignature(alg: $0["alg"] as? String ?? "", keyId: $0["keyId"] as? String ?? "", value: $0["value"] as? String ?? "")
        }
    }

    private func role(_ root: [String: Any], _ name: String) -> (ids: [String], threshold: Int) {
        let roles = root["roles"] as? [String: Any] ?? [:]
        let role = roles[name] as? [String: Any] ?? [:]
        return ((role["keyIds"] as? [String]) ?? [], intValue(role["threshold"]))
    }

    private func keysFromRoot(_ root: [String: Any]) -> [TrustedHybridKey] {
        let keys = root["keys"] as? [String: Any] ?? [:]
        return keys.map { keyId, value in
            let record = value as? [String: Any] ?? [:]
            let algorithms = ((record["keys"] as? [[String: Any]]) ?? []).map {
                TrustedAlgorithmKey(alg: $0["alg"] as? String ?? "", publicKey: $0["publicKey"] as? String ?? "")
            }
            return TrustedHybridKey(keyId: keyId, keys: algorithms)
        }
    }

    private func pairs(_ doc: [String: Any]) -> String {
        signatures(doc).map { "{\"alg\":\(json($0.alg)),\"keyId\":\(json($0.keyId))}" }.joined(separator: ",")
    }

    private func rootPayload(_ doc: [String: Any]) -> Data {
        let steward = doc["steward"] as? [String: Any] ?? [:]
        let roles = doc["roles"] as? [String: Any] ?? [:]
        func roleJson(_ name: String) -> String {
            let role = roles[name] as? [String: Any] ?? [:]
            let ids = ((role["keyIds"] as? [String]) ?? []).map(json).joined(separator: ",")
            return "{\"keyIds\":[\(ids)],\"threshold\":\(intValue(role["threshold"]))}"
        }
        let keys = doc["keys"] as? [String: Any] ?? [:]
        let ordered = keys.keys.sorted().map { keyId -> String in
            let record = keys[keyId] as? [String: Any] ?? [:]
            let algs = ((record["keys"] as? [[String: Any]]) ?? []).map {
                "{\"alg\":\(json($0["alg"] as? String ?? "")),\"publicKey\":\(json($0["publicKey"] as? String ?? ""))}"
            }.joined(separator: ",")
            return "\(json(keyId)):{\"keys\":[\(algs)]}"
        }.joined(separator: ",")
        let policy = doc["policy"] as? [String: Any] ?? [:]
        let after = policy["hybridRequiredAfter"] is NSNull || policy["hybridRequiredAfter"] == nil
            ? "null" : json(policy["hybridRequiredAfter"] as? String ?? "")
        let body = "{"
            + "\"_type\":\(json(doc["_type"] as? String ?? "")),"
            + "\"specVersion\":\(intValue(doc["specVersion"])),"
            + "\"version\":\(intValue(doc["version"])),"
            + "\"publishedAt\":\(json(doc["publishedAt"] as? String ?? "")),"
            + "\"expires\":\(json(doc["expires"] as? String ?? "")),"
            + "\"steward\":{\"name\":\(json(steward["name"] as? String ?? "")),\"contact\":\(json(steward["contact"] as? String ?? ""))},"
            + "\"roles\":{\"root\":\(roleJson("root")),\"directory\":\(roleJson("directory")),\"snapshot\":\(roleJson("snapshot")),\"timestamp\":\(roleJson("timestamp"))},"
            + "\"keys\":{\(ordered)},"
            + "\"policy\":{\"minClientSignaturePolicy\":\(json(policy["minClientSignaturePolicy"] as? String ?? "")),\"hybridRequiredAfter\":\(after)},"
            + "\"signatures\":[\(pairs(doc))]"
            + "}"
        return Data(body.utf8)
    }

    private func directoryPayload(_ doc: [String: Any]) -> Data {
        let publishers = ((doc["publishers"] as? [[String: Any]]) ?? []).map(canonicalPublisher).joined(separator: ",")
        let mirrors = ((doc["mirrors"] as? [[String: Any]]) ?? []).map {
            "{\"url\":\(json($0["url"] as? String ?? "")),\"operator\":\(json($0["operator"] as? String ?? ""))}"
        }.joined(separator: ",")
        let witnesses = jsonValue(doc["witnesses"] ?? [])
        let body = "{"
            + "\"_type\":\(json(doc["_type"] as? String ?? "")),"
            + "\"specVersion\":\(intValue(doc["specVersion"])),"
            + "\"version\":\(intValue(doc["version"])),"
            + "\"publishedAt\":\(json(doc["publishedAt"] as? String ?? "")),"
            + "\"expires\":\(json(doc["expires"] as? String ?? "")),"
            + "\"publishers\":[\(publishers)],"
            + "\"witnesses\":\(witnesses),"
            + "\"mirrors\":[\(mirrors)],"
            + "\"signatures\":[\(pairs(doc))]"
            + "}"
        return Data(body.utf8)
    }

    private func canonicalPublisher(_ publisher: [String: Any]) -> String {
        let keys = ((publisher["keys"] as? [[String: Any]]) ?? []).map { key -> String in
            let algs = ((key["keys"] as? [[String: Any]]) ?? []).map {
                "{\"alg\":\(json($0["alg"] as? String ?? "")),\"publicKey\":\(json($0["publicKey"] as? String ?? ""))}"
            }.joined(separator: ",")
            var fields = [
                "\"keyId\":\(json(key["keyId"] as? String ?? ""))",
                "\"keys\":[\(algs)]",
                "\"notBefore\":\(json(key["notBefore"] as? String ?? ""))",
                "\"notAfter\":\(json(key["notAfter"] as? String ?? ""))",
            ]
            if let delegated = key["delegatedBy"] as? String {
                fields.append("\"delegatedBy\":\(json(delegated))")
            }
            return "{\(fields.joined(separator: ","))}"
        }.joined(separator: ",")
        let scopes = ((publisher["scopes"] as? [[String: Any]]) ?? []).map { scope -> String in
            if scope["type"] as? String == "bbox" {
                let bounds = ((scope["bounds"] as? [Double]) ?? []).map(jsonNumber).joined(separator: ",")
                return "{\"type\":\"bbox\",\"bounds\":[\(bounds)]}"
            }
            let codes = ((scope["codes"] as? [String]) ?? []).map(json).joined(separator: ",")
            return "{\"type\":\"fips\",\"codes\":[\(codes)]}"
        }.joined(separator: ",")
        let domains = ((publisher["domains"] as? [String]) ?? []).map(json).joined(separator: ",")
        let capabilities = ((publisher["capabilities"] as? [String]) ?? []).map(json).joined(separator: ",")
        return "{"
            + "\"publisherId\":\(json(publisher["publisherId"] as? String ?? "")),"
            + "\"displayName\":\(json(publisher["displayName"] as? String ?? "")),"
            + "\"kind\":\(json(publisher["kind"] as? String ?? "")),"
            + "\"domains\":[\(domains)],"
            + "\"status\":\(json(publisher["status"] as? String ?? "")),"
            + "\"keys\":[\(keys)],"
            + "\"scopes\":[\(scopes)],"
            + "\"capabilities\":[\(capabilities)],"
            + "\"witnessRequired\":\((publisher["witnessRequired"] as? Bool) == true ? "true" : "false")"
            + "}"
    }

    private func revocationsPayload(_ doc: [String: Any]) -> Data {
        let revoked = ((doc["revoked"] as? [[String: Any]]) ?? []).map { entry -> String in
            var fields = [
                "\"keyId\":\(json(entry["keyId"] as? String ?? ""))",
                "\"revokedAt\":\(json(entry["revokedAt"] as? String ?? ""))",
                "\"reason\":\(json(entry["reason"] as? String ?? ""))",
            ]
            if let after = entry["invalidatesSignedAfter"] as? String {
                fields.append("\"invalidatesSignedAfter\":\(json(after))")
            }
            return "{\(fields.joined(separator: ","))}"
        }.joined(separator: ",")
        let body = "{"
            + "\"_type\":\(json(doc["_type"] as? String ?? "")),"
            + "\"specVersion\":\(intValue(doc["specVersion"])),"
            + "\"version\":\(intValue(doc["version"])),"
            + "\"publishedAt\":\(json(doc["publishedAt"] as? String ?? "")),"
            + "\"revoked\":[\(revoked)],"
            + "\"signatures\":[\(pairs(doc))]"
            + "}"
        return Data(body.utf8)
    }

    private func catalogPayload(_ doc: [String: Any]) -> Data {
        func fileRef(_ ref: [String: Any], version: Bool) -> String {
            if version {
                return "{\"version\":\(intValue(ref["version"])),\"sha256\":\(json(ref["sha256"] as? String ?? "")),\"bytes\":\(intValue(ref["bytes"]))}"
            }
            return "{\"sha256\":\(json(ref["sha256"] as? String ?? "")),\"bytes\":\(intValue(ref["bytes"]))}"
        }
        let areas = ((doc["areas"] as? [[String: Any]]) ?? []).map { area -> String in
            let overlays = ((area["overlays"] as? [[String: Any]]) ?? []).map { overlay in
                "{\"overlayId\":\(json(overlay["overlayId"] as? String ?? "")),\"sequence\":\(intValue(overlay["sequence"])),\"sha256\":\(json(overlay["sha256"] as? String ?? "")),\"bytes\":\(intValue(overlay["bytes"]))}"
            }.joined(separator: ",")
            return "{"
                + "\"areaId\":\(json(area["areaId"] as? String ?? "")),"
                + "\"packId\":\(json(area["packId"] as? String ?? "")),"
                + "\"publisherId\":\(json(area["publisherId"] as? String ?? "")),"
                + "\"sequence\":\(intValue(area["sequence"])),"
                + "\"manifest\":\(fileRef(area["manifest"] as? [String: Any] ?? [:], version: false)),"
                + "\"overlays\":[\(overlays)]"
                + "}"
        }.joined(separator: ",")
        let body = "{"
            + "\"_type\":\(json(doc["_type"] as? String ?? "")),"
            + "\"specVersion\":\(intValue(doc["specVersion"])),"
            + "\"version\":\(intValue(doc["version"])),"
            + "\"publishedAt\":\(json(doc["publishedAt"] as? String ?? "")),"
            + "\"expires\":\(json(doc["expires"] as? String ?? "")),"
            + "\"directory\":\(fileRef(doc["directory"] as? [String: Any] ?? [:], version: true)),"
            + "\"revocations\":\(fileRef(doc["revocations"] as? [String: Any] ?? [:], version: true)),"
            + "\"areas\":[\(areas)],"
            + "\"mirrors\":\(fileRef(doc["mirrors"] as? [String: Any] ?? [:], version: false)),"
            + "\"signatures\":[\(pairs(doc))]"
            + "}"
        return Data(body.utf8)
    }

    private func mirrorsPayload(_ doc: [String: Any]) -> Data {
        let mirrors = ((doc["mirrors"] as? [[String: Any]]) ?? []).map { entry -> String in
            var fields = [
                "\"url\":\(json(entry["url"] as? String ?? ""))",
                "\"status\":\(json(entry["status"] as? String ?? ""))",
            ]
            if let reason = entry["reason"] as? String { fields.append("\"reason\":\(json(reason))") }
            if entry["latencyMs"] != nil { fields.append("\"latencyMs\":\(intValue(entry["latencyMs"]))") }
            if entry["catalogVersion"] != nil { fields.append("\"catalogVersion\":\(intValue(entry["catalogVersion"]))") }
            fields.append("\"checkedAt\":\(json(entry["checkedAt"] as? String ?? ""))")
            return "{\(fields.joined(separator: ","))}"
        }.joined(separator: ",")
        let body = "{"
            + "\"_type\":\(json(doc["_type"] as? String ?? "")),"
            + "\"specVersion\":\(intValue(doc["specVersion"])),"
            + "\"version\":\(intValue(doc["version"])),"
            + "\"publishedAt\":\(json(doc["publishedAt"] as? String ?? "")),"
            + "\"expires\":\(json(doc["expires"] as? String ?? "")),"
            + "\"mirrors\":[\(mirrors)],"
            + "\"signatures\":[\(pairs(doc))]"
            + "}"
        return Data(body.utf8)
    }

    private func overlayPayload(_ doc: [String: Any]) -> Data {
        let operations = ((doc["operations"] as? [[String: Any]]) ?? []).map(canonicalOperation).joined(separator: ",")
        let body = "{"
            + "\"_type\":\(json(doc["_type"] as? String ?? "")),"
            + "\"specVersion\":\(intValue(doc["specVersion"])),"
            + "\"overlayId\":\(json(doc["overlayId"] as? String ?? "")),"
            + "\"packId\":\(json(doc["packId"] as? String ?? "")),"
            + "\"baseSequenceMin\":\(intValue(doc["baseSequenceMin"])),"
            + "\"publisherId\":\(json(doc["publisherId"] as? String ?? "")),"
            + "\"sequence\":\(intValue(doc["sequence"])),"
            + "\"publishedAt\":\(json(doc["publishedAt"] as? String ?? "")),"
            + "\"expires\":\(json(doc["expires"] as? String ?? "")),"
            + "\"operations\":[\(operations)],"
            + "\"signatures\":[\(pairs(doc))]"
            + "}"
        return Data(body.utf8)
    }

    private func canonicalOperation(_ operation: [String: Any]) -> String {
        switch operation["op"] as? String {
        case "upsert-point":
            let point = operation["point"] as? [String: Any] ?? [:]
            var fields = ["\"id\":\(json(point["id"] as? String ?? ""))"]
            if let name = point["name"] as? String { fields.append("\"name\":\(json(name))") }
            let coords = ((point["coordinates"] as? [Double]) ?? []).map(jsonNumber).joined(separator: ",")
            fields.append("\"coordinates\":[\(coords)]")
            fields.append("\"kind\":\(json(point["kind"] as? String ?? ""))")
            if let sourceId = point["sourceId"] as? String { fields.append("\"sourceId\":\(json(sourceId))") }
            return "{\"op\":\"upsert-point\",\"point\":{\(fields.joined(separator: ","))}}"
        case "retire-point":
            return "{\"op\":\"retire-point\",\"id\":\(json(operation["id"] as? String ?? ""))}"
        default:
            let file = operation["file"] as? [String: Any] ?? [:]
            return "{\"op\":\"replace-zone\",\"zoneId\":\(json(operation["zoneId"] as? String ?? "")),\"file\":{\"path\":\(json(file["path"] as? String ?? "")),\"bytes\":\(intValue(file["bytes"])),\"sha256\":\(json(file["sha256"] as? String ?? ""))}}"
        }
    }

    private func json(_ value: String) -> String {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.withoutEscapingSlashes]
        let data = try! encoder.encode(value)
        return String(data: data, encoding: .utf8)!
    }

    private func jsonNumber(_ value: Double) -> String {
        if value.truncatingRemainder(dividingBy: 1) == 0 && abs(value) < 1e15 {
            return String(Int64(value))
        }
        return String(value)
    }

    private func jsonValue(_ value: Any) -> String {
        let data = try! JSONSerialization.data(withJSONObject: value, options: [.sortedKeys])
        return String(data: data, encoding: .utf8)!
    }

    private func intValue(_ value: Any?) -> Int {
        if let number = value as? Int { return number }
        if let number = value as? Int64 { return Int(number) }
        if let number = value as? NSNumber { return number.intValue }
        return 0
    }
}
