/*
 * Copyright 2026 RidgetopWalker LLC
 * Licensed under the Apache License, Version 2.0.
 */
package com.ridgetopwalker.evacup.app.data

import android.content.Context
import com.ridgetopwalker.evacup.core.DangerZoneReason
import com.ridgetopwalker.evacup.core.LngLat
import com.ridgetopwalker.evacup.core.SafePoint
import com.ridgetopwalker.evacup.core.ZoneSet
import com.ridgetopwalker.evacup.core.ZoneStatus
import com.ridgetopwalker.evacup.core.geo.Geometry
import com.ridgetopwalker.evacup.core.geo.OfficialPointHazard
import com.ridgetopwalker.evacup.core.json.Json
import com.ridgetopwalker.evacup.core.json.JsonValue
import java.io.File
import java.util.UUID

/**
 * A user-defined evacuation point saved locally on this phone.
 *
 * Safety rule (per Sean):
 * - A custom point verified OUTSIDE the tsunami hazard zone is included as an
 *   automatic candidate for GO NOW routing alongside official points.
 * - A custom point INSIDE a tsunami hazard zone (or where zone status is
 *   unknown) requires 2 distinct user confirmations before saving, displays a
 *   clear hazard warning badge, and is NEVER auto-selected by GO NOW.
 */
data class CustomEvacPoint(
    val id: String,
    val areaId: String,
    val name: String,
    val coordinates: LngLat,
    val insideHazardZone: Boolean,
    val createdAtMs: Long,
    /**
     * Reason picked on the second danger-zone warning when this point was saved inside the
     * tsunami danger zone (Sean, Dec 21, 2026). Null for safe points and for points saved by
     * older builds, which stay readable.
     */
    val dangerZoneReason: DangerZoneReason? = null,
) {
    fun toSafePoint(): SafePoint = SafePoint(
        id = "custom-" + id,
        kind = "assembly-area",
        coordinates = coordinates,
        sourceId = "user-custom",
        name = name,
    )
}

/**
 * Pure state machine for adding a custom evacuation point from a map long-press.
 *
 * Steps:
 * - IDLE: sheet hidden
 * - MENU: shows candidate name, tsunami zone status, "Adjust location" (crosshair), "Set as evacuation point"
 * - ADJUST: crosshair fine-tuning while panning the map
 * - CONFIRM: spot is outside the mapped tsunami zone -> single save confirmation
 * - WARN_1: spot is inside (or unknown) tsunami zone -> first warning ("Continue anyway?")
 * - WARN_2: second and final distinct confirmation ("Save inside hazard zone?")
 */
enum class CustomPointStep { IDLE, MENU, ADJUST, CONFIRM, WARN_1, WARN_2 }

data class CustomPointFlowState(
    val step: CustomPointStep = CustomPointStep.IDLE,
    val location: LngLat? = null,
    val name: String = "My Evacuation Point",
    val zoneStatus: ZoneStatus = ZoneStatus.UNKNOWN,
    val adjusted: Boolean = false,
    /** Reason picked on the second warning; null until the user picks one. */
    val dangerZoneReason: DangerZoneReason? = null,
    /** Placement against the pack hazard, set whenever the candidate location changes. */
    val borderPlacement: OfficialPointHazard.Placement = OfficialPointHazard.Placement.UNKNOWN,
) {
    /**
     * Unknown zone data is treated as unsafe so we never falsely promise safety. A spot inside the
     * hazard but on its safe-zone border (within 10 m of safe ground) is allowed (Sean, Dec 21,
     * 2026: "Custom points on the border are also allowed"), so it needs no warnings.
     */
    val requiresHazardWarnings: Boolean
        get() = zoneStatus == ZoneStatus.UNKNOWN ||
            (zoneStatus == ZoneStatus.INSIDE && borderPlacement != OfficialPointHazard.Placement.BORDER)

    fun open(loc: LngLat, zones: ZoneSet?): CustomPointFlowState = copy(
        step = CustomPointStep.MENU,
        location = loc,
        name = "My Evacuation Point",
        zoneStatus = Geometry.classifyTsunamiZoneLocation(loc, zones, nearDistanceM = 0.0),
        borderPlacement = OfficialPointHazard.classify(loc, zones).placement,
        adjusted = false,
        // A newly opened point never inherits a reason from an earlier one.
        dangerZoneReason = null,
    )

    fun startAdjust(): CustomPointFlowState = copy(step = CustomPointStep.ADJUST)

    fun moveCrosshair(loc: LngLat, zones: ZoneSet?): CustomPointFlowState = copy(
        location = loc,
        zoneStatus = Geometry.classifyTsunamiZoneLocation(loc, zones, nearDistanceM = 0.0),
        borderPlacement = OfficialPointHazard.classify(loc, zones).placement,
        adjusted = true,
    )

    fun proceedFromSelection(): CustomPointFlowState = copy(
        step = if (requiresHazardWarnings) CustomPointStep.WARN_1 else CustomPointStep.CONFIRM
    )

    // Entering the second warning always starts with no reason selected.
    fun confirmWarning1(): CustomPointFlowState =
        if (step == CustomPointStep.WARN_1) copy(step = CustomPointStep.WARN_2, dangerZoneReason = null) else this

    fun chooseDangerZoneReason(reason: DangerZoneReason?): CustomPointFlowState =
        if (step == CustomPointStep.WARN_2) copy(dangerZoneReason = reason) else this

    /** The final save on the second warning is allowed only after a reason is picked. */
    val finalSaveEnabled: Boolean
        get() = step != CustomPointStep.WARN_2 || DangerZoneReason.finalSaveEnabled(dangerZoneReason)

    fun cancel(): CustomPointFlowState = CustomPointFlowState()
}

