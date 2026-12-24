// Copyright 2026 RidgetopWalker LLC. Licensed under the Apache License, Version 2.0.
//
// Offline area pack reader with cryptographic trust verification:
//   legacy v1/v2: bundled Ed25519 public key -> manifest.json signature
//   schemaVersion 3: publisher hybrid verifier (Ed25519 + ML-DSA-65) -> per-file SHA-256 + byte size -> validated JSON.
//
// Also enforces rollback floor protection (minimumBuiltAt + sequence + persisted PackRollbackStore)
// so a compromised mirror or stale cache can never downgrade a device to an older,
// superseded evacuation pack, including a v3-to-legacy replacement after a sequence floor exists.
//
// Crypto comes from swift-crypto 4.2.0 on every platform so ML-DSA-65 and the
// rest of the pack crypto path share one implementation.

import Foundation
import Crypto

public struct PackFileEntry: Equatable, Sendable, Codable {
    public let path: String
    public let sha256: String
    public let bytes: Int
    public let fileClass: String?
    public let sourceId: String?
    public let license: String?
    public let attribution: String?
    public let licenseUrl: String?
    public let offer: String?
    public let databaseType: String?
    public let disclaimer: String?
    public let disclaimerKey: String?
    public let assemblyLimitsKey: String?
    public let assemblyLimitsKeys: [String]?
    public let landcoverDetected: Bool?

    private enum CodingKeys: String, CodingKey {
        case path, sha256, bytes, sourceId, license, attribution
        case fileClass = "class"
        case licenseUrl, offer, databaseType, disclaimer, disclaimerKey
        case assemblyLimitsKey, assemblyLimitsKeys, landcoverDetected
    }
}

public struct PackDatasetInput: Equatable, Sendable, Codable {
    public let inputPath: String?
    public let pinnedUrl: String?
    public let archivePath: String?
    public let sha256: String?
    public let bytes: Int?
    public let archiveSha256: String?
    public let archiveBytes: Int?
}

public struct PackDatasetSource: Equatable, Sendable, Codable {
    public let id: String
    public let dataset: String
    public let version: String
    public let license: String
    public let attribution: String
    public let retrievedAt: String?
    public let licenseUrl: String?
    public let offer: String?
    public let databaseType: String?
    public let disclaimer: String?
    public let disclaimerKey: String?
    public let assemblyLimitsKey: String?
    public let assemblyLimitsKeys: [String]?
    public let disclaimerSet: String?
    public let attributionKey: String?
    public let zoneSemantics: ZoneSemantics?
    public let zoneSemanticsKey: String?
    public let input: PackDatasetInput?
}

public struct PackAttributionEntry: Equatable, Sendable, Codable {
    public let id: String
    public let files: [String]
    public let license: String
    public let attribution: String
    public let licenseUrl: String?
    public let offer: String?
    public let databaseType: String?
    public let disclaimer: String?
    public let disclaimerKey: String?
    public let assemblyLimitsKey: String?
    public let assemblyLimitsKeys: [String]?
    public let upstream: String?
    public let landcoverDetected: Bool?
}

public struct PackSignature: Equatable, Sendable, Codable {
    public let algorithm: String
    public let keyId: String
    public let value: String

    public init(algorithm: String, keyId: String, value: String) {
        self.algorithm = algorithm
        self.keyId = keyId
        self.value = value
    }
}

public struct PackMultiSignature: Equatable, Sendable, Codable {
    public let alg: String
    public let keyId: String
    public let value: String

    public init(alg: String, keyId: String, value: String) {
        self.alg = alg
        self.keyId = keyId
        self.value = value
    }
}

public struct PackBuildProvenance: Equatable, Sendable, Codable {
    public let builderVersion: String
    public let reproducible: Bool
    public let transparencyLogIndex: Int?

    public init(builderVersion: String, reproducible: Bool, transparencyLogIndex: Int? = nil) {
        self.builderVersion = builderVersion
        self.reproducible = reproducible
        self.transparencyLogIndex = transparencyLogIndex
    }
}

public struct PackManifest: Equatable, Sendable, Codable {
    public let schemaVersion: Int
    public let packId: String
    public let region: String
    public let builtAt: String
    public let sources: [PackDatasetSource]
    public let files: [PackFileEntry]
    public let safetyInventory: String?
    public let areaNames: String?
    public let packVersion: String?
    public let bounds: BBox?
    public let distribution: String?
    public let license: String?
    public let attribution: [PackAttributionEntry]?
    public let signature: PackSignature?
    public let publisherId: String?
    public let sequence: Int64?
    public let publishedAt: String?
    public let expires: String?
    public let buildProvenance: PackBuildProvenance?
    public let signatures: [PackMultiSignature]?
    public let type: String?
    public let specVersion: Int?

