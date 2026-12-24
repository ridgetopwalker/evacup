/*
 * Copyright 2026 RidgetopWalker LLC
 * Licensed under the Apache License, Version 2.0.
 */
package com.ridgetopwalker.evacup.app.data

import android.content.Context
import java.util.Locale
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.roundToInt
import kotlin.math.sin
import kotlin.math.sqrt
import com.ridgetopwalker.evacup.core.LngLat

enum class UnitsPreference(val wire: String) {
    AUTOMATIC("automatic"),
    IMPERIAL("imperial"),
    METRIC("metric");

    companion object {
        fun fromWire(value: String?): UnitsPreference = entries.firstOrNull { it.wire == value } ?: AUTOMATIC
    }
}

enum class DistanceUnits { IMPERIAL, METRIC }

/** Arrival recorded by "I've arrived", kept on this device only. */
data class ArrivalRecord(
    val pointId: String,
    val pointName: String,
    val inHazardZone: Boolean,
    /** Id of the official alert active at arrival, or null when none was active. */
    val alertId: String?,
)

/**
 * Display preferences shared with the web app: distance units, the danger-zone overlay
 * choice, auto-download on alert, the chosen town, and the last arrival. All of it stays
 * on this device.
 */
class UiPrefs(context: Context) {
    private val prefs = context.getSharedPreferences("evacup_ui_prefs_v1", Context.MODE_PRIVATE)

    fun unitsPreference(): UnitsPreference = UnitsPreference.fromWire(prefs.getString(KEY_UNITS, null))

    fun saveUnitsPreference(pref: UnitsPreference) {
        prefs.edit().putString(KEY_UNITS, pref.wire).apply()
    }

    /** Sean 2026-12-04: the hazard zone overlay starts hidden and is shown with the corner eye button. */
    fun dangerZoneShown(): Boolean = prefs.getBoolean(KEY_DANGER_ZONE, false)

    fun saveDangerZoneShown(shown: Boolean) {
        prefs.edit().putBoolean(KEY_DANGER_ZONE, shown).apply()
    }

    fun topoShown(): Boolean = prefs.getBoolean(KEY_TOPO, true)

    fun saveTopoShown(shown: Boolean) {
        prefs.edit().putBoolean(KEY_TOPO, shown).apply()
    }

    fun autoDownloadOnAlert(): Boolean = prefs.getBoolean(KEY_AUTO_DOWNLOAD, true)

    fun saveAutoDownloadOnAlert(on: Boolean) {
        prefs.edit().putBoolean(KEY_AUTO_DOWNLOAD, on).apply()
    }

    /** True when the area was picked by hand in "Choose your area" rather than detected from location. */
    fun areaChosenByUser(): Boolean = prefs.getBoolean(KEY_AREA_CHOSEN, false)

    fun saveAreaChosenByUser(chosen: Boolean) {
        prefs.edit().putBoolean(KEY_AREA_CHOSEN, chosen).apply()
    }

    fun loadArrival(): ArrivalRecord? {
        val id = prefs.getString(KEY_ARRIVAL_ID, null) ?: return null
        val name = prefs.getString(KEY_ARRIVAL_NAME, null) ?: return null
        return ArrivalRecord(
            pointId = id,
            pointName = name,
            inHazardZone = prefs.getBoolean(KEY_ARRIVAL_HAZARD, false),
            alertId = prefs.getString(KEY_ARRIVAL_ALERT, null),
        )
    }

    fun saveArrival(record: ArrivalRecord) {
        prefs.edit()
            .putString(KEY_ARRIVAL_ID, record.pointId)
            .putString(KEY_ARRIVAL_NAME, record.pointName)
            .putBoolean(KEY_ARRIVAL_HAZARD, record.inHazardZone)
            .putString(KEY_ARRIVAL_ALERT, record.alertId)
            .apply()
    }

    fun clearArrival() {
        prefs.edit()
            .remove(KEY_ARRIVAL_ID)
            .remove(KEY_ARRIVAL_NAME)
            .remove(KEY_ARRIVAL_HAZARD)
            .remove(KEY_ARRIVAL_ALERT)
            .apply()
    }

