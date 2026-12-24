/*
 * Copyright 2026 RidgetopWalker LLC
 * Licensed under the Apache License, Version 2.0.
 */
package com.ridgetopwalker.evacup.core.pack

import com.ridgetopwalker.evacup.core.AreaGeometry
import com.ridgetopwalker.evacup.core.LineGeometry
import com.ridgetopwalker.evacup.core.LngLat
import com.ridgetopwalker.evacup.core.SafetyGeometry
import com.ridgetopwalker.evacup.core.SafetyInvariantFailure
import com.ridgetopwalker.evacup.core.SafetyInvariantInput
import com.ridgetopwalker.evacup.core.SafetyInvariantResult
import com.ridgetopwalker.evacup.core.SafetyInventoryLayer
import com.ridgetopwalker.evacup.core.SafetyPackSize
import com.ridgetopwalker.evacup.core.Validation
import com.ridgetopwalker.evacup.core.geo.Geometry

/**
 * T2 build-time safety invariant checks for offline evacuation packs.
 *
 * Ensures every source feature is accounted for (conservation), retained
 * geometries stay within 2 m of the clipped source, zone classifications agree
 * at fixed test points, official safe points are reachable by road/path (or
 * explicitly explained), only built VES structures appear, and optional size
 * trimming never alters class-S (safety-critical) files.
 */
object SafetyInvariants {
    const val PACK_BUDGET_BYTES: Long = 27_640_539L
    const val SAFETY_GEOMETRY_TOLERANCE_M: Double = 2.0

    private val sha256Regex = Regex("""^[a-f\d]{64}$""", RegexOption.IGNORE_CASE)

    private fun checkConservation(layer: SafetyInventoryLayer, failures: MutableList<SafetyInvariantFailure>) {
        val input = layer.inputFeatureIds.toSet()
        val output = layer.outputFeatureIds.toSet()
        val excluded = layer.exclusions.map { it.featureId }.toSet()
        fun fail(msg: String, featureId: String? = null) {
            failures.add(SafetyInvariantFailure("conservation", msg, sourceId = layer.sourceId, featureId = featureId))
        }
        if (layer.sourceId.isBlank() || layer.dataset.isBlank() || layer.version.isBlank()) {
            fail("Missing source metadata")
        }
        if (input.size != layer.inputFeatureIds.size || output.size != layer.outputFeatureIds.size
            || excluded.size != layer.exclusions.size
        ) {
            fail("Duplicate feature IDs in the inventory")
        }
        for (ex in layer.exclusions) {
            if (ex.featureId !in input || ex.featureId in output || ex.reason.isBlank()) {
                fail("An exclusion must name an intersecting input absent from the output and give a reason", ex.featureId)
            }
        }
        for (fid in input) {
            if (fid.isBlank() || (fid !in output && fid !in excluded)) {
                fail("Intersecting input is missing from the output or has an empty ID", fid)
            }
        }
        for (fid in output) {
            if (fid !in input) fail("Output feature has no matching input", fid)
        }
    }

    private fun geometryPaths(geometry: SafetyGeometry?): List<List<List<LngLat>>>? = when (geometry) {
        null -> null
        is SafetyGeometry.Area -> {
            if (!Validation.isAreaGeometry(geometry.geometry)) null
            else when (val g = geometry.geometry) {
                is AreaGeometry.Polygon -> listOf(g.coordinates)
                is AreaGeometry.MultiPolygon -> g.coordinates
            }
        }
        is SafetyGeometry.Line -> {
            if (!Validation.isLineGeometry(geometry.geometry)) null
            else when (val g = geometry.geometry) {
                is LineGeometry.LineString -> listOf(listOf(g.coordinates))
                is LineGeometry.MultiLineString -> listOf(g.coordinates)
            }
        }
    }

    private fun pathsWithinTolerance(source: List<LngLat>, output: List<LngLat>): Boolean =
        source.all { Geometry.distanceToLineString(it, output) <= SAFETY_GEOMETRY_TOLERANCE_M }
            && output.all { Geometry.distanceToLineString(it, source) <= SAFETY_GEOMETRY_TOLERANCE_M }

