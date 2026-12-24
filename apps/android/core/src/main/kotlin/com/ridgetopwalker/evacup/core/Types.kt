/*
 * Copyright 2026 RidgetopWalker LLC
 * Licensed under the Apache License, Version 2.0.
 */
package com.ridgetopwalker.evacup.core

/**
 * Shared domain types for EvacUp's native Kotlin core.
 *
 * All coordinates follow GeoJSON order: longitude first, then latitude, in
 * decimal degrees (WGS84). Keeping the exact same field names and enum strings
 * as @evacup/core lets the Android app replay every shared golden test vector
 * and read the exact same signed offline area packs as the web and iOS apps.
 */

data class LngLat(val lng: Double, val lat: Double)

typealias LinearRing = List<LngLat>
typealias PolygonCoordinates = List<LinearRing>

/** Bounding box in [west, south, east, north] order. */
data class BBox(val west: Double, val south: Double, val east: Double, val north: Double) {
    fun toList(): List<Double> = listOf(west, south, east, north)
}

/** GeoJSON Polygon or MultiPolygon representing a hazard zone or alert area. */
sealed class AreaGeometry {
    data class Polygon(val coordinates: PolygonCoordinates) : AreaGeometry()
    data class MultiPolygon(val coordinates: List<PolygonCoordinates>) : AreaGeometry()
}

/** GeoJSON LineString or MultiLineString used for waterways and safety checks. */
sealed class LineGeometry {
    data class LineString(val coordinates: List<LngLat>) : LineGeometry()
    data class MultiLineString(val coordinates: List<List<LngLat>>) : LineGeometry()
}

/** Geometry union accepted by the T2 safety invariant checker. */
sealed class SafetyGeometry {
    data class Area(val geometry: AreaGeometry) : SafetyGeometry()
    data class Line(val geometry: LineGeometry) : SafetyGeometry()
}

/**
 * Where a point sits relative to a hazard polygon:
 * - inside: inside the hazard polygon (or exactly on its boundary)
 * - near: outside, but within the caller's nearDistanceM buffer
 * - outside: outside the hazard polygon and beyond the near buffer
 * - unknown: point or zone data is missing or unusable
 */
enum class ZoneStatus(val wire: String) {
    INSIDE("inside"),
    NEAR("near"),
    OUTSIDE("outside"),
    UNKNOWN("unknown");

    companion object {
        fun fromWire(value: String): ZoneStatus? = entries.find { it.wire == value }
    }
}

// --- CAP & NWS Official Alerts ---

data class CapReference(
    val sender: String,
    val identifier: String,
    val sent: String,
)

data class CapCircle(
    val center: LngLat,
    val radiusKm: Double,
)

data class CapGeocode(
    val valueName: String,
    val value: String,
)

data class CapArea(
    val areaDesc: String,
    val polygons: List<AreaGeometry>,
    val circles: List<CapCircle>,
    val geocodes: List<CapGeocode>,
)

data class CapInfo(
    val event: String,
    val category: List<String>,
    val urgency: String,
    val severity: String,
    val certainty: String,
    val areas: List<CapArea>,
    val language: String? = null,
    val headline: String? = null,
    val description: String? = null,
    val instruction: String? = null,
    val web: String? = null,
    val effective: String? = null,
    val onset: String? = null,
    val expires: String? = null,
)

data class CapAlert(
    val id: String,
    val sender: String,
    val sent: String,
    val status: String,
    val msgType: String,
    val scope: String,
    val references: List<CapReference>,
    val info: List<CapInfo>,
    val isLive: Boolean,
    val contentHash: String,
)

data class CapParseError(
    val message: String,
    val path: String? = null,
)

sealed class CapParseResult {
    data class Ok(val alert: CapAlert) : CapParseResult()
    data class Error(val errors: List<CapParseError>) : CapParseResult()
}

data class CapXmlParseOptions(
    val maxInputChars: Int = 1_048_576,
    val maxElements: Int = 50_000,
    val maxDepth: Int = 64,
    val preserveOfficialText: Boolean = false,
)

