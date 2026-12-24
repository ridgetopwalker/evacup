// Copyright 2026 RidgetopWalker LLC. Licensed under the Apache License, Version 2.0.
//
// Root 1 is the pinned trust anchor. A self-signed `root/1.json` fetched from a
// pack source is not independently trusted. Production schemaVersion 3 ingestion
// fails closed until an independently configured SHA-256 fingerprint is present.
//
// Discovery matches packages/trust and packages/mirror: walk through root 99 and
// fail explicitly if root 100 exists.

import Foundation

public enum RootPin {
    public static let discoveryLimit = 99

    public static func normalize(_ pin: String) -> String {
        pin.replacingOccurrences(of: "sha256:", with: "", options: [.anchored, .caseInsensitive])
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .lowercased()
    }

    public static func requireConfigured(_ pin: String?) throws -> String {
        let value = pin?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        if value.isEmpty {
            throw TrustError(code: "root-unpinned", message: "Production v3 ingestion requires a pinned root fingerprint")
        }
        let hex = normalize(value)
        let allowed = CharacterSet(charactersIn: "0123456789abcdef")
        guard hex.count == 64, hex.unicodeScalars.allSatisfy({ allowed.contains($0) }) else {
            throw TrustError(code: "root-unpinned", message: "Pinned root fingerprint is invalid")
        }
        return hex
    }

    public static func matches(_ rootBytes: Data, pin: String) -> Bool {
        PackCrypto.sha256Hex(rootBytes) == normalize(pin)
    }

    public static func assertPinned(_ rootBytes: Data, pin: String?) throws {
        let configured = try requireConfigured(pin)
        if !matches(rootBytes, pin: configured) {
            throw TrustError(code: "root-pin", message: "Root pin does not match root/1.json")
        }
    }

    /// [fetch] returns bytes for a present root, or nil for HTTP 404.
    /// Any other failure must throw. A present root 100 is a truncated chain.
    public static func discoverVersions(fetch: (Int) throws -> Data?) throws -> [Int] {
        var versions = [1]
        for version in 2...(discoveryLimit + 1) {
            guard let bytes = try fetch(version) else { break }
            if version > discoveryLimit {
                throw TrustError(
                    code: "root-truncated",
                    message: "Root chain exceeds the discovery limit of \(discoveryLimit)"
                )
            }
            if bytes.isEmpty {
                throw TrustError(code: "root-invalid", message: "Root metadata is invalid")
            }
            versions.append(version)
        }
        return versions
    }
}
