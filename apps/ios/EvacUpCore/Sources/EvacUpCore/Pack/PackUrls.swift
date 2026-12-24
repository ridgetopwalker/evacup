// Copyright 2026 RidgetopWalker LLC. Licensed under the Apache License, Version 2.0.

import Foundation

public enum PackUrls {
    public static func packBaseURL(baseURL: URL, area: AreaIndexEntry) throws -> URL {
        try packBaseURL(baseURL: baseURL, areaId: area.areaId, dir: area.dir)
    }

    public static func packBaseURL(baseURL: URL, areaId: String, dir: String? = nil) throws -> URL {
        let packs = baseURL.appendingPathComponent("packs")
        let directory = dir?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        if directory.isEmpty {
            return try fileURL(packBaseURL: packs, relativePath: areaId)
        }

        var path = directory.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        guard path != "packs", !directory.contains("://") else {
            throw PackError.invalidManifest("Invalid pack directory: \(directory)")
        }
        if path.hasPrefix("packs/") {
            path.removeFirst("packs/".count)
        }
        return try fileURL(packBaseURL: packs, relativePath: path)
    }

    public static func manifestURL(packBaseURL: URL) -> URL {
        packBaseURL.appendingPathComponent("manifest.json")
    }

    /// Preliminary downloads must never rewrite the staged manifest.
    public static func isPreliminaryPackFile(_ path: String) -> Bool {
        !path.isEmpty && path.lowercased() != "manifest.json"
    }

    public static func fileURL(packBaseURL: URL, relativePath: String) throws -> URL {
        let segments = relativePath.components(separatedBy: "/")
        guard !relativePath.contains("://"), !relativePath.contains("\\"),
              segments.allSatisfy({ !$0.isEmpty && $0 != "." && $0 != ".." }) else {
            throw PackError.invalidManifest("Unsafe relative pack path: \(relativePath)")
        }
        // Manifest paths are raw. Foundation encodes each component once.
        return segments.reduce(packBaseURL) { $0.appendingPathComponent($1) }
    }
}