data class NwsAlertCollectionParseOptions(
    val maxFeatures: Int = 1_000,
    val preserveOfficialText: Boolean = false,
)

// --- Offline Pack & Routing Graph ---

data class HazardZone(
    val id: String,
    val hazard: String,
    // Zone names are optional. The shared core Zone type (packages/core/src/types.ts)
    // has no required name, and real packs such as Long Beach, WA omit it, so a
    // missing name must not stop the pack from loading.
    val name: String? = null,
    val sourceId: String,
    val geometry: AreaGeometry,
    val outsideHazard: Boolean? = null,
    // Optional tsunami scenario ("local" or "distant") and zone meaning, kept so
    // Android holds the same zone data as the shared core and iOS.
    val tsunamiSource: String? = null,
    val zoneSemantics: String? = null,
)

data class ZoneSet(val zones: List<HazardZone>)

data class WaterwayFeature(
    val id: String? = null,
    val geometry: LineGeometry,
)

data class WaterwayCollection(
    val features: List<WaterwayFeature>,
)

/**
 * An evacuation destination in a pack.
 * - assembly-area: official high-ground gathering place
 * - ves: Vertical Evacuation Structure (a tsunami-resistant tower or berm confirmed as built)
 * - shelter: official emergency shelter
 * - computed-boundary-node: automatic fallback placed at the outer edge of the hazard zone
 */
data class SafePoint(
    val id: String,
    val kind: String,
    val coordinates: LngLat,
    val sourceId: String,
    val name: String? = null,
    val nodeId: String? = null,
    val sourceTier: Int? = null,
    val locationAccuracy: String? = null,
    val attribution: String? = null,
    val sourceUrl: String? = null,
)

data class RoutingNode(
    val id: String,
    val coordinates: LngLat,
    val elevationM: Double,
)

data class RoutingEdge(
    val id: String,
    val from: String,
    val to: String,
    val lengthM: Double,
    val modes: List<String>,
    val flags: List<String>,
    val name: String? = null,
    val ref: String? = null,
    val coordinates: List<LngLat>? = null,
)

data class RoutingGraph(
    val nodes: List<RoutingNode>,
    val edges: List<RoutingEdge>,
)

data class FloodPackData(
    val bounds: BBox? = null,
    val zones: ZoneSet? = null,
    val waterways: WaterwayCollection? = null,
    val graph: RoutingGraph? = null,
)

// --- Rules Engine ---

data class DataFreshness(
    val alerts: String, // "fresh" | "stale" | "unavailable"
    val pack: String,   // "fresh" | "stale" | "unavailable"
)

data class Situation(
    val hazard: String,
    val zoneStatus: ZoneStatus,
    val alerts: List<CapAlert>,
    val officialOrderPresent: Boolean,
    val feltStrongShaking: Boolean,
    val minutesSinceFeltShaking: Double? = null,
    val dataFreshness: DataFreshness,
    val mode: String = "live", // "live" | "simulation"
    val tsunamiSource: String? = null, // "local" | "distant" | "unknown"
    val timeWindowMinutes: Double? = null,
    val location: LngLat? = null,
    val floodPack: FloodPackData? = null,
    val lowLyingAnswer: String? = null, // "yes" | "no" | "unknown"
)

data class RuleAlertConditions(
    val event: String? = null,
    val urgency: String? = null,
    val severity: String? = null,
    val certainty: String? = null,
)

data class RuleFreshnessConditions(
    val alerts: String? = null,
    val pack: String? = null,
)

data class RuleConditions(
    val hazard: String? = null,
    val zoneStatus: ZoneStatus? = null,
    val officialOrderPresent: Boolean? = null,
    val feltStrongShaking: Boolean? = null,
    val maxMinutesSinceFeltShaking: Double? = null,
    val dataFreshness: RuleFreshnessConditions? = null,
    val dataUnavailable: Boolean? = null,
    val mode: String? = null,
    val tsunamiSource: String? = null,
    val hasTimeWindow: Boolean? = null,
    val lowLying: Boolean? = null,
    val alert: RuleAlertConditions? = null,
)

