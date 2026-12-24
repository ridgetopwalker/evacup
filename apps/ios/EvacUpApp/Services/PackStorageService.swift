// Copyright 2026 RidgetopWalker LLC. Licensed under the Apache License, Version 2.0.
//
// Offline area pack catalog downloader, cryptographic verifier, and persistent storage.
//
// Trust chain enforced on EVERY production download before a pack can be used:
// 1. Download manifest.json and all listed files into a temporary staging folder.
// 2. Verify manifest.json Ed25519 signature against EvacUpCore's bundled production key.
// 3. Verify rollback floor via FileRollbackStore (prevents downgrade attacks).
// 4. Verify whole-file byte size and SHA-256 hash of EVERY file listed in manifest.json.
// 5. Only after 100% pass, atomically promote the staging folder into active offline storage.

import Foundation
import EvacUpCore

/// Persists the highest verified `builtAt` timestamp per `packId` on disk in Application Support.
public actor FileRollbackStore: PackRollbackStore {
    private let fileURL: URL
    private var floors: [String: String]
    private var sequences: [String: Int64]
    private let sequenceURL: URL

    public init(fileURL: URL) {
        self.fileURL = fileURL
        self.sequenceURL = fileURL.deletingLastPathComponent().appendingPathComponent("rollback-sequences.json")
        if let data = try? Data(contentsOf: fileURL),
           let decoded = try? JSONDecoder().decode([String: String].self, from: data) {
            self.floors = decoded
        } else {
            self.floors = [:]
        }
        if let data = try? Data(contentsOf: sequenceURL),
           let decoded = try? JSONDecoder().decode([String: Int64].self, from: data) {
            self.sequences = decoded
        } else {
            self.sequences = [:]
        }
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
        if let data = try? JSONEncoder().encode(floors) {
            try? data.write(to: fileURL, options: .atomic)
        }
        return true
    }

    public func getMinimumSequence(packId: String) -> Int64? {
        sequences[packId]
    }

    public func acceptSequence(packId: String, sequence: Int64) -> Bool {
        if let existing = sequences[packId], sequence < existing { return false }
        sequences[packId] = sequence
        if let data = try? JSONEncoder().encode(sequences) {
            try? data.write(to: sequenceURL, options: .atomic)
        }
        return true
    }
}

public struct LoadedOfflinePack: Sendable {
    public let areaId: String
    public let directoryURL: URL
    public let manifest: PackManifest
    public let zones: ZoneSet
    public let safePoints: [SafePoint]
    public let graph: RoutingGraph
    /// Optional local PMTiles basemap path inside the verified pack directory.
    public let basemapPMTilesURL: URL?
}

