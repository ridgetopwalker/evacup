/*
 * Copyright 2026 RidgetopWalker LLC
 * Licensed under the Apache License, Version 2.0.
 */
package com.ridgetopwalker.evacup.core.trust

import com.ridgetopwalker.evacup.core.PackManifest
import com.ridgetopwalker.evacup.core.SafePoint
import com.ridgetopwalker.evacup.core.ZoneSet
import com.ridgetopwalker.evacup.core.json.JsonValue

/**
 * Catalog rules for schemaVersion 3 packs.
 *
 * Online downloads bind the pack to the signed catalog and reject expired or
 * rolled-back catalogs. Offline reloads of an already-installed pack keep
 * publisher trust, but do not require the current global catalog.json to still
 * list that pack at the originally accepted sequence or hash.
 */
object V3CatalogPolicy {
    fun minimumVersion(offline: Boolean, stored: Long?): Long? = if (offline) null else stored

    fun authorize(
        trust: TrustVerifier,
        manifest: PackManifest,
        directory: JsonValue.Obj,
        revocations: JsonValue.Obj,
        root: JsonValue.Obj,
        catalog: JsonValue.Obj,
        manifestBytes: ByteArray,
        zones: ZoneSet,
        points: List<SafePoint>,
        now: String,
        areaId: String,
        lineage: String?,
        offline: Boolean,
        floodZones: ZoneSet? = null,
    ) {
        trust.verifyRevocations(revocations, root)
        var catalogPackId: String? = null
        var catalogPublisherId: String? = null
        var catalogSequence: Long? = null
        if (!offline) {
            val area = trust.catalogArea(catalog, manifest.packId, areaId, lineage)
            trust.assertCatalogManifest(area, manifestBytes)
            catalogPackId = area.str("packId")
            catalogPublisherId = area.str("publisherId")
            catalogSequence = (area["sequence"] as? JsonValue.Num)?.asLong
        }
        trust.authorizePack(
            manifest, directory, revocations, root, zones, points, now,
            catalogPackId = catalogPackId,
            catalogPublisherId = catalogPublisherId,
            catalogSequence = catalogSequence,
            floodZones = floodZones,
        )
    }

    fun acceptVersion(stored: Long?, next: Long): Long {
        if (next < 1) throw TrustException("catalog-rollback", "Catalog version is invalid")
        if (stored != null && next < stored) {
            throw TrustException("catalog-rollback", "Catalog version is older than the trusted minimum")
        }
        return if (stored == null || next > stored) next else stored
    }
}
