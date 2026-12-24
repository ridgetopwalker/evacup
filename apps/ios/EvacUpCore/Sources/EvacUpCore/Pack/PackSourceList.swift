// Copyright 2026 RidgetopWalker LLC. Licensed under the Apache License, Version 2.0.
//
// Ordered pack download sources. The default is today's origin so a single-source
// install behaves as before. A source that fails signature, hash, sequence, or
// expiry checks is marked bad for the session.

import Foundation

public final class PackSourceList: @unchecked Sendable {
    public static let defaultBaseURL = URL(string: "https://app.evacup.app")!

    private let ordered: [URL]
    private var bad: Set<String> = []
    private let lock = NSLock()

    public init(sources: [URL] = [PackSourceList.defaultBaseURL]) {
        self.ordered = sources.isEmpty ? [PackSourceList.defaultBaseURL] : sources
    }

    public func sources() -> [URL] {
        lock.lock()
        defer { lock.unlock() }
        return ordered.filter { !bad.contains($0.absoluteString) }
    }

    public func markBad(_ source: URL) {
        lock.lock()
        bad.insert(source.absoluteString)
        lock.unlock()
    }
}
