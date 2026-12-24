/*
 * Copyright 2026 RidgetopWalker LLC
 * Licensed under the Apache License, Version 2.0.
 */
package com.ridgetopwalker.evacup.core.pack

import com.ridgetopwalker.evacup.core.Validation

/**
 * Rollback floors follow every identifier for an area: the signed packId, the
 * catalog areaId, and an optional legacy lineage. A v3 install under the areaId
 * therefore rejects a later v2 pack offered under the lineage slug.
 */
object PackRollbackFloors {
    fun ids(packId: String, areaId: String, lineage: String?): List<String> {
        val ids = linkedSetOf<String>()
        if (packId.isNotBlank()) ids.add(packId)
        if (areaId.isNotBlank()) ids.add(areaId)
        if (!lineage.isNullOrBlank()) ids.add(lineage)
        return ids.toList()
    }

    fun latestBuiltAt(store: RollbackStore, ids: List<String>): String? {
        var latest: String? = null
        var latestMs: Long? = null
        for (id in ids) {
            val builtAt = store.getMinimumBuiltAt(id) ?: continue
            val ms = Validation.parseTimestampMillis(builtAt) ?: continue
            if (latestMs == null || ms > latestMs) {
                latest = builtAt
                latestMs = ms
            }
        }
        return latest
    }

    fun highestSequence(store: RollbackStore, ids: List<String>): Long? =
        ids.mapNotNull { store.getMinimumSequence(it) }.maxOrNull()

    fun acceptAll(store: RollbackStore, ids: List<String>, builtAt: String, sequence: Long?): Boolean {
        val candidateMs = Validation.parseTimestampMillis(builtAt) ?: return false
        for (id in ids) {
            val existingBuilt = store.getMinimumBuiltAt(id)
            if (existingBuilt != null) {
                val existingMs = Validation.parseTimestampMillis(existingBuilt) ?: return false
                if (candidateMs < existingMs) return false
            }
            val existingSeq = store.getMinimumSequence(id)
            if (existingSeq != null && (sequence == null || sequence < existingSeq)) return false
        }
        for (id in ids) {
            if (!store.acceptFloors(id, builtAt, sequence)) return false
        }
        return true
    }
}
