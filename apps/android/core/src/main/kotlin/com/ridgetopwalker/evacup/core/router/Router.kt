/*
 * Copyright 2026 RidgetopWalker LLC
 * Licensed under the Apache License, Version 2.0.
 */
package com.ridgetopwalker.evacup.core.router

import com.ridgetopwalker.evacup.core.AreaGeometry
import com.ridgetopwalker.evacup.core.GpsFix
import com.ridgetopwalker.evacup.core.LngLat
import com.ridgetopwalker.evacup.core.RouteRequest
import com.ridgetopwalker.evacup.core.RouteResult
import com.ridgetopwalker.evacup.core.RouteStep
import com.ridgetopwalker.evacup.core.RoutingEdge
import com.ridgetopwalker.evacup.core.RoutingGraph
import com.ridgetopwalker.evacup.core.RoutingNode
import com.ridgetopwalker.evacup.core.SafePoint
import com.ridgetopwalker.evacup.core.Validation
import com.ridgetopwalker.evacup.core.geo.Geometry
import java.util.PriorityQueue
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin

typealias WalkSpeedFactor = (grade: Double) -> Double

data class RouterOptions(
    val hazardZone: AreaGeometry? = null,
    val walkSpeedFactor: WalkSpeedFactor? = null,
)

/**
 * On-device evacuation router using backward multi-source Dijkstra.
 *
 * Why backward multi-source Dijkstra?
 * Instead of running one search per safe point, we seed the priority queue with
 * ALL eligible evacuation points at cost zero and walk reversed edges back to
 * the user's snapped start node. The first time the start node is settled gives
 * the globally optimal route to whichever safe point is best.
 *
 * Priority ordering (lexicographic):
 * 1. Least hazard-depth increase ("deeperM" — never walk deeper into a tsunami
 *    inundation zone if a safer path exists).
 * 2. Shortest travel time (using Tobler's slope-adjusted walking pace, or a
 *    synthetic 30 km/h comparison pace for driving).
 * 3. Deterministic code-unit tie-breaking on targetSafePointId then nodeId.
 */