class CustomPointsStore(context: Context) {
    private val file = File(context.filesDir, "custom-points.json")

    fun loadAll(): List<CustomEvacPoint> {
        if (!file.exists()) return emptyList()
        return runCatching {
            val arr = Json.parse(file.readText(Charsets.UTF_8)) as? JsonValue.Arr ?: return emptyList()
            arr.items.mapNotNull { item ->
                val o = item as? JsonValue.Obj ?: return@mapNotNull null
                val c = o.arr("coordinates") ?: return@mapNotNull null
                if (c.items.size != 2) return@mapNotNull null
                CustomEvacPoint(
                    id = o.str("id") ?: return@mapNotNull null,
                    areaId = o.str("areaId") ?: return@mapNotNull null,
                    name = o.str("name") ?: "My Evacuation Point",
                    coordinates = LngLat((c.items[0] as JsonValue.Num).value, (c.items[1] as JsonValue.Num).value),
                    insideHazardZone = o.bool("insideHazardZone") ?: true,
                    createdAtMs = (o["createdAtMs"] as? JsonValue.Num)?.asLong ?: 0L,
                    dangerZoneReason = DangerZoneReason.fromStorage(o.str("dangerZoneReason")),
                )
            }
        }.getOrDefault(emptyList())
    }

    fun save(points: List<CustomEvacPoint>) {
        val json = Json.arr(points.map { p ->
            Json.obj(
                "id" to Json.str(p.id),
                "areaId" to Json.str(p.areaId),
                "name" to Json.str(p.name),
                "coordinates" to Json.arr(listOf(Json.num(p.coordinates.lng), Json.num(p.coordinates.lat))),
                "insideHazardZone" to Json.bool(p.insideHazardZone),
                "createdAtMs" to Json.num(p.createdAtMs),
                // Null omits the key, so points without a reason are written exactly as before.
                "dangerZoneReason" to p.dangerZoneReason?.let { Json.str(it.storageValue) },
            )
        })
        file.writeText(Json.stringify(json), Charsets.UTF_8)
    }

    fun addPoint(
        areaId: String,
        name: String,
        location: LngLat,
        zones: ZoneSet?,
        dangerZoneReason: DangerZoneReason? = null,
    ): List<CustomEvacPoint> {
        val status = Geometry.classifyTsunamiZoneLocation(location, zones, nearDistanceM = 0.0)
        val placement = OfficialPointHazard.classify(location, zones).placement
        // Treated as inside the danger zone only when strictly inside and more than 10 m from safe
        // ground, or when zone data is unknown. Border spots are allowed.
        val unsafe = status == ZoneStatus.UNKNOWN ||
            (status == ZoneStatus.INSIDE && placement != OfficialPointHazard.Placement.BORDER)
        val newPoint = CustomEvacPoint(
            id = UUID.randomUUID().toString(),
            areaId = areaId,
            name = name.trim().ifEmpty { "My Evacuation Point" },
            coordinates = location,
            insideHazardZone = unsafe,
            dangerZoneReason = if (unsafe) dangerZoneReason else null,
            createdAtMs = System.currentTimeMillis(),
        )
        val updated = loadAll() + newPoint
        save(updated)
        return updated
    }

    /**
     * Renames one saved custom point (Sean, Dec 21, 2026: small Edit button on point info).
     * A blank name is ignored, and names are capped at 80 characters like the web app.
     * The id, location and hazard status are kept, so routes and the map marker stay the same.
     */
    fun renamePoint(id: String, name: String): List<CustomEvacPoint> {
        val clean = name.trim().take(80)
        val all = loadAll()
        if (clean.isEmpty()) return all
        val updated = all.map { if (it.id == id) it.copy(name = clean) else it }
        save(updated)
        return updated
    }

    fun deletePoint(id: String): List<CustomEvacPoint> {
        val updated = loadAll().filterNot { it.id == id }
        save(updated)
        return updated
    }

    companion object {
        /**
         * Builds the safe-point list for automatic GO NOW routing:
         * all official pack points PLUS only custom points verified OUTSIDE
         * the tsunami hazard zone. Hazard-zone custom points are excluded.
         */
        fun autoRoutableSafePoints(
            officialPoints: List<SafePoint>,
            customPoints: List<CustomEvacPoint>,
            zones: ZoneSet?,
        ): List<SafePoint> {
            val safeCustom = customPoints.filter { pt ->
                val status = Geometry.classifyTsunamiZoneLocation(pt.coordinates, zones, nearDistanceM = 0.0)
                if (status == ZoneStatus.UNKNOWN) return@filter false
                // Re-check live against the pack, so custom points saved on the safe-zone border by
                // older builds (stored as inside) still count as allowed.
                OfficialPointHazard.classify(pt.coordinates, zones).placement != OfficialPointHazard.Placement.DANGER &&
                    (!pt.insideHazardZone || OfficialPointHazard.classify(pt.coordinates, zones).placement == OfficialPointHazard.Placement.BORDER)
            }.map { it.toSafePoint() }
            return officialPoints + safeCustom
        }
    }
}
