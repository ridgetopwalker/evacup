// Copyright 2026 RidgetopWalker LLC. Licensed under the Apache License, Version 2.0.
//
// Offline area pack catalog downloader, cryptographic verifier, and persistent storage.
//
// Trust chain enforced on EVERY production download before a pack can be used:
// 1. Download manifest.json and all listed files into a temporary staging folder.
//    The preliminary file loop never rewrites the staged manifest.
// 2. Legacy v1/v2 manifests verify with EvacUpCore's bundled Ed25519 production key.
//    SchemaVersion 3 requires the publisher hybrid verifier (Ed25519 + ML-DSA-65)
//    and a pinned root fingerprint configured independently of the pack source.
// 3. Verify rollback floor via FileRollbackStore (builtAt + v3 sequence). Floors
//    advance only after signature, hash, expiry, publisher authorization,
//    revocation, geographic scope, and trust-cache checks all pass.
// 4. Verify whole-file byte size and SHA-256 hash of EVERY file listed in manifest.json.
// 5. Re-check the requested area/pack identity against the cryptographically
//    verified manifest, then atomically promote the staging folder.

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
        if let data = try? JSONEncoder().encode(floors) {
            try? data.write(to: fileURL, options: .atomic)
        }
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
    private let rootPin: String?

    public init(baseURL: URL? = nil, sources: PackSourceList? = nil, rootPin: String? = nil) throws {
        let infoBase = Bundle.main.object(forInfoDictionaryKey: "EVACUP_PACK_BASE_URL") as? String
        let resolved = baseURL ?? URL(string: infoBase ?? "https://app.evacup.app")!
        self.sources = sources ?? PackSourceList(sources: [resolved])
        let infoPin = Bundle.main.object(forInfoDictionaryKey: "EVACUP_ROOT_PIN") as? String
        let configured = (rootPin ?? infoPin)?.trimmingCharacters(in: .whitespacesAndNewlines)
        self.rootPin = (configured?.isEmpty == false) ? configured : nil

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

    /// Downloads an area pack into a staging folder, verifies its signature (Ed25519 for
    /// legacy packs, hybrid Ed25519 + ML-DSA-65 for schemaVersion 3), rollback floor,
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
                if !PackIdentity.matchesRequested(manifestPackId: preview.packId, areaId: areaId, lineage: lineage) {
                    throw PackError.invalidManifest("Pack identity does not match the requested area")
                }
                for file in preview.files where PackUrls.isPreliminaryPackFile(file.path) {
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
                    options: try await readerOptions(source: source, schemaVersion: preview.schemaVersion, commitFloors: false)
                )
                let verifiedManifest = try await stagingReader.readManifest()
                if !PackIdentity.matchesRequested(
                    manifestPackId: verifiedManifest.packId, areaId: areaId, lineage: lineage
                ) {
                    throw PackError.invalidManifest("Pack identity does not match the requested area")
                }
                let verification = await stagingReader.verifyFiles(verifiedManifest)
                if let firstErr = verification.errors.first {
                    throw PackError.fileVerificationFailed(path: firstErr.path, reason: firstErr.reason)
                }
                if verifiedManifest.schemaVersion == 3, try await stagingReader.readFreshness() == "stale" {
                    throw PackError.invalidManifest("Downloaded pack is expired")
                }
                if verifiedManifest.schemaVersion == 3 {
                    let loadedTrust = try await authorize(
                        source: source, manifest: verifiedManifest, reader: stagingReader, offline: false
                    )
                    try cacheTrust(loadedTrust)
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
                    let accepted = await rollbackStore.acceptFloors(
                        packId: loaded.manifest.packId,
                        builtAt: loaded.manifest.builtAt,
                        sequence: loaded.manifest.schemaVersion == 3 ? loaded.manifest.sequence : nil
                    )
                    if !accepted {
                        throw PackError.rollbackRejected(packId: loaded.manifest.packId, builtAt: loaded.manifest.builtAt)
                    }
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

    /// Loads an already-downloaded pack from disk, re-verifying the manifest signature and file hashes.
    public func loadVerifiedPack(areaId: String) async throws -> LoadedOfflinePack {
        let dirURL = packsRootURL.appendingPathComponent(areaId, isDirectory: true)
        let previewData = try Data(contentsOf: dirURL.appendingPathComponent("manifest.json"))
        let preview = try JSONDecoder().decode(PackManifest.self, from: previewData)
        let reader = PackReader(
            source: DirectoryPackSource(directoryURL: dirURL),
            options: try await readerOptions(source: nil, schemaVersion: preview.schemaVersion, commitFloors: false)
        )
        let manifest = try await reader.readManifest()
        let bound = try? String(contentsOf: dirURL.appendingPathComponent("pack-id.txt"), encoding: .utf8)
            .trimmingCharacters(in: .whitespacesAndNewlines)
        if !PackIdentity.storedMatches(areaId: areaId, manifestPackId: manifest.packId, sidecarPackId: bound) {
            throw PackError.invalidManifest("Stored pack identity does not match the requested area")
        }
        if manifest.schemaVersion == 3 {
            _ = try await authorize(source: nil, manifest: manifest, reader: reader, offline: true)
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

    private func readerOptions(source: URL?, schemaVersion: Int, commitFloors: Bool) async throws -> PackReaderOptions {
        if schemaVersion != 3 {
            return PackReaderOptions(
                verifier: verifier, allowUnsigned: false, rollbackStore: rollbackStore,
                commitRollbackFloors: commitFloors
            )
        }
        let directory = try await loadTrust(source: source, offline: source == nil).directory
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
            rollbackStore: rollbackStore,
            commitRollbackFloors: commitFloors
        )
    }

    private struct LoadedTrust {
        let root: [String: Any]
        let directory: [String: Any]
        let revocations: [String: Any]
        let rootBytes: [(Int, Data)]
        let directoryBytes: Data
        let revocationBytes: Data
    }

    private func authorize(
        source: URL?, manifest: PackManifest, reader: PackReader, offline: Bool
    ) async throws -> LoadedTrust {
        let loaded = try await loadTrust(source: source, offline: offline)
        let trust = TrustVerifier()
        try trust.verifyRevocations(loaded.revocations, root: loaded.root)
        try trust.authorizePack(
            manifest: manifest, directory: loaded.directory, revocations: loaded.revocations, root: loaded.root,
            zones: try await reader.loadZones(), points: try await reader.loadSafePoints(),
            now: ISO8601DateFormatter().string(from: Date()),
            floodZones: try await reader.loadFloodZones()
        )
        return loaded
    }

    private func trustCacheURL(_ path: String) -> URL {
        packsRootURL.appendingPathComponent("trust-cache", isDirectory: true).appendingPathComponent(path)
    }

    private func cachedTrustData(_ path: String) throws -> Data {
        let cache = trustCacheURL(path)
        guard FileManager.default.fileExists(atPath: cache.path) else {
            throw PackError.invalidManifest("Cached trust metadata is missing: \(path)")
        }
        return try Data(contentsOf: cache)
    }

    private func trustData(source: URL?, path: String, offline: Bool) async throws -> Data {
        if offline || source == nil { return try cachedTrustData(path) }
        let origin = source!.absoluteString.hasSuffix("/packs")
            ? source!.deletingLastPathComponent()
            : source!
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
            let cache = trustCacheURL(path)
            if FileManager.default.fileExists(atPath: cache.path) { return try Data(contentsOf: cache) }
            throw error
        }
    }

    private func fetchOnlineTrust(source: URL, path: String) async throws -> Data {
        let origin = source.absoluteString.hasSuffix("/packs")
            ? source.deletingLastPathComponent()
            : source
        let url = origin.appendingPathComponent("trust").appendingPathComponent(path)
        let (data, response) = try await URLSession.shared.data(from: url)
        if let http = response as? HTTPURLResponse, http.statusCode == 404 {
            throw PackError.invalidManifest("HTTP 404 fetching trust metadata")
        }
        guard let http = response as? HTTPURLResponse, (200...299).contains(http.statusCode) else {
            throw PackError.invalidManifest("Trust metadata fetch failed")
        }
        return data
    }

    private func fetchRootOrNil(source: URL?, version: Int, offline: Bool) async throws -> Data? {
        let path = "root/\(version).json"
        if offline || source == nil {
            let cache = trustCacheURL(path)
            return FileManager.default.fileExists(atPath: cache.path) ? try Data(contentsOf: cache) : nil
        }
        do {
            return try await fetchOnlineTrust(source: source!, path: path)
        } catch let error as PackError {
            if case .invalidManifest(let detail) = error, detail.contains("HTTP 404") { return nil }
            throw error
        }
    }

    private func cachedRootVersions() throws -> [Int] {
        let chainURL = trustCacheURL("root-chain.json")
        if FileManager.default.fileExists(atPath: chainURL.path) {
            let data = try Data(contentsOf: chainURL)
            guard let object = try JSONSerialization.jsonObject(with: data) as? [String: Any],
                  let raw = object["versions"] as? [Any] else {
                throw PackError.invalidManifest("Cached root chain is invalid")
            }
            let versions = raw.compactMap { ($0 as? NSNumber)?.intValue ?? $0 as? Int }
            if versions.isEmpty || versions.count != raw.count {
                throw PackError.invalidManifest("Cached root chain is invalid")
            }
            return versions
        }
        return try RootPin.discoverVersions { version in
            let cache = trustCacheURL("root/\(version).json")
            return FileManager.default.fileExists(atPath: cache.path) ? try Data(contentsOf: cache) : nil
        }
    }

    private func cacheTrust(_ loaded: LoadedTrust) throws {
        let cacheRoot = packsRootURL.appendingPathComponent("trust-cache", isDirectory: true)
        for (version, bytes) in loaded.rootBytes {
            let dest = cacheRoot.appendingPathComponent("root/\(version).json")
            try FileManager.default.createDirectory(at: dest.deletingLastPathComponent(), withIntermediateDirectories: true)
            try bytes.write(to: dest, options: .atomic)
        }
        try loaded.directoryBytes.write(to: cacheRoot.appendingPathComponent("trust-directory.json"), options: .atomic)
        try loaded.revocationBytes.write(to: cacheRoot.appendingPathComponent("revoked-keys.json"), options: .atomic)
        let versions = loaded.rootBytes.map(\.0)
        let chain: [String: Any] = ["versions": versions, "tipVersion": versions.last ?? 1]
        let chainData = try JSONSerialization.data(withJSONObject: chain)
        try chainData.write(to: cacheRoot.appendingPathComponent("root-chain.json"), options: .atomic)
    }

    private func loadTrust(source: URL?, offline: Bool) async throws -> LoadedTrust {
        let pin = try RootPin.requireConfigured(rootPin)
        let first: Data
        if offline || source == nil {
            first = try cachedTrustData("root/1.json")
        } else {
            guard let fetched = try await fetchRootOrNil(source: source, version: 1, offline: false) else {
                throw PackError.invalidManifest("Root metadata is missing")
            }
            first = fetched
        }
        try RootPin.assertPinned(first, pin: pin)
        let versions: [Int]
        if offline || source == nil {
            versions = try cachedRootVersions()
        } else {
            versions = try await discoverOnlineRoots(source: source!)
        }
        var rootBytes: [(Int, Data)] = []
        var roots: [[String: Any]] = []
        for version in versions {
            let bytes: Data
            if version == 1 {
                bytes = first
            } else if let fetched = try await fetchRootOrNil(source: source, version: version, offline: offline) {
                bytes = fetched
            } else {
                throw PackError.invalidManifest("Root metadata is missing: root/\(version).json")
            }
            guard let object = try JSONSerialization.jsonObject(with: bytes) as? [String: Any] else {
                throw PackError.invalidManifest("Trust metadata is invalid")
            }
            rootBytes.append((version, bytes))
            roots.append(object)
        }
        let now = ISO8601DateFormatter().string(from: Date())
        let root = try TrustVerifier().walkRootChain(
            start: roots[0], successive: Array(roots.dropFirst()), now: now, allowExpired: offline
        )
        let directoryBytes = try await trustData(source: source, path: "trust-directory.json", offline: offline)
        guard let directory = try JSONSerialization.jsonObject(with: directoryBytes) as? [String: Any] else {
            throw PackError.invalidManifest("Trust metadata is invalid")
        }
        try TrustVerifier().verifyDirectory(directory, root: root, now: now, allowExpired: offline)
        let revocationBytes = try await trustData(source: source, path: "revoked-keys.json", offline: offline)
        guard let revocations = try JSONSerialization.jsonObject(with: revocationBytes) as? [String: Any] else {
            throw PackError.invalidManifest("Trust metadata is invalid")
        }
        return LoadedTrust(
            root: root, directory: directory, revocations: revocations,
            rootBytes: rootBytes, directoryBytes: directoryBytes, revocationBytes: revocationBytes
        )
    }

    private func discoverOnlineRoots(source: URL) async throws -> [Int] {
        var versions = [1]
        for version in 2...(RootPin.discoveryLimit + 1) {
            guard let _ = try await fetchRootOrNil(source: source, version: version, offline: false) else { break }
            if version > RootPin.discoveryLimit {
                throw TrustError(
                    code: "root-truncated",
                    message: "Root chain exceeds the discovery limit of \(RootPin.discoveryLimit)"
                )
            }
            versions.append(version)
        }
        return versions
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
            || text.localizedCaseInsensitiveContains("pin")
            || text.localizedCaseInsensitiveContains("unpinned")
    }
}