    private enum CodingKeys: String, CodingKey {
        case schemaVersion, packId, region, builtAt, sources, files
        case safetyInventory, areaNames, packVersion, bounds, distribution, license, attribution
        case signature, publisherId, sequence, publishedAt, expires, buildProvenance, signatures
        case type = "_type"
        case specVersion
    }

    public init(
        schemaVersion: Int, packId: String, region: String, builtAt: String,
        sources: [PackDatasetSource], files: [PackFileEntry],
        safetyInventory: String? = nil, areaNames: String? = nil, packVersion: String? = nil,
        bounds: BBox? = nil, distribution: String? = nil, license: String? = nil,
        attribution: [PackAttributionEntry]? = nil, signature: PackSignature? = nil,
        publisherId: String? = nil, sequence: Int64? = nil, publishedAt: String? = nil,
        expires: String? = nil, buildProvenance: PackBuildProvenance? = nil,
        signatures: [PackMultiSignature]? = nil,
        type: String? = nil, specVersion: Int? = nil
    ) {
        self.schemaVersion = schemaVersion
        self.packId = packId
        self.region = region
        self.builtAt = builtAt
        self.sources = sources
        self.files = files
        self.safetyInventory = safetyInventory
        self.areaNames = areaNames
        self.packVersion = packVersion
        self.bounds = bounds
        self.distribution = distribution
        self.license = license
        self.attribution = attribution
        self.signature = signature
        self.publisherId = publisherId
        self.sequence = sequence
        self.publishedAt = publishedAt
        self.expires = expires
        self.buildProvenance = buildProvenance
        self.signatures = signatures
        self.type = type
        self.specVersion = specVersion
    }
}

public struct TrustedPackKeyRecord: Equatable, Sendable, Codable {
    public let keyId: String
    public let algorithm: String
    public let publicKeySpkiBase64: String
    public let createdAt: String
    public let purpose: String
}

public enum PackError: Error, LocalizedError, Equatable, Sendable {
    case invalidManifest(String)
    case rollbackRejected(packId: String, builtAt: String)
    case unsignedManifest
    case invalidSignature
    case missingFileEntry(String)
    case fileVerificationFailed(path: String, reason: PackFileErrorReason)
    case invalidFileContent(String)
    case unknownSourceId(String)

    public var errorDescription: String? {
        switch self {
        case .invalidManifest(let detail): return "Invalid pack manifest: \(detail)"
        case .rollbackRejected(let id, let builtAt): return "Pack \(id) build \(builtAt) predates the trusted minimum"
        case .unsignedManifest: return "Pack manifest is unsigned"
        case .invalidSignature: return "Pack manifest signature is invalid"
        case .missingFileEntry(let path): return "Missing pack entry \(path)"
        case .fileVerificationFailed(let path, let reason): return "Pack file \(path) failed verification (\(reason.rawValue))"
        case .invalidFileContent(let path): return "Invalid pack file \(path)"
        case .unknownSourceId(let id): return "Unknown source ID \(id)"
        }
    }
}

public enum PackFileErrorReason: String, Equatable, Sendable {
    case sizeMismatch = "size-mismatch"
    case hashMismatch = "hash-mismatch"
    case unreadable
}

public struct PackFileError: Equatable, Sendable {
    public let path: String
    public let reason: PackFileErrorReason
}

public struct PackVerificationResult: Equatable, Sendable {
    public let ok: Bool
    public let errors: [PackFileError]
}

/// Abstract byte source for a pack (local folder on disk, downloaded cache, or in-memory test fixture).
public protocol PackSource: Sendable {
    func getBytes(path: String) async throws -> Data
}

/// Persists the highest verified `builtAt` timestamp and schemaVersion 3 sequence
/// seen for each `packId` to block rollback attacks.
public protocol PackRollbackStore: Sendable {
    func getMinimumBuiltAt(packId: String) async -> String?
    func acceptBuiltAt(packId: String, builtAt: String) async -> Bool
    func getMinimumSequence(packId: String) async -> Int64?
    func acceptSequence(packId: String, sequence: Int64) async -> Bool
    /// Compare and advance builtAt and sequence together. Failure leaves both floors unchanged.
    func acceptFloors(packId: String, builtAt: String, sequence: Int64?) async -> Bool
}