data class RuleDecisionTemplate(
    val action: String, // "GO_NOW" | "GO" | "STAY" | "NO_DATA"
    val mode: String?,  // "walk" | "drive" | "shelter" | null
    val reasons: List<String>,
    val firstActions: List<String>? = null,
)

data class RuleRow(
    val id: String,
    val citationId: String,
    val citationIds: List<String>? = null,
    val conditions: RuleConditions,
    val decision: RuleDecisionTemplate,
)

data class RulesTable(
    val version: Int,
    val rows: List<RuleRow>,
)

data class EvacuationDecision(
    val action: String,
    val mode: String?,
    val reasons: List<String>,
    val firstActions: List<String>? = null,
    val timeWindowMinutes: Double? = null,
    val avoidWater: Boolean? = null,
    val citationIds: List<String>,
    val matchedRuleId: String?,
)

// --- Routing & Live Progress ---

data class RouteRequest(
    val start: LngLat,
    val mode: String, // "walk" | "drive"
    val closedEdgeIds: List<String> = emptyList(),
    val walkSpeedMps: Double? = null,
    val avoidWater: Boolean = false,
)

data class RouteStep(
    val maneuver: String, // "start" | "continue" | "turn-left" | "turn-right" | "u-turn" | "arrive"
    val coordinates: LngLat,
    val coordinateIndex: Int,
    val instruction: String,
    val distanceM: Double,
    val name: String? = null,
    val edgeName: String? = null,
    val ref: String? = null,
    val bearingBeforeDeg: Double? = null,
    val bearingAfterDeg: Double? = null,
)

sealed class RouteResult {
    data class Ok(
        val pathNodeIds: List<String>,
        val coordinates: List<LngLat>,
        val distanceM: Double,
        val steps: List<RouteStep>,
        val etaSeconds: Double,
        val targetSafePointId: String,
        val snapDistanceM: Double,
    ) : RouteResult()

    data class Unreachable(
        val snapDistanceM: Double? = null,
        val reason: String? = null,
    ) : RouteResult()
}

data class GpsFix(
    val lat: Double,
    val lon: Double,
    val accuracyM: Double,
    val timestampMs: Long = 0L,
)

data class RouteProgress(
    val stepIndex: Int,
    val distanceToNextManeuverM: Double,
    val distanceRemainingM: Double,
    val timeRemainingSeconds: Double,
    val snappedPosition: LngLat,
    val alongRouteDistanceM: Double,
    val offRouteDistanceM: Double,
    val offRoute: Boolean,
    val arrived: Boolean,
)

// --- Pack Manifest & Signing ---

data class TrustedPackKey(
    val keyId: String,
    val algorithm: String,
    val publicKeySpkiBase64: String,
    val createdAt: String,
    val purpose: String,
)

data class PackLicenseMetadata(
    val license: String? = null,
    val attribution: String? = null,
    val licenseUrl: String? = null,
    val offer: String? = null,
    val databaseType: String? = null,
    val disclaimer: String? = null,
    val disclaimerKey: String? = null,
    val assemblyLimitsKey: String? = null,
    val assemblyLimitsKeys: List<String>? = null,
)

data class PackSourceInput(
    val inputPath: String,
    val pinnedUrl: String? = null,
    val archivePath: String? = null,
    val sha256: String,
    val bytes: Long,
    val archiveSha256: String? = null,
    val archiveBytes: Long? = null,
)

data class PackDatasetSource(
    val id: String,
    val dataset: String,
    val version: String,
    val license: String,
    val attribution: String,
    val retrievedAt: String? = null,
    val licenseMeta: PackLicenseMetadata = PackLicenseMetadata(),
    val disclaimerSet: String? = null,
    val attributionKey: String? = null,
    val zoneSemantics: String? = null,
    val zoneSemanticsKey: String? = null,
    val input: PackSourceInput? = null,
)

