/*
 * Copyright 2026 RidgetopWalker LLC
 * Licensed under the Apache License, Version 2.0.
 */
package com.ridgetopwalker.evacup.core.areas

import com.ridgetopwalker.evacup.core.BBox
import com.ridgetopwalker.evacup.core.LngLat
import com.ridgetopwalker.evacup.core.Validation
import com.ridgetopwalker.evacup.core.geo.Geometry
import com.ridgetopwalker.evacup.core.json.Json
import com.ridgetopwalker.evacup.core.json.JsonValue

/**
 * Version-3 downloadable area catalog (packs/index.json) and local-only area
 * auto-detection.
 *
 * Privacy guarantee: the catalog carries each area's bounding box and place
 * coordinates so the phone matches rough cell-tower/Wi-Fi location to an area
 * strictly on-device. Raw GPS coordinates are NEVER sent over the network.
 */
data class AreaIndexPlace(
    val placeId: String,
    val name: String,
    val coordinates: LngLat? = null,
)

data class AreaIndexAlerts(
    val nwsAreas: List<String>,
    val alertZones: List<String>,
    val ntwcSegments: List<List<String>>,
)

data class AreaIndexCounts(
    val far: Int,
    val bridgeDependent: Int,
    val tightTiming: Int,
)

data class AreaIndexEntry(
    val areaId: String,
    val name: String,
    val region: String,
    val state: String,
    val bounds: BBox,
    val pickablePlaces: List<AreaIndexPlace>,
    val labelOnlyPlaces: List<AreaIndexPlace>,
    val counts: AreaIndexCounts,
    val zoneSemantics: String,
    val disclaimerSet: String,
    val alerts: AreaIndexAlerts,
    val lineage: String?,
    val bytes: Long,
    val dir: String? = null,
)

data class AreasIndex(
    val version: Int,
    val areas: List<AreaIndexEntry>,
)

data class LocalAreaMatch(
    val area: AreaIndexEntry,
    val nearestPlace: AreaIndexPlace?,
    val distanceM: Double,
)

object AreasIndexParser {
    private val stateRegex = Regex("""^[A-Z]{2}$""")
    private val areaIdRegex = Regex("""^[a-z]{2}-[\da-f]{12}$""")
    private val ugcRegex = Regex("""^[A-Z]{2}[CZ]\d{3}$""")

    fun parse(jsonText: String): AreasIndex {
        val root = Json.parse(jsonText) as? JsonValue.Obj
            ?: throw IllegalArgumentException("Expected JSON object for area catalog")
        val version = (root["version"] as? JsonValue.Num)?.asInt
        if (version != 3) throw IllegalArgumentException("Unsupported areas-index version: " + version)
        val areasArr = root.arr("areas") ?: throw IllegalArgumentException("Missing areas array")
        val areas = areasArr.items.map { parseEntry(it as JsonValue.Obj) }
        return AreasIndex(version = 3, areas = areas)
    }

    private fun parsePlace(obj: JsonValue.Obj): AreaIndexPlace {
        val coords = obj.arr("coordinates")?.let {
            if (it.items.size != 2) throw IllegalArgumentException("Invalid place coordinates")
            LngLat((it.items[0] as JsonValue.Num).value, (it.items[1] as JsonValue.Num).value)
        }
        return AreaIndexPlace(
            placeId = obj.str("placeId") ?: throw IllegalArgumentException("Missing placeId"),
            name = obj.str("name") ?: throw IllegalArgumentException("Missing place name"),
            coordinates = coords,
        )
    }