/// Simple actor-backed in-memory rollback store (used in tests or ephemeral runs).
public actor InMemoryRollbackStore: PackRollbackStore {
    private var floors: [String: String] = [:]
    private var sequences: [String: Int64] = [:]

    public init(initialFloors: [String: String] = [:]) {
        self.floors = initialFloors
    }

    public func getMinimumBuiltAt(packId: String) -> String? {
        floors[packId]
    }

    public func acceptBuiltAt(packId: String, builtAt: String) -> Bool {
        guard let candidate = Validation.parseTimestamp(builtAt) else { return false }
        if let existingStr = floors[packId],
           let existing = Validation.parseTimestamp(existingStr),
           candidate < existing {
            return false
        }
        floors[packId] = builtAt
        return true
    }

    public func getMinimumSequence(packId: String) -> Int64? {
        sequences[packId]
    }

    public func acceptSequence(packId: String, sequence: Int64) -> Bool {
        if let existing = sequences[packId], sequence < existing { return false }
        sequences[packId] = sequence
        return true
    }

    public func acceptFloors(packId: String, builtAt: String, sequence: Int64?) -> Bool {
        guard let candidate = Validation.parseTimestamp(builtAt) else { return false }
        if let existingStr = floors[packId],
           let existing = Validation.parseTimestamp(existingStr),
           candidate < existing {
            return false
        }
        if let existingSeq = sequences[packId], sequence == nil || sequence! < existingSeq {
            return false
        }
        floors[packId] = builtAt
        if let sequence { sequences[packId] = sequence }
        return true
    }
}

/// File-backed pack source reading relative paths inside a local directory.
public struct DirectoryPackSource: PackSource {
    public let directoryURL: URL

    public init(directoryURL: URL) {
        self.directoryURL = directoryURL
    }

    public func getBytes(path: String) async throws -> Data {
        let url = directoryURL.appendingPathComponent(path)
        return try Data(contentsOf: url)
    }
}

/// Ed25519 signature verifier backed by CryptoKit (iOS/macOS) or swift-crypto (Linux).
public struct Ed25519PackVerifier: Sendable {
    /// Fixed 12-byte ASN.1 SubjectPublicKeyInfo (SPKI) prefix for an Ed25519 public key (OID 1.3.101.112).
    private static let ed25519SpkiPrefix: [UInt8] = [
        0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00
    ]

    private let keysById: [String: Curve25519.Signing.PublicKey]

    public init(rawPublicKeys: [String: Data]) throws {
        var map: [String: Curve25519.Signing.PublicKey] = [:]
        for (id, raw) in rawPublicKeys {
            map[id] = try Curve25519.Signing.PublicKey(rawRepresentation: raw)
        }
        self.keysById = map
    }

    public init(records: [TrustedPackKeyRecord]) throws {
        var map: [String: Curve25519.Signing.PublicKey] = [:]
        for record in records where record.algorithm == "Ed25519" {
            guard let spki = Data(base64Encoded: record.publicKeySpkiBase64),
                  spki.count == 44,
                  Array(spki.prefix(12)) == Self.ed25519SpkiPrefix else {
                continue
            }
            let rawKey = spki.suffix(32)
            map[record.keyId] = try Curve25519.Signing.PublicKey(rawRepresentation: rawKey)
        }
        self.keysById = map
    }

    /// Loads the production trusted public keys bundled in Resources/trusted-pack-keys.json.
    public static func bundledProductionVerifier() throws -> Ed25519PackVerifier {
        guard let url = Bundle.module.url(forResource: "trusted-pack-keys", withExtension: "json", subdirectory: "Resources")
                ?? Bundle.module.url(forResource: "trusted-pack-keys", withExtension: "json"),
              let data = try? Data(contentsOf: url) else {
            throw PackError.invalidManifest("Missing bundled trusted-pack-keys.json")
        }
        let records = try JSONDecoder().decode([TrustedPackKeyRecord].self, from: data)
        return try Ed25519PackVerifier(records: records)
    }

    private static let base64SigRegex = try! NSRegularExpression(pattern: #"^[A-Za-z0-9+/]{86}==$"#)

    /// Verifies a 64-byte base64 Ed25519 signature over the canonical manifest payload.
    public func verify(payload: Data, signature: PackSignature) -> Bool {
        guard signature.algorithm == "Ed25519",
              let publicKey = keysById[signature.keyId] else {
            return false
        }
        let range = NSRange(signature.value.startIndex..., in: signature.value)
        guard Self.base64SigRegex.firstMatch(in: signature.value, range: range) != nil,
              let sigBytes = Data(base64Encoded: signature.value),
              sigBytes.count == 64 else {
            return false
        }
        return publicKey.isValidSignature(sigBytes, for: payload)
    }
}

public enum PackCrypto {
    /// Computes lowercase 64-hex SHA-256 digest of `data`.
    public static func sha256Hex(_ data: Data) -> String {
        let digest = SHA256.hash(data: data)
        return digest.map { String(format: "%02x", $0) }.joined()
    }

