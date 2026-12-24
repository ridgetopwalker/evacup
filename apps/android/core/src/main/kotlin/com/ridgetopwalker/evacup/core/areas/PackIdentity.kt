/*
 * Copyright 2026 RidgetopWalker LLC
 * Licensed under the Apache License, Version 2.0.
 */
package com.ridgetopwalker.evacup.core.areas

/**
 * Pack identity for downloads and stored offline directories.
 *
 * Pre-upgrade Long Beach installs stored the pack under the catalog areaId
 * `wa-7f4c2b8a91e0` with no `pack-id.txt` sidecar. The signed manifest packId
 * remains `long-beach-wa`. Those directories must stay readable after upgrade.
 */
object PackIdentity {
    const val LONG_BEACH_AREA_ID = "wa-7f4c2b8a91e0"
    const val LONG_BEACH_PACK_ID = "long-beach-wa"

    fun matchesRequested(manifestPackId: String, areaId: String, lineage: String?): Boolean =
        manifestPackId == areaId || (lineage != null && manifestPackId == lineage)

    fun storedMatches(
        areaId: String,
        manifestPackId: String,
        sidecarPackId: String?,
        lineage: String? = null,
    ): Boolean {
        if (!sidecarPackId.isNullOrBlank()) return manifestPackId == sidecarPackId
        if (manifestPackId == areaId) return true
        if (lineage != null && manifestPackId == lineage) return true
        return areaId == LONG_BEACH_AREA_ID && manifestPackId == LONG_BEACH_PACK_ID
    }
}
