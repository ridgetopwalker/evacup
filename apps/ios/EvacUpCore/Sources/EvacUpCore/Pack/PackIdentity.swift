// Copyright 2026 RidgetopWalker LLC. Licensed under the Apache License, Version 2.0.
//
// Pack identity for downloads and stored offline directories.
//
// Pre-upgrade Long Beach installs stored the pack under the catalog areaId
// `wa-7f4c2b8a91e0` with no `pack-id.txt` sidecar. The signed manifest packId
// remains `long-beach-wa`. Those directories must stay readable after upgrade.

import Foundation

public enum PackIdentity {
    public static let longBeachAreaId = "wa-7f4c2b8a91e0"
    public static let longBeachPackId = "long-beach-wa"

    public static func matchesRequested(manifestPackId: String, areaId: String, lineage: String?) -> Bool {
        manifestPackId == areaId || (lineage != nil && manifestPackId == lineage)
    }

    public static func storedMatches(
        areaId: String,
        manifestPackId: String,
        sidecarPackId: String?,
        lineage: String? = nil
    ) -> Bool {
        if let sidecarPackId, !sidecarPackId.isEmpty {
            return manifestPackId == sidecarPackId
        }
        if manifestPackId == areaId { return true }
        if let lineage, manifestPackId == lineage { return true }
        return areaId == longBeachAreaId && manifestPackId == longBeachPackId
    }
}