    private fun checkGeometry(input: SafetyInvariantInput, failures: MutableList<SafetyInvariantFailure>) {
        val outputIds = input.inventory.layers.associate { it.sourceId to it.outputFeatureIds.toSet() }
        val checkedIds = input.inventory.layers.associate { it.sourceId to mutableSetOf<String>() }
        val validTestPoints = input.zoneTestPoints.isNotEmpty() && input.zoneTestPoints.all { Validation.isLngLat(it) }

        for (cmp in input.geometryComparisons) {
            val sourcePaths = geometryPaths(cmp.source)
            val outputPaths = geometryPaths(cmp.output)
            val sourceIsArea = cmp.source is SafetyGeometry.Area && Validation.isAreaGeometry(cmp.source.geometry)
            val outputIsArea = cmp.output is SafetyGeometry.Area && Validation.isAreaGeometry(cmp.output.geometry)

            val faithful = (outputIds[cmp.sourceId]?.contains(cmp.featureId) == true)
                && sourcePaths != null && outputPaths != null
                && sourceIsArea == outputIsArea
                && sourcePaths.size == outputPaths.size
                && sourcePaths.indices.all { i ->
                    sourcePaths[i].size == outputPaths[i].size
                        && sourcePaths[i].indices.all { j -> pathsWithinTolerance(sourcePaths[i][j], outputPaths[i][j]) }
                }
            if (!faithful) {
                failures.add(
                    SafetyInvariantFailure(
                        code = "geometry-fidelity",
                        message = "Retained geometry must preserve its parts within 2 m of the clipped source",
                        sourceId = cmp.sourceId,
                        featureId = cmp.featureId,
                    )
                )
            }
            checkedIds[cmp.sourceId]?.add(cmp.featureId)

            if (sourceIsArea && outputIsArea) {
                val srcGeom = (cmp.source as SafetyGeometry.Area).geometry
                val outGeom = (cmp.output as SafetyGeometry.Area).geometry
                val disagrees = !validTestPoints || input.zoneTestPoints.any { pt ->
                    Geometry.pointInPolygon(pt, srcGeom) != Geometry.pointInPolygon(pt, outGeom)
                }
                if (disagrees) {
                    failures.add(
                        SafetyInvariantFailure(
                            code = "zone-classification",
                            message = "Source and output must agree at the fixed zone test points",
                            sourceId = cmp.sourceId,
                            featureId = cmp.featureId,
                        )
                    )
                }
            }
        }

        for (layer in input.inventory.layers) {
            for (fid in layer.geometryFeatureIds ?: emptyList()) {
                if (checkedIds[layer.sourceId]?.contains(fid) != true) {
                    failures.add(
                        SafetyInvariantFailure(
                            code = "geometry-fidelity",
                            message = "Missing geometry comparison",
                            sourceId = layer.sourceId,
                            featureId = fid,
                        )
                    )
                }
            }
        }
    }

    private fun reachableNodes(input: SafetyInvariantInput, failures: MutableList<SafetyInvariantFailure>): Set<String> {
        val validNodes = input.graph.nodes
            .filter { Validation.isLngLat(it.coordinates) && it.elevationM.isFinite() }
            .map { it.id }
            .toSet()
        val starts = input.evacuationStartNodeIds.filter { it in validNodes }
        if (starts.size != input.evacuationStartNodeIds.size) {
            failures.add(
                SafetyInvariantFailure("safe-point-reachability", "An evacuation start node is missing or invalid")
            )
        }
        val edges = input.graph.edges.filter {
            it.from in validNodes && it.to in validNodes && it.lengthM.isFinite() && it.lengthM > 0.0 && "closed" !in it.flags
        }
        val reachable = HashSet<String>()
        for (mode in listOf("walk", "drive")) {
            val outgoing = HashMap<String, MutableList<String>>()
            for (e in edges) {
                if (mode !in e.modes) continue
                outgoing.getOrPut(e.from) { mutableListOf() }.add(e.to)
            }
            val visited = LinkedHashSet<String>(starts)
            val queue = ArrayDeque<String>(visited)
            while (queue.isNotEmpty()) {
                val node = queue.removeFirst()
                for (to in outgoing[node] ?: emptyList()) {
                    if (to != node) reachable.add(to)
                    if (visited.add(to)) queue.addLast(to)
                }
            }
        }
        return reachable
    }

