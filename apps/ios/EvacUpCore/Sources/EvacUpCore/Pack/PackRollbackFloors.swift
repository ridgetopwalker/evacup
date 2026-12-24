// Copyright 2026 RidgetopWalker LLC. Licensed under the Apache License, Version 2.0.
//
// Rollback floors follow every identifier for an area: the signed packId, the
// catalog areaId, and an optional legacy lineage. A v3 install under the areaId
// therefore rejects a later v2 pack offered under the lineage slug.

import Foundation

public enum PackRollbackFloors {
    public static func ids(packId: String, areaId: String, lineage: String?) -> [String] {
        var ids: [String] = []
        for value in [packId, areaId, lineage ?? ""] where !value.isEmpty && !ids.contains(value) {
            ids.append(value)
        }
        return ids
    }

    public static func latestBuiltAt(store: PackRollbackStore, ids: [String]) async -> String? {
        var latest: String?
        var latestDate: Date?
        for id in ids {
            guard let builtAt = await store.getMinimumBuiltAt(packId: id),
                  let date = Validation.parseTimestamp(builtAt) else { continue }
            if latestDate == nil || date > latestDate! {
                latest = builtAt
                latestDate = date
            }
        }
        return latest
    }

    public static func highestSequence(store: PackRollbackStore, ids: [String]) async -> Int64? {
        var highest: Int64?
        for id in ids {
            guard let sequence = await store.getMinimumSequence(packId: id) else { continue }
            highest = highest.map { max($0, sequence) } ?? sequence
        }
        return highest
    }

    public static func acceptAll(
        store: PackRollbackStore,
        ids: [String],
        builtAt: String,
        sequence: Int64?
    ) async -> Bool {
        guard let candidate = Validation.parseTimestamp(builtAt) else { return false }
        for id in ids {
            if let existing = await store.getMinimumBuiltAt(packId: id) {
                guard let existingDate = Validation.parseTimestamp(existing), candidate >= existingDate else {
                    return false
                }
            }
            if let existingSeq = await store.getMinimumSequence(packId: id),
               sequence == nil || sequence! < existingSeq {
                return false
            }
        }
        for id in ids {
            if await !store.acceptFloors(packId: id, builtAt: builtAt, sequence: sequence) {
                return false
            }
        }
        return true
    }
}