    /// Encodes the signed fields of `manifest` in the EXACT fixed JSON key order
    /// defined by `packSignaturePayload` in packages/core/src/pack/index.ts.
    ///
    /// Why field order is hardcoded here:
    /// JSONEncoder does not guarantee cross-platform key order unless we emit the
    /// exact key sequence explicitly. Reordering, adding, or dropping any field would
    /// break signature verification against packs signed by packages/pack-builder.
    public static func signaturePayload(for manifest: PackManifest) -> Data {
        let v2 = (manifest.schemaVersion >= 2)
        let v3 = (manifest.schemaVersion == 3)
        var parts: [String] = []
        parts.append("\"schemaVersion\":\(manifest.schemaVersion)")
        parts.append("\"packId\":\(jsonString(manifest.packId))")
        parts.append("\"region\":\(jsonString(manifest.region))")
        parts.append("\"builtAt\":\(jsonString(manifest.builtAt))")
        if v3 {
            parts.insert("\"specVersion\":\(manifest.specVersion ?? 1)", at: 0)
            parts.insert("\"_type\":\(jsonString(manifest.type ?? "evacup-pack-manifest"))", at: 0)
            if let publisherId = manifest.publisherId { parts.append("\"publisherId\":\(jsonString(publisherId))") }
            if let sequence = manifest.sequence { parts.append("\"sequence\":\(sequence)") }
            if let publishedAt = manifest.publishedAt { parts.append("\"publishedAt\":\(jsonString(publishedAt))") }
            if let expires = manifest.expires { parts.append("\"expires\":\(jsonString(expires))") }
        }

        let sourcesJson = manifest.sources.map { entry -> String in
            var fields: [String] = [
                "\"id\":\(jsonString(entry.id))",
                "\"dataset\":\(jsonString(entry.dataset))",
                "\"version\":\(jsonString(entry.version))",
                "\"license\":\(jsonString(entry.license))",
                "\"attribution\":\(jsonString(entry.attribution))"
            ]
            if v2 {
                appendOptionalString(&fields, "retrievedAt", entry.retrievedAt)
                appendLicenseFields(&fields, licenseUrl: entry.licenseUrl, offer: entry.offer,
                                    databaseType: entry.databaseType, disclaimer: entry.disclaimer,
                                    disclaimerKey: entry.disclaimerKey, assemblyLimitsKey: entry.assemblyLimitsKey,
                                    assemblyLimitsKeys: entry.assemblyLimitsKeys)
                appendOptionalString(&fields, "disclaimerSet", entry.disclaimerSet)
                appendOptionalString(&fields, "attributionKey", entry.attributionKey)
                appendOptionalString(&fields, "zoneSemantics", entry.zoneSemantics?.rawValue)
                appendOptionalString(&fields, "zoneSemanticsKey", entry.zoneSemanticsKey)
                if let inp = entry.input {
                    var inpFields: [String] = []
                    appendOptionalString(&inpFields, "inputPath", inp.inputPath)
                    appendOptionalString(&inpFields, "pinnedUrl", inp.pinnedUrl)
                    appendOptionalString(&inpFields, "archivePath", inp.archivePath)
                    appendOptionalString(&inpFields, "sha256", inp.sha256)
                    if let b = inp.bytes { inpFields.append("\"bytes\":\(b)") }
                    appendOptionalString(&inpFields, "archiveSha256", inp.archiveSha256)
                    if let ab = inp.archiveBytes { inpFields.append("\"archiveBytes\":\(ab)") }
                    fields.append("\"input\":{\(inpFields.joined(separator: ","))}")
                }
            }
            return "{\(fields.joined(separator: ","))}"
        }.joined(separator: ",")
        parts.append("\"sources\":[\(sourcesJson)]")

        let filesJson = manifest.files.map { entry -> String in
            var fields: [String] = [
                "\"path\":\(jsonString(entry.path))",
                "\"sha256\":\(jsonString(entry.sha256))",
                "\"bytes\":\(entry.bytes)"
            ]
            if v2 {
                appendOptionalString(&fields, "class", entry.fileClass)
                appendOptionalString(&fields, "sourceId", entry.sourceId)
                appendOptionalString(&fields, "license", entry.license)
                appendOptionalString(&fields, "attribution", entry.attribution)
                appendLicenseFields(&fields, licenseUrl: entry.licenseUrl, offer: entry.offer,
                                    databaseType: entry.databaseType, disclaimer: entry.disclaimer,
                                    disclaimerKey: entry.disclaimerKey, assemblyLimitsKey: entry.assemblyLimitsKey,
                                    assemblyLimitsKeys: entry.assemblyLimitsKeys)
                if let lc = entry.landcoverDetected {
                    fields.append("\"landcoverDetected\":\(lc ? "true" : "false")")
                }
            }
            return "{\(fields.joined(separator: ","))}"
        }.joined(separator: ",")
        parts.append("\"files\":[\(filesJson)]")

        if v2 {
            appendOptionalString(&parts, "safetyInventory", manifest.safetyInventory)
            appendOptionalString(&parts, "areaNames", manifest.areaNames)
            appendOptionalString(&parts, "packVersion", manifest.packVersion)
            if let b = manifest.bounds {
                parts.append("\"bounds\":[\(jsonNumber(b.west)),\(jsonNumber(b.south)),\(jsonNumber(b.east)),\(jsonNumber(b.north))]")
            }
            appendOptionalString(&parts, "distribution", manifest.distribution)
            appendOptionalString(&parts, "license", manifest.license)
            if let credits = manifest.attribution {
                let creditsJson = credits.map { entry -> String in
                    var fields: [String] = [
                        "\"id\":\(jsonString(entry.id))",
                        "\"files\":[\(entry.files.map(jsonString).joined(separator: ","))]",
                        "\"license\":\(jsonString(entry.license))",
                        "\"attribution\":\(jsonString(entry.attribution))"
                    ]
                    appendLicenseFields(&fields, licenseUrl: entry.licenseUrl, offer: entry.offer,
                                        databaseType: entry.databaseType, disclaimer: entry.disclaimer,
                                        disclaimerKey: entry.disclaimerKey, assemblyLimitsKey: entry.assemblyLimitsKey,
                                        assemblyLimitsKeys: entry.assemblyLimitsKeys)
                    appendOptionalString(&fields, "upstream", entry.upstream)
                    if let lc = entry.landcoverDetected {
                        fields.append("\"landcoverDetected\":\(lc ? "true" : "false")")
                    }
                    return "{\(fields.joined(separator: ","))}"
                }.joined(separator: ",")
                parts.append("\"attribution\":[\(creditsJson)]")
            }
        }

        if v3 {
            if let provenance = manifest.buildProvenance {
                var provenanceFields = [
                    "\"builderVersion\":\(jsonString(provenance.builderVersion))",
                    "\"reproducible\":\(provenance.reproducible ? "true" : "false")"
                ]
                if let index = provenance.transparencyLogIndex {
                    provenanceFields.append("\"transparencyLogIndex\":\(index)")
                }
                parts.append("\"buildProvenance\":{\(provenanceFields.joined(separator: ","))}")
            }
            let signaturePairs = (manifest.signatures ?? []).map {
                "{\"alg\":\(jsonString($0.alg)),\"keyId\":\(jsonString($0.keyId))}"
            }.joined(separator: ",")
            parts.append("\"signatures\":[\(signaturePairs)]")
        } else {
            let signature = manifest.signature ?? PackSignature(algorithm: "Ed25519", keyId: "", value: "")
            parts.append("\"signature\":{\"algorithm\":\(jsonString(signature.algorithm)),\"keyId\":\(jsonString(signature.keyId))}")
        }
        return Data("{\(parts.joined(separator: ","))}".utf8)
    }