public actor PackStorageService {
    private let sources: PackSourceList
    private let packsRootURL: URL
    private let rollbackStore: FileRollbackStore
    private let verifier: Ed25519PackVerifier

    public init(baseURL: URL? = nil, sources: PackSourceList? = nil) throws {
        let infoBase = Bundle.main.object(forInfoDictionaryKey: "EVACUP_PACK_BASE_URL") as? String
        let resolved = baseURL ?? URL(string: infoBase ?? "https://app.evacup.app")!
        self.sources = sources ?? PackSourceList(sources: [resolved])

        let appSupport = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first!
        let evacRoot = appSupport.appendingPathComponent("EvacUp", isDirectory: true)
        self.packsRootURL = evacRoot.appendingPathComponent("packs", isDirectory: true)
        try FileManager.default.createDirectory(at: packsRootURL, withIntermediateDirectories: true)

        self.rollbackStore = FileRollbackStore(fileURL: evacRoot.appendingPathComponent("rollback-floors.json"))
        self.verifier = try Ed25519PackVerifier.bundledProductionVerifier()
    }

    /// Downloads and validates the v3 area catalog (`packs/index.json`), falling back to the
    /// cached local copy when offline.
    public func fetchAreasIndex() async throws -> AreasIndex {
        let cacheURL = packsRootURL.appendingPathComponent("areas-index.json")
        for source in sources.sources() {
            let remoteURL = source.appendingPathComponent("packs/index.json")
            do {
                let (data, response) = try await URLSession.shared.data(from: remoteURL)
                if let http = response as? HTTPURLResponse, (200...299).contains(http.statusCode),
                   let parsed = AreasIndexParser.parse(data) {
                    try? data.write(to: cacheURL, options: .atomic)
                    return parsed
                }
                if let http = response as? HTTPURLResponse, (200...299).contains(http.statusCode) {
                    sources.markBad(source)
                }
            } catch {
                // A transient network failure must not disable the source for the session.
            }
        }
        let cached = try Data(contentsOf: cacheURL)
        guard let parsed = AreasIndexParser.parse(cached) else {
            throw PackError.invalidManifest("Cached areas-index.json is invalid")
        }
        return parsed
    }

    /// Lists area IDs already downloaded and verified on this iPhone.
    public func downloadedAreaIds() -> [String] {
        guard let entries = try? FileManager.default.contentsOfDirectory(
            at: packsRootURL,
            includingPropertiesForKeys: [.isDirectoryKey]
        ) else {
            return []
        }
        return entries.compactMap { url -> String? in
            let manifest = url.appendingPathComponent("manifest.json")
            guard FileManager.default.fileExists(atPath: manifest.path) else { return nil }
            return url.lastPathComponent
        }.sorted()
    }

    /// Downloads an area pack into a staging folder, verifies its Ed25519 signature, rollback floor,
    /// and every file's SHA-256 hash, then promotes it to active offline storage.
    public func downloadAndVerifyPack(areaId: String, dir: String? = nil, lineage: String? = nil) async throws -> LoadedOfflinePack {
        var lastError: Error = PackError.invalidManifest("No pack source succeeded")
        for source in sources.sources() {
            let stagingURL = packsRootURL.appendingPathComponent(".staging-\(areaId)-\(UUID().uuidString)", isDirectory: true)
            try FileManager.default.createDirectory(at: stagingURL, withIntermediateDirectories: true)
            do {
                let remotePackDir = try PackUrls.packBaseURL(baseURL: source, areaId: areaId, dir: dir)
                let manifestURL = PackUrls.manifestURL(packBaseURL: remotePackDir)
                let (manifestBytes, manifestResp) = try await URLSession.shared.data(from: manifestURL)
                guard let http = manifestResp as? HTTPURLResponse, (200...299).contains(http.statusCode) else {
                    throw PackError.invalidManifest("HTTP error downloading manifest.json")
                }
                try manifestBytes.write(to: stagingURL.appendingPathComponent("manifest.json"), options: .atomic)

                let preview = try JSONDecoder().decode(PackManifest.self, from: manifestBytes)
                if preview.packId != areaId && preview.packId != lineage {
                    throw PackError.invalidManifest("Pack identity does not match the requested area")
                }
                for file in preview.files {
                    let fileURL = try PackUrls.fileURL(packBaseURL: remotePackDir, relativePath: file.path)
                    let (fileData, fileResp) = try await URLSession.shared.data(from: fileURL)
                    guard let fHttp = fileResp as? HTTPURLResponse, (200...299).contains(fHttp.statusCode) else {
                        throw PackError.fileVerificationFailed(path: file.path, reason: .unreadable)
                    }
                    let dest = stagingURL.appendingPathComponent(file.path)
                    try FileManager.default.createDirectory(at: dest.deletingLastPathComponent(), withIntermediateDirectories: true)
                    try fileData.write(to: dest, options: .atomic)
                }

                let stagingReader = PackReader(
                    source: DirectoryPackSource(directoryURL: stagingURL),
                    options: try await readerOptions(source: source, schemaVersion: preview.schemaVersion)
                )
                let verifiedManifest = try await stagingReader.readManifest()
                let verification = await stagingReader.verifyFiles(verifiedManifest)
                if let firstErr = verification.errors.first {
                    throw PackError.fileVerificationFailed(path: firstErr.path, reason: firstErr.reason)
                }
                if verifiedManifest.schemaVersion == 3, try await stagingReader.readFreshness() == "stale" {
                    throw PackError.invalidManifest("Downloaded pack is expired")
                }
                if verifiedManifest.schemaVersion == 3 {
                    try await authorize(source: source, manifest: verifiedManifest, reader: stagingReader)
                    try await cacheTrust(source: source)
                }
                try verifiedManifest.packId.write(
                    to: stagingURL.appendingPathComponent("pack-id.txt"), atomically: true, encoding: .utf8
                )

                let finalURL = packsRootURL.appendingPathComponent(areaId, isDirectory: true)
                let backupURL = packsRootURL.appendingPathComponent(areaId + ".old", isDirectory: true)
                if FileManager.default.fileExists(atPath: backupURL.path) {
                    try FileManager.default.removeItem(at: backupURL)
                }
                if FileManager.default.fileExists(atPath: finalURL.path) {
                    try FileManager.default.moveItem(at: finalURL, to: backupURL)
                }
                do {
                    try FileManager.default.moveItem(at: stagingURL, to: finalURL)
                    let loaded = try await loadVerifiedPack(areaId: areaId)
                    try? FileManager.default.removeItem(at: backupURL)
                    return loaded
                } catch {
                    try? FileManager.default.removeItem(at: finalURL)
                    if FileManager.default.fileExists(atPath: backupURL.path) {
                        try? FileManager.default.moveItem(at: backupURL, to: finalURL)
                    }
                    throw error
                }
            } catch {
                lastError = error
                if isIntegrityFailure(error) { sources.markBad(source) }
                try? FileManager.default.removeItem(at: stagingURL)
            }
        }
        throw lastError
    }

    /// Loads an already-downloaded pack from disk, re-verifying Ed25519 signature and file hashes.
    public func loadVerifiedPack(areaId: String) async throws -> LoadedOfflinePack {
        let dirURL = packsRootURL.appendingPathComponent(areaId, isDirectory: true)
        let previewData = try Data(contentsOf: dirURL.appendingPathComponent("manifest.json"))
        let preview = try JSONDecoder().decode(PackManifest.self, from: previewData)
        let reader = PackReader(
            source: DirectoryPackSource(directoryURL: dirURL),
            options: try await readerOptions(source: nil, schemaVersion: preview.schemaVersion)
        )
        let manifest = try await reader.readManifest()
        let bound = try? String(contentsOf: dirURL.appendingPathComponent("pack-id.txt"), encoding: .utf8)
            .trimmingCharacters(in: .whitespacesAndNewlines)
        if let bound, manifest.packId != bound {
            throw PackError.invalidManifest("Stored pack identity does not match the requested area")
        }
        if bound == nil && manifest.packId != areaId {
            throw PackError.invalidManifest("Stored pack identity does not match the requested area")
        }
        if manifest.schemaVersion == 3 {
            try await authorize(source: nil, manifest: manifest, reader: reader)
        }
        let zones = try await reader.loadZones()
        let safePoints = try await reader.loadSafePoints()
        let graph = try await reader.loadGraph()

        let basemapCandidate = dirURL.appendingPathComponent("basemap.pmtiles")
        let basemapURL = FileManager.default.fileExists(atPath: basemapCandidate.path) ? basemapCandidate : nil

        return LoadedOfflinePack(
            areaId: areaId,
            directoryURL: dirURL,
            manifest: manifest,
            zones: zones,
            safePoints: OfficialPointHazard.autoAddedOfficialPoints(safePoints, zones: zones),
            graph: graph,
            basemapPMTilesURL: basemapURL
        )
    }

    public func deletePack(areaId: String) throws {
        let dirURL = packsRootURL.appendingPathComponent(areaId, isDirectory: true)
        if FileManager.default.fileExists(atPath: dirURL.path) {
            try FileManager.default.removeItem(at: dirURL)
        }
    }

    private func readerOptions(source: URL?, schemaVersion: Int) async throws -> PackReaderOptions {
        if schemaVersion != 3 {
            return PackReaderOptions(verifier: verifier, allowUnsigned: false, rollbackStore: rollbackStore)
        }
        let directory = try await loadDirectory(source: source)
        let publishers = directory["publishers"] as? [[String: Any]] ?? []
        let keys = publishers.flatMap { publisher -> [TrustedHybridKey] in
            ((publisher["keys"] as? [[String: Any]]) ?? []).map { key in
                TrustedHybridKey(
                    keyId: key["keyId"] as? String ?? "",
                    keys: ((key["keys"] as? [[String: Any]]) ?? []).map {
                        TrustedAlgorithmKey(alg: $0["alg"] as? String ?? "", publicKey: $0["publicKey"] as? String ?? "")
                    }
                )
            }
        }
        return PackReaderOptions(
            hybridVerifier: HybridPackVerifier(trustedKeys: keys),
            allowUnsigned: false,
            rollbackStore: rollbackStore
        )
    }

    private func authorize(source: URL?, manifest: PackManifest, reader: PackReader) async throws {
        let root = try await loadRoot(source: source)
        let directory = try await loadDirectory(source: source)
        let revocations = try await trustJSON(source: source, path: "revoked-keys.json")
        let trust = TrustVerifier()
        try trust.verifyRevocations(revocations, root: root)
        try trust.authorizePack(
            manifest: manifest, directory: directory, revocations: revocations, root: root,
            zones: try await reader.loadZones(), points: try await reader.loadSafePoints(),
            now: ISO8601DateFormatter().string(from: Date())
        )
    }

    private func loadRoot(source: URL?) async throws -> [String: Any] {
        var roots = [try await trustJSON(source: source, path: "root/1.json")]
        for version in 2..<20 {
            do {
                roots.append(try await trustJSON(source: source, path: "root/\(version).json"))
            } catch let error as PackError {
                if case .invalidManifest(let detail) = error, detail.contains("HTTP 404") { break }
                throw error
            }
        }
        return try TrustVerifier().walkRootChain(start: roots[0], successive: Array(roots.dropFirst()), now: ISO8601DateFormatter().string(from: Date()))
    }

    private func loadDirectory(source: URL?) async throws -> [String: Any] {
        let root = try await loadRoot(source: source)
        let directory = try await trustJSON(source: source, path: "trust-directory.json")
        try TrustVerifier().verifyDirectory(directory, root: root, now: ISO8601DateFormatter().string(from: Date()))
        return directory
    }

    private func trustJSON(source: URL?, path: String) async throws -> [String: Any] {
        let data = try await trustData(source: source, path: path)
        guard let object = try JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            throw PackError.invalidManifest("Trust metadata is invalid")
        }
        return object
    }

    private func trustData(source: URL?, path: String) async throws -> Data {
        let cache = packsRootURL.appendingPathComponent("trust-cache", isDirectory: true).appendingPathComponent(path)
        if let source {
            let origin = source.absoluteString.hasSuffix("/packs")
                ? source.deletingLastPathComponent()
                : source
            let url = origin.appendingPathComponent("trust").appendingPathComponent(path)
            do {
                let (data, response) = try await URLSession.shared.data(from: url)
                if let http = response as? HTTPURLResponse, http.statusCode == 404 {
                    throw PackError.invalidManifest("HTTP 404 fetching trust metadata")
                }
                guard let http = response as? HTTPURLResponse, (200...299).contains(http.statusCode) else {
                    throw PackError.invalidManifest("Trust metadata fetch failed")
                }
                return data
            } catch {
                if FileManager.default.fileExists(atPath: cache.path) { return try Data(contentsOf: cache) }
                throw error
            }
        }
        if FileManager.default.fileExists(atPath: cache.path) { return try Data(contentsOf: cache) }
        return try await trustData(source: sources.sources().first, path: path)
    }

    private func cacheTrust(source: URL) async throws {
        let cacheRoot = packsRootURL.appendingPathComponent("trust-cache", isDirectory: true)
        var paths = ["root/1.json", "trust-directory.json", "revoked-keys.json"]
        for version in 2..<20 {
            do {
                _ = try await trustData(source: source, path: "root/\(version).json")
                paths.append("root/\(version).json")
            } catch let error as PackError {
                if case .invalidManifest(let detail) = error, detail.contains("HTTP 404") { break }
                throw error
            }
        }
        for path in paths {
            let data = try await trustData(source: source, path: path)
            let dest = cacheRoot.appendingPathComponent(path)
            try FileManager.default.createDirectory(at: dest.deletingLastPathComponent(), withIntermediateDirectories: true)
            try data.write(to: dest, options: .atomic)
        }
    }

    private func isIntegrityFailure(_ error: Error) -> Bool {
        let text = String(describing: error)
        return text.localizedCaseInsensitiveContains("signature")
            || text.localizedCaseInsensitiveContains("hash")
            || text.localizedCaseInsensitiveContains("verification")
            || text.localizedCaseInsensitiveContains("expired")
            || text.localizedCaseInsensitiveContains("identity")
            || text.localizedCaseInsensitiveContains("rollback")
            || text.localizedCaseInsensitiveContains("scope")
            || text.localizedCaseInsensitiveContains("revoked")
    }
}