    companion object {
        private const val KEY_UNITS = "distance_units"
        private const val KEY_DANGER_ZONE = "danger_zone_shown"
        private const val KEY_TOPO = "topo_shown"
        private const val KEY_AUTO_DOWNLOAD = "auto_download_on_alert"
        private const val KEY_AREA_CHOSEN = "area_chosen_by_user"
        private const val KEY_ARRIVAL_ID = "arrival_point_id"
        private const val KEY_ARRIVAL_NAME = "arrival_point_name"
        private const val KEY_ARRIVAL_HAZARD = "arrival_in_hazard"
        private const val KEY_ARRIVAL_ALERT = "arrival_alert_id"

        // Automatic units: feet/miles for US, Liberia, Myanmar and UK locales, metres/km elsewhere.
        private val IMPERIAL_REGIONS = setOf("US", "LR", "MM", "GB")

        fun resolveUnits(pref: UnitsPreference, locale: Locale = Locale.getDefault()): DistanceUnits = when (pref) {
            UnitsPreference.IMPERIAL -> DistanceUnits.IMPERIAL
            UnitsPreference.METRIC -> DistanceUnits.METRIC
            UnitsPreference.AUTOMATIC -> if (locale.country.uppercase(Locale.ROOT) in IMPERIAL_REGIONS) {
                DistanceUnits.IMPERIAL
            } else {
                DistanceUnits.METRIC
            }
        }

        fun unitsLabel(units: DistanceUnits): String = if (units == DistanceUnits.IMPERIAL) "Feet and miles" else "Metres and km"

        /** Same rounding as the web app: feet to the nearest 10 ft, miles to one decimal. */
        fun formatDistance(meters: Double, units: DistanceUnits): String {
            if (!meters.isFinite() || meters <= 0.0) return ""
            if (units == DistanceUnits.METRIC) {
                if (meters >= 1000.0) {
                    val km = meters / 1000.0
                    return if (km >= 10) km.roundToInt().toString() + " km" else (Math.round(km * 10) / 10.0).toString() + " km"
                }
                val n = if (meters >= 100) (meters / 10).roundToInt() * 10 else meters.roundToInt()
                return n.toString() + " m"
            }
            val feet = meters * 3.28084
            if (feet < 1000.0) return (maxOf(10, (feet / 10).roundToInt() * 10)).toString() + " ft"
            val mi = meters / 1609.344
            if (mi >= 10) return mi.roundToInt().toString() + " mi"
            val oneDecimal = Math.round(mi * 10) / 10.0
            return (if (oneDecimal == Math.floor(oneDecimal)) oneDecimal.toInt().toString() else oneDecimal.toString()) + " mi"
        }

        private val DIRECTIONS = listOf("north", "northeast", "east", "southeast", "south", "southwest", "west", "northwest")

        fun straightLineMeters(from: LngLat, to: LngLat): Double {
            val r = 6_371_008.8
            val dLat = Math.toRadians(to.lat - from.lat)
            val dLon = Math.toRadians(to.lng - from.lng)
            val a = sin(dLat / 2) * sin(dLat / 2) +
                cos(Math.toRadians(from.lat)) * cos(Math.toRadians(to.lat)) * sin(dLon / 2) * sin(dLon / 2)
            return 2 * r * Math.asin(minOf(1.0, sqrt(a)))
        }

        fun directionWord(from: LngLat, to: LngLat): String {
            val lat1 = Math.toRadians(from.lat)
            val lat2 = Math.toRadians(to.lat)
            val dLon = Math.toRadians(to.lng - from.lng)
            val y = sin(dLon) * cos(lat2)
            val x = cos(lat1) * sin(lat2) - sin(lat1) * cos(lat2) * cos(dLon)
            val bearing = (Math.toDegrees(atan2(y, x)) + 360.0) % 360.0
            return DIRECTIONS[(bearing / 45.0).roundToInt() % 8]
        }

        /** "0.4 mi northeast", or empty without a fix. */
        fun distanceDirectionText(from: LngLat?, to: LngLat?, units: DistanceUnits): String {
            if (from == null || to == null) return ""
            val d = formatDistance(maxOf(straightLineMeters(from, to), 1.0), units)
            return if (d.isEmpty()) "" else d + " " + directionWord(from, to)
        }
    }
}