    private fun checkSafePoints(input: SafetyInvariantInput, failures: MutableList<SafetyInvariantFailure>) {
        val reachable = reachableNodes(input, failures)
        val points = input.safePoints.associateBy { it.id }
        val officialIds = HashSet<String>()
        val builtVes = HashMap<String, String>()

        for (layer in input.inventory.layers) {
            val sourceIds = layer.inputFeatureIds.toSet()
            val outputIds = layer.outputFeatureIds.toSet()
            for (record in layer.officialSafePoints ?: emptyList()) {
                val point = points[record.safePointId]
                val present = point?.sourceId == layer.sourceId
                if (record.featureId !in sourceIds || record.safePointId.isBlank()
                    || record.safePointId in officialIds || present != (record.featureId in outputIds)
                ) {
                    failures.add(
                        SafetyInvariantFailure(
                            code = "safe-point-reachability",
                            message = "Official safe point does not match its source or output inventory",
                            sourceId = layer.sourceId,
                            featureId = record.featureId,
                        )
                    )
                } else if (record.builtVes == true && present) {
                    builtVes[record.safePointId] = layer.sourceId
                }
                officialIds.add(record.safePointId)

                val okReachable = present && Validation.isLngLat(point!!.coordinates)
                    && point.nodeId != null && point.nodeId in reachable
                if (!okReachable && record.unreachableReason.isNullOrBlank()) {
                    failures.add(
                        SafetyInvariantFailure(
                            code = "safe-point-reachability",
                            message = "Official safe point needs a route from an evacuation start or an unreachable reason",
                            sourceId = layer.sourceId,
                            featureId = record.featureId,
                        )
                    )
                }
            }
        }
        for (point in input.safePoints) {
            if (point.kind == "ves" && builtVes[point.id] != point.sourceId) {
                failures.add(
                    SafetyInvariantFailure(
                        code = "unbuilt-ves",
                        message = "VES safe point needs an official source record confirming it is built",
                        sourceId = point.sourceId,
                        featureId = point.id,
                    )
                )
            }
        }
    }

    private fun measurePack(pack: SafetyPackSize, failures: MutableList<SafetyInvariantFailure>): Long {
        val paths = HashSet<String>()
        var bytes = pack.manifestBytes
        for (f in pack.files) {
            if (f.path.isBlank() || f.path == "manifest.json" || f.path in paths
                || (f.fileClass != "S" && f.fileClass != "H") || !sha256Regex.matches(f.sha256)
                || f.bytes < 0L
            ) {
                failures.add(SafetyInvariantFailure("budget-input", "Invalid or duplicate pack file", path = f.path))
            }
            paths.add(f.path)
            bytes += f.bytes
        }
        if (pack.manifestBytes < 0L || bytes < 0L) {
            failures.add(SafetyInvariantFailure("budget-input", "Invalid manifest or total byte count"))
        }
        return bytes
    }

    private fun checkBudget(input: SafetyInvariantInput, failures: MutableList<SafetyInvariantFailure>) {
        var bytes = measurePack(input.pack, failures)
        val trimmed = input.trimmedPack
        if (trimmed != null) {
            bytes = measurePack(trimmed, failures)
            val original = input.pack.files.associateBy { it.path }
            val trimmedMap = trimmed.files.associateBy { it.path }
            for (f in input.pack.files) {
                val next = trimmedMap[f.path]
                if (f.fileClass == "S" && (next == null || next.fileClass != "S"
                        || next.bytes != f.bytes || !next.sha256.equals(f.sha256, ignoreCase = true))
                ) {
                    failures.add(
                        SafetyInvariantFailure("safety-file-changed", "Trimming changed a class-S file", path = f.path)
                    )
                }
            }
            for (f in trimmed.files) {
                val before = original[f.path]
                if (before == null || (before.fileClass == "H" && (f.fileClass != "H" || f.bytes > before.bytes))) {
                    failures.add(
                        SafetyInvariantFailure("budget-input", "Trimming added, reclassified, or grew a file", path = f.path)
                    )
                }
            }
        }
        if (bytes > PACK_BUDGET_BYTES) {
            failures.add(
                SafetyInvariantFailure(
                    "budget-exceeded",
                    "Pack exceeds the " + PACK_BUDGET_BYTES + "-byte download budget",
                )
            )
        }
    }

    fun checkSafetyInvariants(input: SafetyInvariantInput): SafetyInvariantResult {
        val failures = mutableListOf<SafetyInvariantFailure>()
        val sources = HashSet<String>()
        for (layer in input.inventory.layers) {
            if (!sources.add(layer.sourceId)) {
                failures.add(SafetyInvariantFailure("conservation", "Duplicate safety source layer", sourceId = layer.sourceId))
            }
            checkConservation(layer, failures)
        }
        checkGeometry(input, failures)
        checkSafePoints(input, failures)
        checkBudget(input, failures)
        return SafetyInvariantResult(ok = failures.isEmpty(), failures = failures)
    }
}
