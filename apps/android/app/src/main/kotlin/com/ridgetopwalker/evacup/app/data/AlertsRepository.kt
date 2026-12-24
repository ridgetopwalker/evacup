/*
 * Copyright 2026 RidgetopWalker LLC
 * Licensed under the Apache License, Version 2.0.
 */
package com.ridgetopwalker.evacup.app.data

import android.content.Context
import com.ridgetopwalker.evacup.core.CapAlert
import com.ridgetopwalker.evacup.core.CapParseResult
import com.ridgetopwalker.evacup.core.Validation
import com.ridgetopwalker.evacup.core.areas.AreaIndexEntry
import com.ridgetopwalker.evacup.core.cap.CapParser
import com.ridgetopwalker.evacup.core.json.Json
import com.ridgetopwalker.evacup.core.json.JsonValue
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.time.Instant

data class StoredAlertRecord(
    val id: String,
    val contentHash: String,
    val event: String,
    val headline: String,
    val description: String,
    val instruction: String,
    val severity: String,
    val urgency: String,
    val sent: String,
    val expires: String?,
    val areaDesc: String,
    val recordedAtMs: Long,
)

data class AlertsSnapshot(
    val activeAlerts: List<CapAlert>,
    val history30Days: List<StoredAlertRecord>,
    val lastUpdatedIso: String?,
    val feedFresh: Boolean,
)

/**
 * Fetches official NWS alerts strictly by area/state code (NEVER sends GPS
 * coordinates over the network!), folds them via :core's CapParser.getActiveAlerts,
 * and maintains a searchable 30-day local alert history on the device.
 */
class AlertsRepository(context: Context) {
    companion object {
        private const val THIRTY_DAYS_MS = 30L * 24L * 60L * 60L * 1000L
    }

    private val historyFile = File(context.filesDir, "alerts-history-30d.json")

    fun loadHistory30Days(nowMs: Long = System.currentTimeMillis()): List<StoredAlertRecord> {
        if (!historyFile.exists()) return emptyList()
        val cutoff = nowMs - THIRTY_DAYS_MS
        return runCatching {
            val arr = Json.parse(historyFile.readText(Charsets.UTF_8)) as? JsonValue.Arr ?: return emptyList()
            arr.items.mapNotNull { item ->
                val o = item as? JsonValue.Obj ?: return@mapNotNull null
                val recMs = (o["recordedAtMs"] as? JsonValue.Num)?.asLong ?: return@mapNotNull null
                if (recMs < cutoff) return@mapNotNull null
                StoredAlertRecord(
                    id = o.str("id") ?: return@mapNotNull null,
                    contentHash = o.str("contentHash") ?: "",
                    event = o.str("event") ?: "",
                    headline = o.str("headline") ?: "",
                    description = o.str("description") ?: "",
                    instruction = o.str("instruction") ?: "",
                    severity = o.str("severity") ?: "Unknown",
                    urgency = o.str("urgency") ?: "Unknown",
                    sent = o.str("sent") ?: "",
                    expires = o.str("expires"),
                    areaDesc = o.str("areaDesc") ?: "",
                    recordedAtMs = recMs,
                )
            }.sortedByDescending { it.recordedAtMs }
        }.getOrDefault(emptyList())
    }

    private fun saveHistory(records: List<StoredAlertRecord>) {
        val nowMs = System.currentTimeMillis()
        val cutoff = nowMs - THIRTY_DAYS_MS
        val pruned = records.filter { it.recordedAtMs >= cutoff }
            .distinctBy { it.id + ":" + it.contentHash }
            .sortedByDescending { it.recordedAtMs }
        val json = Json.arr(pruned.map { r ->
            Json.obj(
                "id" to Json.str(r.id),
                "contentHash" to Json.str(r.contentHash),
                "event" to Json.str(r.event),
                "headline" to Json.str(r.headline),
                "description" to Json.str(r.description),
                "instruction" to Json.str(r.instruction),
                "severity" to Json.str(r.severity),
                "urgency" to Json.str(r.urgency),
                "sent" to Json.str(r.sent),
                "expires" to r.expires?.let { Json.str(it) },
                "areaDesc" to Json.str(r.areaDesc),
                "recordedAtMs" to Json.num(r.recordedAtMs),
            )
        })
        historyFile.writeText(Json.stringify(json), Charsets.UTF_8)
    }

    /**
     * Queries api.weather.gov using ONLY the 2-letter NWS state area codes for
     * the user's selected area, then filters locally to matching UGC alertZones.
     */
    suspend fun refreshAlertsForArea(area: AreaIndexEntry): AlertsSnapshot = withContext(Dispatchers.IO) {
        val nowIso = Instant.now().toString()
        val nowMs = System.currentTimeMillis()
        val existingHistory = loadHistory30Days(nowMs)
        val parsed = mutableListOf<CapAlert>()
        var anySuccess = false

        for (stateCode in area.alerts.nwsAreas.distinct()) {
            runCatching {
                val url = URL("https://api.weather.gov/alerts/active?area=" + stateCode)
                val conn = (url.openConnection() as HttpURLConnection).apply {
                    requestMethod = "GET"
                    connectTimeout = 10_000
                    readTimeout = 15_000
                    setRequestProperty("Accept", "application/geo+json")
                    setRequestProperty("User-Agent", "EvacUp-Android/0.1 (dev@ridgetopwalker.com)")
                }
                try {
                    if (conn.responseCode in 200..299) {
                        val body = conn.inputStream.bufferedReader(Charsets.UTF_8).use { it.readText() }
                        val results = CapParser.parseNwsAlertCollection(Json.parse(body))
                        for (res in results) {
                            if (res is CapParseResult.Ok) parsed.add(res.alert)
                        }
                        anySuccess = true
                    }
                } finally {
                    conn.disconnect()
                }
            }
        }

        val zoneSet = area.alerts.alertZones.toSet()
        val localMatches = parsed.filter { alert ->
            alert.info.any { info ->
                info.areas.any { a -> a.geocodes.any { g -> g.valueName == "UGC" && g.value in zoneSet } }
            }
        }
        val active = CapParser.getActiveAlerts(localMatches, nowIso)

        val newRecords = active.mapNotNull { alert ->
            val info = alert.info.firstOrNull() ?: return@mapNotNull null
            StoredAlertRecord(
                id = alert.id,
                contentHash = alert.contentHash,
                event = info.event,
                headline = info.headline ?: info.event,
                description = info.description ?: "",
                instruction = info.instruction ?: "",
                severity = info.severity,
                urgency = info.urgency,
                sent = alert.sent,
                expires = info.expires,
                areaDesc = info.areas.joinToString("; ") { it.areaDesc },
                recordedAtMs = Validation.parseTimestampMillis(alert.sent) ?: nowMs,
            )
        }
        val mergedHistory = (newRecords + existingHistory)
            .distinctBy { it.id + ":" + it.contentHash }
            .sortedByDescending { it.recordedAtMs }
        if (newRecords.isNotEmpty()) saveHistory(mergedHistory)

        AlertsSnapshot(
            activeAlerts = active,
            history30Days = mergedHistory,
            lastUpdatedIso = if (anySuccess) nowIso else null,
            feedFresh = anySuccess,
        )
    }
}