    private static func appendOptionalString(_ fields: inout [String], _ key: String, _ value: String?) {
        if let value {
            fields.append("\"\(key)\":\(jsonString(value))")
        }
    }

    private static func appendLicenseFields(
        _ fields: inout [String],
        licenseUrl: String?,
        offer: String?,
        databaseType: String?,
        disclaimer: String?,
        disclaimerKey: String?,
        assemblyLimitsKey: String?,
        assemblyLimitsKeys: [String]?
    ) {
        appendOptionalString(&fields, "licenseUrl", licenseUrl)
        appendOptionalString(&fields, "offer", offer)
        appendOptionalString(&fields, "databaseType", databaseType)
        appendOptionalString(&fields, "disclaimer", disclaimer)
        appendOptionalString(&fields, "disclaimerKey", disclaimerKey)
        appendOptionalString(&fields, "assemblyLimitsKey", assemblyLimitsKey)
        if let keys = assemblyLimitsKeys {
            fields.append("\"assemblyLimitsKeys\":[\(keys.map(jsonString).joined(separator: ","))]")
        }
    }

    private static func jsonString(_ value: String) -> String {
        let encoder = JSONEncoder()
        // JSONEncoder escapes URL slashes by default, changing the signed bytes and breaking Ed25519 verification.
        encoder.outputFormatting = [.withoutEscapingSlashes]
        let data = try! encoder.encode(value)
        return String(data: data, encoding: .utf8)!
    }