data class PackFile(
    val path: String,
    val sha256: String,
    val bytes: Long,
    val fileClass: String? = null, // "S" | "H"
    val sourceId: String? = null,
    val licenseMeta: PackLicenseMetadata = PackLicenseMetadata(),
    val landcoverDetected: Boolean? = null,
)

data class PackSignature(
    val algorithm: String,
    val keyId: String,
    val value: String,
)

data class PackMultiSignature(
    val alg: String,
    val keyId: String,
    val value: String,
)

data class PackBuildProvenance(
    val builderVersion: String,
    val reproducible: Boolean,
    val transparencyLogIndex: Long? = null,
)

data class PackAttributionEntry(
    val id: String,
    val files: List<String>,
    val license: String,
    val attribution: String,
    val licenseMeta: PackLicenseMetadata = PackLicenseMetadata(),
    // The signed manifest stores each credit's upstream source as one text string
    // (shared core: `upstream?: string`). It is part of the signed bytes, so it must
    // be kept exactly as written; treating it as a list silently dropped it and made
    // every real pack fail signature verification.
    val upstream: String? = null,
    val landcoverDetected: Boolean? = null,
)

data class PackManifest(
    val schemaVersion: Int,
    val packId: String,
    val region: String,
    val builtAt: String,
    val sources: List<PackDatasetSource>,
    val files: List<PackFile>,
    val signature: PackSignature,
    val safetyInventory: String? = null,
    val areaNames: String? = null,
    val packVersion: String? = null,
    val bounds: BBox? = null,
    val distribution: String? = null,
    val license: String? = null,
    val attribution: List<PackAttributionEntry>? = null,
    val publisherId: String? = null,
    val sequence: Long? = null,
    val publishedAt: String? = null,
    val expires: String? = null,
    val buildProvenance: PackBuildProvenance? = null,
    val signatures: List<PackMultiSignature>? = null,
    val type: String? = null,
    val specVersion: Int? = null,
)

data class PackFileError(
    val path: String,
    val reason: String, // "missing" | "size-mismatch" | "hash-mismatch"
)

data class PackVerificationResult(
    val ok: Boolean,
    val errors: List<PackFileError>,
)

// --- Safety Invariants (T2) ---

data class SafetyExclusion(val featureId: String, val reason: String)

data class OfficialSafePointRecord(
    val safePointId: String,
    val featureId: String,
    val unreachableReason: String? = null,
    val builtVes: Boolean? = null,
)

data class SafetyInventoryLayer(
    val sourceId: String,
    val dataset: String,
    val version: String,
    val inputFeatureIds: List<String>,
    val outputFeatureIds: List<String>,
    val exclusions: List<SafetyExclusion>,
    val geometryFeatureIds: List<String>? = null,
    val officialSafePoints: List<OfficialSafePointRecord>? = null,
)

data class SafetyInventory(val layers: List<SafetyInventoryLayer>)

data class SafetyGeometryComparison(
    val sourceId: String,
    val featureId: String,
    val source: SafetyGeometry?,
    val output: SafetyGeometry?,
)

data class SafetyPackFile(
    val path: String,
    val fileClass: String,
    val sha256: String,
    val bytes: Long,
)

data class SafetyPackSize(
    val manifestBytes: Long,
    val files: List<SafetyPackFile>,
)

data class SafetyInvariantInput(
    val inventory: SafetyInventory,
    val geometryComparisons: List<SafetyGeometryComparison>,
    val zoneTestPoints: List<LngLat>,
    val graph: RoutingGraph,
    val safePoints: List<SafePoint>,
    val evacuationStartNodeIds: List<String>,
    val pack: SafetyPackSize,
    val trimmedPack: SafetyPackSize? = null,
)

data class SafetyInvariantFailure(
    val code: String,
    val message: String,
    val sourceId: String? = null,
    val featureId: String? = null,
    val path: String? = null,
)

data class SafetyInvariantResult(
    val ok: Boolean,
    val failures: List<SafetyInvariantFailure>,
)