    private fun parseEntry(obj: JsonValue.Obj): AreaIndexEntry {
        val state = obj.str("state") ?: throw IllegalArgumentException("Missing state")
        val areaId = obj.str("areaId") ?: throw IllegalArgumentException("Missing areaId")
        require(stateRegex.matches(state)) { "Invalid state code: " + state }
        require(areaIdRegex.matches(areaId) && areaId.startsWith(state.lowercase() + "-")) {
            "Invalid areaId: " + areaId
        }
        val bArr = obj.arr("bounds") ?: throw IllegalArgumentException("Missing bounds")
        val bounds = BBox(
            (bArr.items[0] as JsonValue.Num).value,
            (bArr.items[1] as JsonValue.Num).value,
            (bArr.items[2] as JsonValue.Num).value,
            (bArr.items[3] as JsonValue.Num).value,
        )
        require(Validation.isBounds(bounds)) { "Invalid bounds for " + areaId }
        val countsObj = obj.obj("counts") ?: throw IllegalArgumentException("Missing counts")
        val alertsObj = obj.obj("alerts") ?: throw IllegalArgumentException("Missing alerts")
        val nwsAreas = alertsObj.arr("nwsAreas")!!.items.map { (it as JsonValue.Str).value }
        val alertZones = alertsObj.arr("alertZones")!!.items.map { (it as JsonValue.Str).value }
        require(nwsAreas.all { stateRegex.matches(it) }) { "Invalid nwsAreas" }
        require(alertZones.all { ugcRegex.matches(it) }) { "Invalid alertZones" }
        val ntwcSegments = alertsObj.arr("ntwcSegments")!!.items.map { grp ->
            (grp as JsonValue.Arr).items.map { (it as JsonValue.Str).value }
        }
        val zoneSemantics = obj.str("zoneSemantics")!!
        val disclaimerSet = obj.str("disclaimerSet")!!
        require(Validation.isZoneSemantics(zoneSemantics)) { "Invalid zoneSemantics" }
        require(Validation.isDisclaimerSet(disclaimerSet)) { "Invalid disclaimerSet" }

        return AreaIndexEntry(
            areaId = areaId,
            dir = obj.str("dir"),
            name = obj.str("name")!!,
            region = obj.str("region")!!,
            state = state,
            bounds = bounds,
            pickablePlaces = obj.arr("pickablePlaces")!!.items.map { parsePlace(it as JsonValue.Obj) },
            labelOnlyPlaces = obj.arr("labelOnlyPlaces")?.items?.map { parsePlace(it as JsonValue.Obj) } ?: emptyList(),
            counts = AreaIndexCounts(
                far = (countsObj["far"] as JsonValue.Num).asInt!!,
                bridgeDependent = (countsObj["bridgeDependent"] as JsonValue.Num).asInt!!,
                tightTiming = (countsObj["tightTiming"] as JsonValue.Num).asInt!!,
            ),
            zoneSemantics = zoneSemantics,
            disclaimerSet = disclaimerSet,
            alerts = AreaIndexAlerts(nwsAreas, alertZones, ntwcSegments),
            lineage = if (obj["lineage"] is JsonValue.Null) null else obj.str("lineage"),
            bytes = (obj["bytes"] as JsonValue.Num).asLong!!,
        )
    }

    /**
     * Locally matches a rough device coordinate (cell-tower/Wi-Fi) to the best
     * containing area and nearest pickable town. Returns null when outside all areas.
     */
    fun detectAreaLocally(roughLocation: LngLat, index: AreasIndex): LocalAreaMatch? {
        if (!Validation.isLngLat(roughLocation)) return null
        val containing = index.areas.filter { area ->
            val b = area.bounds
            roughLocation.lng >= b.west && roughLocation.lng <= b.east
                && roughLocation.lat >= b.south && roughLocation.lat <= b.north
        }
        if (containing.isEmpty()) return null
        var best: LocalAreaMatch? = null
        for (area in containing) {
            val nearest = area.pickablePlaces
                .filter { it.coordinates != null }
                .minByOrNull { Geometry.haversineDistance(roughLocation, it.coordinates!!) }
            val dist = nearest?.coordinates?.let { Geometry.haversineDistance(roughLocation, it) }
                ?: Geometry.haversineDistance(
                    roughLocation,
                    LngLat((area.bounds.west + area.bounds.east) / 2.0, (area.bounds.south + area.bounds.north) / 2.0),
                )
            if (best == null || dist < best.distanceM) {
                best = LocalAreaMatch(area, nearest, dist)
            }
        }
        return best
    }
}