    private static func jsonNumber(_ value: Double) -> String {
        if value.truncatingRemainder(dividingBy: 1) == 0 && abs(value) < 1e15 {
            return String(Int64(value))
        }
        return String(value)
    }
}

public struct PackReaderOptions: Sendable {
    public let minimumBuiltAt: String?
    public let minimumSequence: Int64?
    public let now: String?
    public let verifier: Ed25519PackVerifier?
    public let hybridVerifier: HybridPackVerifier?
    public let allowUnsigned: Bool
    public let rollbackStore: PackRollbackStore?
    /// Staging verification reads floors without writing them. Floors advance only
    /// after signature, hash, expiry, publisher authorization, revocation,
    /// geographic scope, and trust-cache checks all pass.
    public let commitRollbackFloors: Bool
    /// Extra floor keys besides the signed packId, typically the catalog areaId
    /// and a legacy lineage slug.
    public let rollbackIds: [String]

    public init(
        minimumBuiltAt: String? = nil,
        minimumSequence: Int64? = nil,
        now: String? = nil,
        verifier: Ed25519PackVerifier? = nil,
        hybridVerifier: HybridPackVerifier? = nil,
        allowUnsigned: Bool = false,
        rollbackStore: PackRollbackStore? = nil,
        commitRollbackFloors: Bool = true,
        rollbackIds: [String] = []
    ) {
        self.minimumBuiltAt = minimumBuiltAt
        self.minimumSequence = minimumSequence
        self.now = now
        self.verifier = verifier
        self.hybridVerifier = hybridVerifier
        self.allowUnsigned = allowUnsigned
        self.rollbackStore = rollbackStore
        self.commitRollbackFloors = commitRollbackFloors
        self.rollbackIds = rollbackIds
    }
}

/// Fail-closed reader for one offline evacuation pack.
/// Checks manifest structure -> rollback floor -> Ed25519 signature -> per-file size & SHA-256 -> JSON schema.
public actor PackReader {
    private let source: PackSource
    private let options: PackReaderOptions
    private var cachedManifest: PackManifest?

    private static let digestRegex = try! NSRegularExpression(pattern: #"^[a-fA-F0-9]{64}$"#)
    private static let safeSegmentRegex = try! NSRegularExpression(pattern: #"^[a-zA-Z0-9_](?:[a-zA-Z0-9._@ -]*[a-zA-Z0-9._@-])?$"#)

    public init(source: PackSource, options: PackReaderOptions = .init()) {
        self.source = source
        self.options = options
    }

    private static func isSafePath(_ path: String) -> Bool {
        guard !path.isEmpty, path != "manifest.json" else { return false }
        return path.split(separator: "/", omittingEmptySubsequences: false).allSatisfy { segment in
            let s = String(segment)
            return safeSegmentRegex.firstMatch(in: s, range: NSRange(s.startIndex..., in: s)) != nil
        }
    }

    private static func isValidManifest(_ manifest: PackManifest) -> Bool {
        guard manifest.schemaVersion == 1 || manifest.schemaVersion == 2 || manifest.schemaVersion == 3,
              Validation.isNonEmpty(manifest.packId),
              Validation.isNonEmpty(manifest.region),
              Validation.isTimestamp(manifest.builtAt),
              !manifest.sources.isEmpty,
              !manifest.files.isEmpty else {
            return false
        }
        if manifest.schemaVersion == 3 {
            guard manifest.type == "evacup-pack-manifest", manifest.specVersion == 1,
                  Validation.isNonEmpty(manifest.publisherId ?? ""),
                  let sequence = manifest.sequence, sequence >= 1, sequence <= 9_007_199_254_740_991,
                  Validation.isTimestamp(manifest.publishedAt ?? ""),
                  Validation.isTimestamp(manifest.expires ?? ""),
                  let provenance = manifest.buildProvenance,
                  Validation.isNonEmpty(provenance.builderVersion),
                  let signatures = manifest.signatures, !signatures.isEmpty,
                  Set(signatures.map { $0.alg + "\u{0}" + $0.keyId }).count == signatures.count,
                  signatures.allSatisfy({ ($0.alg == "Ed25519" || $0.alg == "ML-DSA-65") && Validation.isNonEmpty($0.keyId) }) else {
                return false
            }
        } else {
            guard let signature = manifest.signature,
                  signature.algorithm == "Ed25519",
                  Validation.isNonEmpty(signature.keyId) else {
                return false
            }
        }
        let sourceIds = Set(manifest.sources.map(\.id))
        guard sourceIds.count == manifest.sources.count else { return false }
        let filePaths = Set(manifest.files.map(\.path))
        guard filePaths.count == manifest.files.count else { return false }
        for file in manifest.files {
            guard isSafePath(file.path),
                  file.bytes >= 0,
                  digestRegex.firstMatch(in: file.sha256, range: NSRange(file.sha256.startIndex..., in: file.sha256)) != nil else {
                return false
            }
        }
        return true
    }

    private func isTooOld(_ manifest: PackManifest) async -> Bool {
        guard let builtDate = Validation.parseTimestamp(manifest.builtAt) else { return true }
        if let minStr = options.minimumBuiltAt,
           let minDate = Validation.parseTimestamp(minStr),
           builtDate < minDate {
            return true
        }
        let floorIds = Array(Set([manifest.packId] + options.rollbackIds))
        if let store = options.rollbackStore {
            for id in floorIds {
                if let persistedStr = await store.getMinimumBuiltAt(packId: id),
                   let persistedDate = Validation.parseTimestamp(persistedStr),
                   builtDate < persistedDate {
                    return true
                }
            }
        }
        // A configured or stored v3 sequence floor rejects v1/v2 replacements
        // regardless of build time. Ignore any unsigned sequence on legacy manifests.
        let sequence = manifest.schemaVersion == 3 ? manifest.sequence : nil
        if let minimum = options.minimumSequence, sequence == nil || sequence! < minimum { return true }
        if let store = options.rollbackStore {
            for id in floorIds {
                if let persisted = await store.getMinimumSequence(packId: id),
                   sequence == nil || sequence! < persisted {
                    return true
                }
            }
        }
        return false
    }

    private func verifyBytes(_ entry: PackFileEntry, bytes: Data) -> PackFileErrorReason? {
        if bytes.count != entry.bytes { return .sizeMismatch }
        let hex = PackCrypto.sha256Hex(bytes)
        return hex == entry.sha256.lowercased() ? nil : .hashMismatch
    }

    public func verifyFiles(_ manifest: PackManifest) async -> PackVerificationResult {
        var errors: [PackFileError] = []
        for file in manifest.files {
            do {
                let bytes = try await source.getBytes(path: file.path)
                if let reason = verifyBytes(file, bytes: bytes) {
                    errors.append(PackFileError(path: file.path, reason: reason))
                }
            } catch {
                errors.append(PackFileError(path: file.path, reason: .unreadable))
            }
        }
        return PackVerificationResult(ok: errors.isEmpty, errors: errors)
    }

    public func readManifest() async throws -> PackManifest {
        if let cached = cachedManifest { return cached }
        let bytes = try await source.getBytes(path: "manifest.json")
        guard let manifest = try? JSONDecoder().decode(PackManifest.self, from: bytes),
              Self.isValidManifest(manifest) else {
            throw PackError.invalidManifest("Failed schema validation")
        }
        if await isTooOld(manifest) {
            throw PackError.rollbackRejected(packId: manifest.packId, builtAt: manifest.builtAt)
        }
        if options.verifier != nil || options.hybridVerifier != nil {
            let unsigned = manifest.schemaVersion == 3
                ? (manifest.signatures ?? []).allSatisfy { $0.value.isEmpty }
                : (manifest.signature?.value.isEmpty ?? true)
            if unsigned {
                if !options.allowUnsigned { throw PackError.unsignedManifest }
            } else {
                let payload = PackCrypto.signaturePayload(for: manifest)
                let ok: Bool
                if manifest.schemaVersion == 3 {
                    // An Ed25519-only verifier cannot tell whether the key also requires ML-DSA-65.
                    ok = options.hybridVerifier?.verify(payload: payload, manifest: manifest) == true
                } else if let verifier = options.verifier, let signature = manifest.signature {
                    ok = verifier.verify(payload: payload, signature: signature)
                } else {
                    ok = false
                }
                guard ok else { throw PackError.invalidSignature }
                if let store = options.rollbackStore {
                    // Persist the rollback floor ONLY after signature AND every file hash pass,
                    // so a partial/corrupted download cannot lock out the last known good pack.
                    // Staging sets commitRollbackFloors=false until authorization also succeeds.
                    let verified = await verifyFiles(manifest)
                    if let firstErr = verified.errors.first {
                        throw PackError.fileVerificationFailed(path: firstErr.path, reason: firstErr.reason)
                    }
                    if options.commitRollbackFloors {
                        let sequence = manifest.schemaVersion == 3 ? manifest.sequence : nil
                        let floorIds = PackRollbackFloors.ids(
                            packId: manifest.packId,
                            areaId: manifest.packId,
                            lineage: nil
                        ) + options.rollbackIds
                        let accepted = await PackRollbackFloors.acceptAll(
                            store: store,
                            ids: Array(Set(floorIds)),
                            builtAt: manifest.builtAt,
                            sequence: sequence
                        )
                        if !accepted {
                            throw PackError.rollbackRejected(packId: manifest.packId, builtAt: manifest.builtAt)
                        }
                    }
                }
            }
        }
        cachedManifest = manifest
        return manifest
    }

    /// Expired schemaVersion 3 packs stay usable offline and report `stale`.
    public func readFreshness() async throws -> String {
        let manifest = try await readManifest()
        guard manifest.schemaVersion == 3, let expires = manifest.expires,
              let expiry = Validation.parseTimestamp(expires) else { return "fresh" }
        let now = Validation.parseTimestamp(options.now ?? ISO8601DateFormatter().string(from: Date())) ?? Date()
        return expiry < now ? "stale" : "fresh"
    }

    private func loadVerifiedFile<T: Decodable>(_ path: String, as type: T.Type) async throws -> (T, Set<String>) {
        let manifest = try await readManifest()
        guard let entry = manifest.files.first(where: { $0.path == path }) else {
            throw PackError.missingFileEntry(path)
        }
        let bytes = try await source.getBytes(path: path)
        if let reason = verifyBytes(entry, bytes: bytes) {
            throw PackError.fileVerificationFailed(path: path, reason: reason)
        }
        guard let decoded = try? JSONDecoder().decode(T.self, from: bytes) else {
            throw PackError.invalidFileContent(path)
        }
        return (decoded, Set(manifest.sources.map(\.id)))
    }

    public func loadZones() async throws -> ZoneSet {
        try await loadZones(path: "zones.json")
    }

    public func loadZones(path: String) async throws -> ZoneSet {
        let (zones, sourceIds) = try await loadVerifiedFile(path, as: ZoneSet.self)
        for zone in zones.zones {
            if !sourceIds.contains(zone.sourceId) {
                throw PackError.unknownSourceId(zone.sourceId)
            }
        }
        return zones
    }

    /// Optional flood-zones.json. Absent files return nil.
    public func loadFloodZones() async throws -> ZoneSet? {
        let manifest = try await readManifest()
        guard manifest.files.contains(where: { $0.path == "flood-zones.json" }) else { return nil }
        return try await loadZones(path: "flood-zones.json")
    }

    public func loadSafePoints() async throws -> [SafePoint] {
        struct SafePointsWrapper: Decodable {
            let safePoints: [SafePoint]?
            let points: [SafePoint]?
        }
        let manifest = try await readManifest()
        guard let entry = manifest.files.first(where: { $0.path == "safe-points.json" }) else {
            throw PackError.missingFileEntry("safe-points.json")
        }
        let bytes = try await source.getBytes(path: "safe-points.json")
        if let reason = verifyBytes(entry, bytes: bytes) {
            throw PackError.fileVerificationFailed(path: "safe-points.json", reason: reason)
        }
        let points: [SafePoint]
        if let arr = try? JSONDecoder().decode([SafePoint].self, from: bytes) {
            points = arr
        } else if let wrapped = try? JSONDecoder().decode(SafePointsWrapper.self, from: bytes),
                  let list = wrapped.points ?? wrapped.safePoints {
            points = list
        } else {
            throw PackError.invalidFileContent("safe-points.json")
        }
        let sourceIds = Set(manifest.sources.map(\.id))
        for point in points {
            if let sid = point.sourceId, !sourceIds.contains(sid) {
                throw PackError.unknownSourceId(sid)
            }
        }
        return points
    }

    public func loadGraph() async throws -> RoutingGraph {
        let (graph, _) = try await loadVerifiedFile("graph.json", as: RoutingGraph.self)
        return graph
    }
}