class Router(
    graph: RoutingGraph,
    safePoints: List<SafePoint>,
    options: RouterOptions = RouterOptions(),
) {
    companion object {
        // Default flat-ground walking pace (m/s), per docs/WALK-TIME-CALIBRATION.md.
        const val DEFAULT_WALK_SPEED_MPS: Double = 1.12
        // 30 km/h synthetic comparison driving speed (no traffic/limits modeled).
        const val DRIVE_SPEED_MPS: Double = 30.0 / 3.6
        private const val RADIANS: Double = PI / 180.0

        // Tobler's hiking function rescaled so flat ground = 1.0, clamped to [0.2, 1.2]
        // so DEM elevation noise on very short segments never makes edges free or impassable.
        val defaultWalkSpeedFactor: WalkSpeedFactor = { grade ->
            max(0.2, min(1.2, exp(-3.5 * (abs(grade + 0.05) - 0.05))))
        }

        private fun compareIds(a: String, b: String): Int = a.compareTo(b)

        private fun samePoint(a: LngLat, b: LngLat): Boolean = a.lng == b.lng && a.lat == b.lat

        private fun midpoint(a: LngLat, b: LngLat): LngLat {
            val delta = ((b.lng - a.lng + 540.0) % 360.0 + 360.0) % 360.0 - 180.0
            val midLng = ((a.lng + delta / 2.0 + 540.0) % 360.0 + 360.0) % 360.0 - 180.0
            return LngLat(midLng, (a.lat + b.lat) / 2.0)
        }

        private fun bearing(from: LngLat, to: LngLat): Double {
            val lng = (to.lng - from.lng) * RADIANS
            val lat1 = from.lat * RADIANS
            val lat2 = to.lat * RADIANS
            val east = sin(lng) * cos(lat2)
            val north = cos(lat1) * sin(lat2) - sin(lat1) * cos(lat2) * cos(lng)
            return atan2(east, north) / RADIANS
        }

        private fun directions(before: Double?, after: Double?): String {
            if (before == null || after == null) return "continue"
            val turn = ((after - before + 540.0) % 360.0 + 360.0) % 360.0 - 180.0
            if (abs(turn) >= 150.0) return "u-turn"
            if (turn >= 35.0) return "turn-right"
            if (turn <= -35.0) return "turn-left"
            return "continue"
        }

        private fun instruction(maneuver: String, name: String? = null): String {
            val onto = if (name != null) " onto " + name else ""
            return when (maneuver) {
                "start" -> if (name != null) "Start on " + name + "." else "Follow the route."
                "turn-right" -> "Turn right" + onto + "."
                "turn-left" -> "Turn left" + onto + "."
                "u-turn" -> "Make a U-turn" + onto + "."
                "continue" -> if (name != null) "Continue on " + name + "." else "Continue along the route."
                "arrive" -> "Arrive at the evacuation point."
                else -> "Continue along the route."
            }
        }
    }

    private data class EdgeEntry(
        val edge: RoutingEdge,
        val from: RoutingNode,
        val to: RoutingNode,
        val shape: List<LngLat>,
        val deeperM: Double,
    )

    private data class Label(
        val nodeId: String,
        val seconds: Double,
        val deeperM: Double,
        val targetId: String,
        val next: EdgeEntry? = null,
    ) : Comparable<Label> {
        override fun compareTo(other: Label): Int {
            val d = deeperM.compareTo(other.deeperM)
            if (d != 0) return d
            val s = seconds.compareTo(other.seconds)
            if (s != 0) return s
            val t = compareIds(targetId, other.targetId)
            if (t != 0) return t
            return compareIds(nodeId, other.nodeId)
        }
    }

    private data class SnapResult(val node: RoutingNode, val distanceM: Double)

    private val nodes: Map<String, RoutingNode>
    private val allNodes: List<RoutingNode>
    private val incoming: Map<String, List<EdgeEntry>>
    private val targets: Map<String, Label>
    private val targetsById: Map<String, Label>
    private val speedFactor: WalkSpeedFactor = options.walkSpeedFactor ?: defaultWalkSpeedFactor

    init {
        val validNodes = LinkedHashMap<String, RoutingNode>()
        for (node in graph.nodes) {
            if (Validation.isLngLat(node.coordinates)) validNodes[node.id] = node
        }
        nodes = validNodes
        allNodes = validNodes.values.toList()

        val hazard = options.hazardZone?.let { Geometry.PolygonIndex(it) }
        fun depth(point: LngLat): Double =
            if (hazard != null && hazard.contains(point)) hazard.distanceToBoundary(point) ?: 0.0 else 0.0

        val nodeDepths = HashMap<String, Double>()
        fun nodeDepth(node: RoutingNode): Double =
            nodeDepths.getOrPut(node.id) { depth(node.coordinates) }

        val inc = HashMap<String, MutableList<EdgeEntry>>()
        for (edge in graph.edges.sortedWith { a, b -> compareIds(a.id, b.id) }) {
            val from = nodes[edge.from] ?: continue
            val to = nodes[edge.to] ?: continue
            if (!edge.lengthM.isFinite() || edge.lengthM <= 0.0 || "closed" in edge.flags) continue
            val interior = edge.coordinates?.let {
                if (it.size > 2) it.subList(1, it.size - 1) else emptyList()
            } ?: emptyList()
            val shape = ArrayList<LngLat>(interior.size + 2)
            shape.add(from.coordinates)
            shape.addAll(interior)
            shape.add(to.coordinates)

            var deeperM = 0.0
            if (hazard != null) {
                var last = nodeDepth(from)
                for (i in 1 until shape.size) {
                    val mid = depth(midpoint(shape[i - 1], shape[i]))
                    val next = if (i == shape.size - 1) nodeDepth(to) else depth(shape[i])
                    // 1 cm slack ignores floating-point jitter between nearly equal samples.
                    deeperM += max(0.0, mid - last - 0.01)
                    deeperM += max(0.0, next - mid - 0.01)
                    last = next
                }
            }
            inc.getOrPut(to.id) { mutableListOf() }.add(EdgeEntry(edge, from, to, shape, deeperM))
        }
        incoming = inc

        val tMap = LinkedHashMap<String, Label>()
        val tById = LinkedHashMap<String, Label>()
        for (point in safePoints) {
            if (!Validation.isLngLat(point.coordinates)) continue
            val node = if (point.nodeId == null) snap(point.coordinates)?.node else nodes[point.nodeId]
            if (node == null) continue
            // Computed boundary fallbacks inside the hazard zone would not get the user to safety.
            if (hazard != null && point.kind == "computed-boundary-node"
                && (hazard.contains(node.coordinates) || hazard.contains(point.coordinates))
            ) {
                continue
            }
            val label = Label(nodeId = node.id, seconds = 0.0, deeperM = 0.0, targetId = point.id)
            tById[point.id] = label
            val existing = tMap[node.id]
            if (existing == null || label < existing) {
                tMap[node.id] = label
            }
        }
        targets = tMap
        targetsById = tById
    }

    private fun snap(point: LngLat): SnapResult? {
        var best: SnapResult? = null
        for (node in allNodes) {
            val dist = Geometry.haversineDistance(point, node.coordinates)
            if (best == null || dist < best.distanceM
                || (dist == best.distanceM && compareIds(node.id, best.node.id) < 0)
            ) {
                best = SnapResult(node, dist)
            }
        }
        return best
    }

    private fun incomingBearing(entry: EdgeEntry): Double? {
        val junction = entry.to.coordinates
        for (i in entry.shape.size - 2 downTo 0) {
            val pt = entry.shape[i]
            if (!samePoint(pt, junction)) return bearing(pt, junction)
        }
        return null
    }

    private fun normalizeBearing360(deg: Double): Double = ((deg + 360.0) % 360.0 + 360.0) % 360.0

    private fun buildRouteDetails(start: RoutingNode, path: List<EdgeEntry>): RouteResult.Ok {
        val pathNodeIds = mutableListOf(start.id)
        val coordinates = mutableListOf(start.coordinates)
        data class Hint(val step: RouteStep, val atM: Double)
        val hints = mutableListOf<Hint>()
        var distanceM = 0.0
        var bearingBeforeDeg: Double? = null

        for ((index, entry) in path.withIndex()) {
            val previous = if (index > 0) path[index - 1] else null
            val junction = entry.from.coordinates
            val after = entry.shape.firstOrNull { !samePoint(it, junction) }
            val bearingAfterDeg = after?.let { bearing(junction, it) }
            val maneuver = if (previous != null) directions(bearingBeforeDeg, bearingAfterDeg) else "start"
            val name = entry.edge.name
            val ref = entry.edge.ref
            if (maneuver != "continue" || name != previous?.edge?.name || ref != previous?.edge?.ref) {
                hints.add(
                    Hint(
                        atM = distanceM,
                        step = RouteStep(
                            maneuver = maneuver,
                            coordinates = junction,
                            coordinateIndex = coordinates.size - 1,
                            instruction = instruction(maneuver, name),
                            distanceM = 0.0,
                            name = name,
                            edgeName = name,
                            ref = ref,
                            bearingBeforeDeg = bearingBeforeDeg?.let(::normalizeBearing360),
                            bearingAfterDeg = bearingAfterDeg?.let(::normalizeBearing360),
                        ),
                    )
                )
            }
            pathNodeIds.add(entry.to.id)
            for (i in 1 until entry.shape.size) {
                val pt = entry.shape[i]
                if (!samePoint(pt, coordinates.last())) coordinates.add(pt)
            }
            distanceM += entry.edge.lengthM
            bearingBeforeDeg = incomingBearing(entry)
        }

        hints.add(
            Hint(
                atM = distanceM,
                step = RouteStep(
                    maneuver = "arrive",
                    coordinates = coordinates.last(),
                    coordinateIndex = coordinates.size - 1,
                    instruction = instruction("arrive"),
                    distanceM = 0.0,
                    bearingBeforeDeg = bearingBeforeDeg?.let(::normalizeBearing360),
                ),
            )
        )

        val steps = hints.mapIndexed { idx, h ->
            val nextAt = if (idx + 1 < hints.size) hints[idx + 1].atM else h.atM
            h.step.copy(distanceM = nextAt - h.atM)
        }
        return RouteResult.Ok(
            pathNodeIds = pathNodeIds,
            coordinates = coordinates,
            distanceM = distanceM,
            steps = steps,
            etaSeconds = 0.0,
            targetSafePointId = "",
            snapDistanceM = 0.0,
        )
    }

    private fun routeFrom(start: SnapResult, request: RouteRequest, seeds: Map<String, Label>): RouteResult {
        val unreachable = RouteResult.Unreachable(snapDistanceM = start.distanceM)
        if (seeds.isEmpty()) return unreachable
        val walkSpeed = request.walkSpeedMps ?: DEFAULT_WALK_SPEED_MPS
        if (request.mode == "walk" && (!walkSpeed.isFinite() || walkSpeed <= 0.0)) return unreachable

        val closed = request.closedEdgeIds.toHashSet()
        val labels = HashMap<String, Label>(seeds)
        val queue = PriorityQueue<Label>()
        for (label in seeds.values) queue.add(label)

        var current: Label? = null
        while (queue.isNotEmpty()) {
            val popped = queue.poll()
            if (labels[popped.nodeId] !== popped) continue
            if (popped.nodeId == start.node.id) {
                current = popped
                break
            }
            val edges = incoming[popped.nodeId] ?: continue
            for (entry in edges) {
                val e = entry.edge
                if (request.mode !in e.modes || e.id in closed || (request.avoidWater && "water" in e.flags)) continue
                val grade = (entry.to.elevationM - entry.from.elevationM) / e.lengthM
                val speed = if (request.mode == "drive") DRIVE_SPEED_MPS else walkSpeed * speedFactor(grade)
                if (!speed.isFinite() || speed <= 0.0) continue
                val seconds = popped.seconds + e.lengthM / speed
                if (!seconds.isFinite()) continue
                val candidate = Label(
                    nodeId = entry.from.id,
                    seconds = seconds,
                    deeperM = popped.deeperM + entry.deeperM,
                    targetId = popped.targetId,
                    next = entry,
                )
                val previous = labels[entry.from.id]
                if (previous != null && candidate >= previous) continue
                labels[entry.from.id] = candidate
                queue.add(candidate)
            }
        }

        val settled = current ?: return unreachable
        val path = mutableListOf<EdgeEntry>()
        var next = settled.next
        while (next != null) {
            path.add(next)
            next = labels[next.to.id]?.next
        }
        val details = buildRouteDetails(start.node, path)
        return details.copy(
            etaSeconds = settled.seconds,
            targetSafePointId = settled.targetId,
            snapDistanceM = start.distanceM,
        )
    }

    /** Routes from a raw start coordinate to the best reachable evacuation point. */
    fun route(request: RouteRequest): RouteResult {
        if (!Validation.isLngLat(request.start)) return RouteResult.Unreachable()
        val start = snap(request.start) ?: return RouteResult.Unreachable()
        return routeFrom(start, request, targets)
    }

    /**
     * Recomputes a route from a fresh GPS fix to the SAME evacuation point as
     * [previousRoute], so the destination never jumps unexpectedly mid-evacuation.
     */
    fun reroute(
        previousRoute: RouteResult.Ok,
        fix: GpsFix,
        request: RouteRequest,
        maxSnapDistanceM: Double = 100.0,
    ): RouteResult {
        val pos = LngLat(fix.lon, fix.lat)
        if (!Validation.isLngLat(pos)) return RouteResult.Unreachable(reason = "invalid-position")
        if (!maxSnapDistanceM.isFinite() || maxSnapDistanceM < 0.0) {
            throw IllegalArgumentException("Invalid graph snap distance")
        }
        val start = snap(pos)
        if (start == null || start.distanceM > maxSnapDistanceM) {
            return RouteResult.Unreachable(snapDistanceM = start?.distanceM, reason = "off-graph")
        }
        val target = targetsById[previousRoute.targetSafePointId]
            ?: return RouteResult.Unreachable(snapDistanceM = start.distanceM, reason = "no-route")
        val res = routeFrom(start, request.copy(start = pos), mapOf(target.nodeId to target))
        return if (res is RouteResult.Ok) res else (res as RouteResult.Unreachable).copy(reason = "no-route")
    }
}
