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

    public init(fileURL: URL) {
        self.fileURL = fileURL
        if let data = try? Data(contentsOf: fileURL),
           let decoded = try? JSONDecoder().decode([String: String].self, from: data) {
            self.floors = decoded
        } else {
            self.floors = [:]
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
            } catch {
                sources.markBad(source)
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
    public func downloadAndVerifyPack(areaId: String, dir: String? = nil) async throws -> LoadedOfflinePack {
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

                let manifest = try JSONDecoder().decode(PackManifest.self, from: manifestBytes)
                for file in manifest.files {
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
                    options: PackReaderOptions(
                        verifier: verifier,
                        allowUnsigned: false,
                        rollbackStore: rollbackStore
                    )
                )
                let verifiedManifest = try await stagingReader.readManifest()
                let verification = await stagingReader.verifyFiles(verifiedManifest)
                if let firstErr = verification.errors.first {
                    throw PackError.fileVerificationFailed(path: firstErr.path, reason: firstErr.reason)
                }

                let finalURL = packsRootURL.appendingPathComponent(areaId, isDirectory: true)
                if FileManager.default.fileExists(atPath: finalURL.path) {
                    try FileManager.default.removeItem(at: finalURL)
                }
                try FileManager.default.moveItem(at: stagingURL, to: finalURL)
                return try await loadVerifiedPack(areaId: areaId)
            } catch {
                lastError = error
                sources.markBad(source)
                try? FileManager.default.removeItem(at: stagingURL)
            }
        }
        throw lastError
    }

    /// Loads an already-downloaded pack from disk, re-verifying Ed25519 signature and file hashes.
    public func loadVerifiedPack(areaId: String) async throws -> LoadedOfflinePack {
        let dirURL = packsRootURL.appendingPathComponent(areaId, isDirectory: true)
        let reader = PackReader(
            source: DirectoryPackSource(directoryURL: dirURL),
            options: PackReaderOptions(
                verifier: verifier,
                allowUnsigned: false,
                rollbackStore: rollbackStore
            )
        )
        let manifest = try await reader.readManifest()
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
}
