/*
 * Copyright 2026 RidgetopWalker LLC
 * Licensed under the Apache License, Version 2.0.
 */
package com.ridgetopwalker.evacup.core

import com.ridgetopwalker.evacup.core.cap.CapParser
import com.ridgetopwalker.evacup.core.geo.Geometry
import com.ridgetopwalker.evacup.core.json.Json
import com.ridgetopwalker.evacup.core.json.JsonValue
import com.ridgetopwalker.evacup.core.pack.PackCrypto
import com.ridgetopwalker.evacup.core.pack.PackReader
import com.ridgetopwalker.evacup.core.pack.PackReaderOptions
import com.ridgetopwalker.evacup.core.pack.PackSignatureError
import com.ridgetopwalker.evacup.core.pack.PackSource
import com.ridgetopwalker.evacup.core.pack.RollbackStore
import com.ridgetopwalker.evacup.core.pack.SafetyInvariants
import com.ridgetopwalker.evacup.core.router.RouteProgressTracker
import com.ridgetopwalker.evacup.core.router.Router
import com.ridgetopwalker.evacup.core.router.RouterOptions
import com.ridgetopwalker.evacup.core.rules.RulesEngine
import java.io.File
import java.io.FileNotFoundException
import java.security.KeyPairGenerator
import java.security.Signature
import java.util.Base64
import kotlin.math.abs

/**
 * Replays every shared golden test vector from fixtures/vectors/ (all v1.json files)
 * against the native Kotlin :core implementation, verifying exact parity with
 * @evacup/core (TypeScript).
 */
object GoldenVectorHarness {
    data class CaseOutcome(
        val suite: String,
        val id: String,
        val passed: Boolean,
        val error: String? = null,
    )

    private fun fail(msg: String): Nothing = throw AssertionError(msg)

    private fun assertEq(actual: Any?, expected: Any?, label: String = "") {
        if (actual != expected) {
            fail((if (label.isNotEmpty()) label + ": " else "") + "expected <" + expected + "> but was <" + actual + ">")
        }
    }

    private fun assertClose(actual: Double, expected: Double, tolerance: Double, label: String = "") {
        if (!actual.isFinite() || abs(actual - expected) > tolerance) {
            fail((if (label.isNotEmpty()) label + ": " else "") + "expected " + expected + " +/- " + tolerance + " but was " + actual)
        }
    }

    /** Matches Vitest's toMatchObject semantics recursively over JsonValue trees. */
    private fun assertMatchesObject(actual: JsonValue, expected: JsonValue, path: String = "$") {
        when (expected) {
            is JsonValue.Obj -> {
                val aObj = actual as? JsonValue.Obj
                    ?: fail(path + ": expected object but got " + actual)
                for ((k, expVal) in expected.fields) {
                    val actVal = aObj[k]
                        ?: fail(path + "." + k + ": missing key in actual object")
                    assertMatchesObject(actVal, expVal, path + "." + k)
                }
            }
            is JsonValue.Arr -> {
                val aArr = actual as? JsonValue.Arr
                    ?: fail(path + ": expected array but got " + actual)
                if (aArr.items.size != expected.items.size) {
                    fail(path + ": expected array size " + expected.items.size + " but got " + aArr.items.size)
                }
                for (i in expected.items.indices) {
                    assertMatchesObject(aArr.items[i], expected.items[i], path + "[" + i + "]")
                }
            }
            is JsonValue.Num -> {
                val aNum = actual as? JsonValue.Num ?: fail(path + ": expected number but got " + actual)
                if (abs(aNum.value - expected.value) > 1e-9) {
                    fail(path + ": expected " + expected.value + " but got " + aNum.value)
                }
            }
            else -> assertEq(actual, expected, path)
        }
    }

    private fun parseLngLat(v: JsonValue): LngLat {
        val a = v as JsonValue.Arr
        return LngLat((a.items[0] as JsonValue.Num).value, (a.items[1] as JsonValue.Num).value)
    }

    private fun parseAreaGeometryRaw(v: JsonValue): AreaGeometry {
        val o = v as JsonValue.Obj
        val type = o.str("type")!!
        val coords = o.arr("coordinates")!!
        return when (type) {
            "Polygon" -> AreaGeometry.Polygon(
                coords.items.map { ring -> (ring as JsonValue.Arr).items.map(::parseLngLat) }
            )
            "MultiPolygon" -> AreaGeometry.MultiPolygon(
                coords.items.map { poly ->
                    (poly as JsonValue.Arr).items.map { ring ->
                        (ring as JsonValue.Arr).items.map(::parseLngLat)
                    }
                }
            )
            else -> throw IllegalArgumentException("Unsupported geometry type: " + type)
        }
    }

    private fun parseSafetyGeometry(v: JsonValue?): SafetyGeometry? {
        val o = v as? JsonValue.Obj ?: return null
        val type = o.str("type") ?: return null
        val coords = o.arr("coordinates") ?: return null
        return try {
            when (type) {
                "Polygon", "MultiPolygon" -> SafetyGeometry.Area(parseAreaGeometryRaw(o))
                "LineString" -> SafetyGeometry.Line(LineGeometry.LineString(coords.items.map(::parseLngLat)))
                "MultiLineString" -> SafetyGeometry.Line(
                    LineGeometry.MultiLineString(coords.items.map { (it as JsonValue.Arr).items.map(::parseLngLat) })
                )
                else -> null
            }
        } catch (_: Exception) {
            null
        }
    }

    private fun parseZoneSet(v: JsonValue): ZoneSet {
        val o = v as JsonValue.Obj
        val zones = o.arr("zones")!!.items.map { item ->
            val z = item as JsonValue.Obj
            HazardZone(
                id = z.str("id") ?: "",
                hazard = z.str("hazard")!!,
                name = z.str("name") ?: "",
                sourceId = z.str("sourceId") ?: "",
                geometry = parseAreaGeometryRaw(z["geometry"]!!),
                outsideHazard = z.bool("outsideHazard"),
            )
        }
        return ZoneSet(zones)
    }

    private fun parseGraph(v: JsonValue): RoutingGraph {
        val o = v as JsonValue.Obj
        val nodes = o.arr("nodes")!!.items.map { item ->
            val n = item as JsonValue.Obj
            RoutingNode(
                id = n.str("id")!!,
                coordinates = parseLngLat(n["coordinates"]!!),
                elevationM = n.num("elevationM")!!,
            )
        }
        val edges = (o.arr("edges")?.items ?: emptyList()).map { item ->
            val e = item as JsonValue.Obj
            RoutingEdge(
                id = e.str("id")!!,
                from = e.str("from")!!,
                to = e.str("to")!!,
                lengthM = e.num("lengthM")!!,
                modes = e.arr("modes")!!.items.map { (it as JsonValue.Str).value },
                flags = e.arr("flags")!!.items.map { (it as JsonValue.Str).value },
                name = e.str("name"),
                ref = e.str("ref"),
                coordinates = e.arr("coordinates")?.items?.map(::parseLngLat),
            )
        }
        return RoutingGraph(nodes, edges)
    }

    private fun parseSafePoints(v: JsonValue): List<SafePoint> {
        val arr = v as JsonValue.Arr
        return arr.items.map { item ->
            val p = item as JsonValue.Obj
            SafePoint(
                id = p.str("id")!!,
                kind = p.str("kind")!!,
                coordinates = parseLngLat(p["coordinates"]!!),
                sourceId = p.str("sourceId")!!,
                name = p.str("name"),
                nodeId = p.str("nodeId"),
            )
        }
    }

    private fun parseCapAlertFromJson(v: JsonValue): CapAlert {
        val o = v as JsonValue.Obj
        val refs = o.arr("references")?.items?.map { item ->
            val r = item as JsonValue.Obj
            CapReference(r.str("sender")!!, r.str("identifier")!!, r.str("sent")!!)
        } ?: emptyList()
        val info = o.arr("info")!!.items.map { item ->
            val i = item as JsonValue.Obj
            val areas = i.arr("areas")?.items?.map { aItem ->
                val a = aItem as JsonValue.Obj
                CapArea(
                    areaDesc = a.str("areaDesc") ?: "",
                    polygons = a.arr("polygons")?.items?.map(::parseAreaGeometryRaw) ?: emptyList(),
                    circles = a.arr("circles")?.items?.map { cItem ->
                        val c = cItem as JsonValue.Obj
                        CapCircle(parseLngLat(c["center"]!!), c.num("radiusKm")!!)
                    } ?: emptyList(),
                    geocodes = a.arr("geocodes")?.items?.map { gItem ->
                        val g = gItem as JsonValue.Obj
                        CapGeocode(g.str("valueName")!!, g.str("value")!!)
                    } ?: emptyList(),
                )
            } ?: emptyList()
            CapInfo(
                event = i.str("event")!!,
                category = i.arr("category")?.items?.map { (it as JsonValue.Str).value } ?: listOf("Geo"),
                urgency = i.str("urgency")!!,
                severity = i.str("severity")!!,
                certainty = i.str("certainty")!!,
                areas = areas,
                language = i.str("language"),
                headline = i.str("headline"),
                description = i.str("description"),
                instruction = i.str("instruction"),
                web = i.str("web"),
                effective = i.str("effective"),
                onset = i.str("onset"),
                expires = i.str("expires"),
            )
        }
        return CapAlert(
            id = o.str("id")!!,
            sender = o.str("sender")!!,
            sent = o.str("sent")!!,
            status = o.str("status")!!,
            msgType = o.str("msgType")!!,
            scope = o.str("scope")!!,
            references = refs,
            info = info,
            isLive = o.bool("isLive")!!,
            contentHash = o.str("contentHash") ?: "0000000000000000",
        )
    }

    private fun capAlertToJson(alert: CapAlert): JsonValue = Json.obj(
        "id" to Json.str(alert.id),
        "sender" to Json.str(alert.sender),
        "sent" to Json.str(alert.sent),
        "status" to Json.str(alert.status),
        "msgType" to Json.str(alert.msgType),
        "scope" to Json.str(alert.scope),
        "references" to Json.arr(alert.references.map { r ->
            Json.obj("sender" to Json.str(r.sender), "identifier" to Json.str(r.identifier), "sent" to Json.str(r.sent))
        }),
        "info" to Json.arr(alert.info.map { i ->
            Json.obj(
                "event" to Json.str(i.event),
                "category" to Json.arr(i.category.map { Json.str(it) }),
                "urgency" to Json.str(i.urgency),
                "severity" to Json.str(i.severity),
                "certainty" to Json.str(i.certainty),
                "areas" to Json.arr(i.areas.map { a ->
                    Json.obj(
                        "areaDesc" to Json.str(a.areaDesc),
                        "polygons" to Json.arr(a.polygons.map { geom ->
                            when (geom) {
                                is AreaGeometry.Polygon -> Json.obj(
                                    "type" to Json.str("Polygon"),
                                    "coordinates" to Json.arr(geom.coordinates.map { ring ->
                                        Json.arr(ring.map { pt -> Json.arr(listOf(Json.num(pt.lng), Json.num(pt.lat))) })
                                    }),
                                )
                                is AreaGeometry.MultiPolygon -> Json.obj(
                                    "type" to Json.str("MultiPolygon"),
                                    "coordinates" to Json.arr(geom.coordinates.map { poly ->
                                        Json.arr(poly.map { ring ->
                                            Json.arr(ring.map { pt -> Json.arr(listOf(Json.num(pt.lng), Json.num(pt.lat))) })
                                        })
                                    }),
                                )
                            }
                        }),
                        "circles" to Json.arr(a.circles.map { c ->
                            Json.obj(
                                "center" to Json.arr(listOf(Json.num(c.center.lng), Json.num(c.center.lat))),
                                "radiusKm" to Json.num(c.radiusKm),
                            )
                        }),
                        "geocodes" to Json.arr(a.geocodes.map { g ->
                            Json.obj("valueName" to Json.str(g.valueName), "value" to Json.str(g.value))
                        }),
                    )
                }),
                "language" to i.language?.let { Json.str(it) },
                "headline" to i.headline?.let { Json.str(it) },
                "description" to i.description?.let { Json.str(it) },
                "instruction" to i.instruction?.let { Json.str(it) },
                "web" to i.web?.let { Json.str(it) },
                "effective" to i.effective?.let { Json.str(it) },
                "onset" to i.onset?.let { Json.str(it) },
                "expires" to i.expires?.let { Json.str(it) },
            )
        }),
        "isLive" to Json.bool(alert.isLive),
        "contentHash" to Json.str(alert.contentHash),
    )

    private fun parseSituation(v: JsonValue): Situation {
        val o = v as JsonValue.Obj
        val df = o.obj("dataFreshness")!!
        val floodObj = o.obj("floodPack")
        val floodPack = floodObj?.let { fp ->
            val bArr = fp.arr("bounds")
            val bounds = bArr?.let {
                BBox(
                    (it.items[0] as JsonValue.Num).value,
                    (it.items[1] as JsonValue.Num).value,
                    (it.items[2] as JsonValue.Num).value,
                    (it.items[3] as JsonValue.Num).value,
                )
            }
            val wwObj = fp.obj("waterways")
            val waterways = wwObj?.let { w ->
                WaterwayCollection(
                    w.arr("features")!!.items.map { fItem ->
                        val f = fItem as JsonValue.Obj
                        val g = f.obj("geometry")!!
                        val coords = g.arr("coordinates")!!
                        val lineGeom = when (g.str("type")) {
                            "LineString" -> LineGeometry.LineString(coords.items.map(::parseLngLat))
                            "MultiLineString" -> LineGeometry.MultiLineString(
                                coords.items.map { (it as JsonValue.Arr).items.map(::parseLngLat) }
                            )
                            else -> throw IllegalArgumentException("Invalid waterway geometry")
                        }
                        WaterwayFeature(id = f.str("id"), geometry = lineGeom)
                    }
                )
            }
            FloodPackData(
                bounds = bounds,
                zones = fp["zones"]?.takeIf { it !is JsonValue.Null }?.let(::parseZoneSet),
                waterways = waterways,
                graph = fp["graph"]?.takeIf { it !is JsonValue.Null }?.let(::parseGraph),
            )
        }
        return Situation(
            hazard = o.str("hazard")!!,
            zoneStatus = ZoneStatus.fromWire(o.str("zoneStatus")!!)!!,
            alerts = o.arr("alerts")!!.items.map(::parseCapAlertFromJson),
            officialOrderPresent = o.bool("officialOrderPresent")!!,
            feltStrongShaking = o.bool("feltStrongShaking")!!,
            minutesSinceFeltShaking = o.num("minutesSinceFeltShaking"),
            dataFreshness = DataFreshness(df.str("alerts")!!, df.str("pack")!!),
            mode = o.str("mode") ?: "live",
            tsunamiSource = o.str("tsunamiSource"),
            timeWindowMinutes = o.num("timeWindowMinutes"),
            location = o["location"]?.takeIf { it !is JsonValue.Null }?.let(::parseLngLat),
            floodPack = floodPack,
            lowLyingAnswer = o.str("lowLyingAnswer"),
        )
    }

    private fun runGeometryCase(input: JsonValue.Obj, expected: JsonValue.Obj) {
        val point = input["point"]?.takeIf { it !is JsonValue.Null }?.let(::parseLngLat)
        val geom = input["geometry"]?.takeIf { it !is JsonValue.Null }?.let(::parseAreaGeometryRaw)
        val zoneSet = input["zoneSet"]?.takeIf { it !is JsonValue.Null }?.let(::parseZoneSet)
        val nearM = input.num("nearDistanceM") ?: 0.0
        val from = input["from"]?.takeIf { it !is JsonValue.Null }?.let(::parseLngLat)
        val to = input["to"]?.takeIf { it !is JsonValue.Null }?.let(::parseLngLat)

        expected.str("zoneStatus")?.let { expStatus ->
            val actual = if (zoneSet != null) {
                Geometry.classifyTsunamiZoneLocation(point, zoneSet, nearM)
            } else {
                Geometry.classifyZoneLocation(point, geom, nearM)
            }
            assertEq(actual.wire, expStatus, "zoneStatus")
        }
        if (point != null && geom != null && expected.containsKey("inside")) {
            assertEq(Geometry.pointInPolygon(point, geom), expected.bool("inside"), "inside")
        }
        if (geom != null && expected.containsKey("bbox")) {
            val actual = Geometry.boundingBox(geom)?.toList()
            val exp = if (expected["bbox"] is JsonValue.Null) null
            else expected.arr("bbox")!!.items.map { (it as JsonValue.Num).value }
            assertEq(actual, exp, "bbox")
        }
        if (point != null && geom != null && expected.containsKey("boundaryM")) {
            val dist = Geometry.distanceToPolygonBoundary(point, geom)
            if (expected["boundaryM"] is JsonValue.Null) {
                assertEq(dist, null, "boundaryM")
            } else {
                val exp = expected.num("boundaryM")!!
                val tol = expected.num("toleranceM") ?: 0.0
                if (dist == null) fail("Expected boundaryM " + exp + " but got null")
                assertClose(dist, exp, tol, "boundaryM")
            }
        }
        if (from != null && to != null && expected.containsKey("distanceM")) {
            val exp = expected.num("distanceM")!!
            val tol = expected.num("toleranceM") ?: 0.0
            assertClose(Geometry.haversineDistance(from, to), exp, tol, "distanceM")
        }
    }

    private fun runCapCase(fixturesDir: File, input: JsonValue.Obj, expected: JsonValue.Obj) {
        val format = input.str("format")!!
        if (format == "active-alerts") {
            val alerts = input.arr("fixtures")!!.items.map { item ->
                val rel = (item as JsonValue.Str).value
                val xml = File(fixturesDir, rel).readText(Charsets.UTF_8)
                when (val res = CapParser.parseCapXml(xml)) {
                    is CapParseResult.Ok -> res.alert
                    is CapParseResult.Error -> fail("Bad CAP folding fixture: " + rel)
                }
            }
            val active = CapParser.getActiveAlerts(alerts, input.str("now")!!)
            val actualJson = Json.obj("activeAlerts" to Json.arr(active.map(::capAlertToJson)))
            assertMatchesObject(actualJson, expected)
            return
        }

        val fixturePath = input.str("fixture")
        val fixtureText = fixturePath?.let { File(fixturesDir, it).readText(Charsets.UTF_8) }
        val result = when (format) {
            "cap-xml" -> CapParser.parseCapXml(fixtureText ?: input.str("text") ?: "")
            "nws-geojson" -> {
                val feature = if (fixtureText != null) {
                    val idx = (input["featureIndex"] as JsonValue.Num).asInt!!
                    (Json.parse(fixtureText) as JsonValue.Obj).arr("features")!!.items[idx]
                } else {
                    input["feature"]!!
                }
                CapParser.parseNwsAlert(feature)
            }
            else -> fail("Unsupported CAP format: " + format)
        }

        val actualJson = when (result) {
            is CapParseResult.Ok -> {
                if (!Regex("^[a-f0-9]{16}$").matches(result.alert.contentHash)) {
                    fail("Invalid contentHash: " + result.alert.contentHash)
                }
                Json.obj("ok" to Json.bool(true), "alert" to capAlertToJson(result.alert))
            }
            is CapParseResult.Error -> {
                if (result.errors.isEmpty()) fail("Expected at least one parse error")
                Json.obj(
                    "ok" to Json.bool(false),
                    "errors" to Json.arr(result.errors.map { e ->
                        Json.obj("message" to Json.str(e.message), "path" to e.path?.let { Json.str(it) })
                    }),
                )
            }
        }
        assertMatchesObject(actualJson, expected)
    }

    private fun runRulesCase(input: JsonValue.Obj, expected: JsonValue.Obj) {
        val result = if (input.containsKey("table")) {
            RulesEngine.evaluateRules(
                RulesEngine.parseRulesTable(input["table"]!!),
                parseSituation(input["situation"]!!),
            )
        } else {
            RulesEngine.evaluateRules(RulesEngine.rulesV1, parseSituation(input))
        }
        val actualJson = Json.obj(
            "action" to Json.str(result.action),
            "mode" to (result.mode?.let { Json.str(it) } ?: JsonValue.Null),
            "reasons" to Json.arr(result.reasons.map { Json.str(it) }),
            "firstActions" to result.firstActions?.let { list -> Json.arr(list.map { Json.str(it) }) },
            "timeWindowMinutes" to result.timeWindowMinutes?.let { Json.num(it) },
            "avoidWater" to result.avoidWater?.let { Json.bool(it) },
            "citationIds" to Json.arr(result.citationIds.map { Json.str(it) }),
            "matchedRuleId" to (result.matchedRuleId?.let { Json.str(it) } ?: JsonValue.Null),
        )
        assertEq(actualJson, expected, "rules decision")
    }

    private val packRouters = HashMap<String, Router>()

    private fun loadPackRouter(fixturesDir: File, packName: String): Router =
        packRouters.getOrPut(packName) {
            val packDir = File(fixturesDir, "packs/" + packName)
            val source = object : PackSource {
                override fun getBytes(path: String): ByteArray {
                    val f = File(packDir, path)
                    if (!f.exists()) throw FileNotFoundException(path)
                    return f.readBytes()
                }
            }
            val reader = PackReader(source)
            Router(reader.loadGraph(), reader.loadSafePoints())
        }

    private fun runRouterCase(fixturesDir: File, input: JsonValue.Obj, expected: JsonValue.Obj) {
        val router = if (input.containsKey("pack")) {
            loadPackRouter(fixturesDir, input.str("pack")!!)
        } else {
            val opts = input.obj("options")
            val hz = opts?.get("hazardZone")?.takeIf { it !is JsonValue.Null }?.let(::parseAreaGeometryRaw)
            Router(parseGraph(input["graph"]!!), parseSafePoints(input["safePoints"]!!), RouterOptions(hazardZone = hz))
        }
        val reqObj = input.obj("request")!!
        val req = RouteRequest(
            start = parseLngLat(reqObj["start"]!!),
            mode = reqObj.str("mode")!!,
            closedEdgeIds = reqObj.arr("closedEdgeIds")?.items?.map { (it as JsonValue.Str).value } ?: emptyList(),
            walkSpeedMps = reqObj.num("walkSpeedMps"),
            avoidWater = reqObj.bool("avoidWater") ?: false,
        )

        val result = router.route(req)
        val status = if (result is RouteResult.Ok) "ok" else "unreachable"
        assertEq(status, expected.str("status"), "router status")

        expected.num("snapDistanceM")?.let { expSnap ->
            val actualSnap = when (result) {
                is RouteResult.Ok -> result.snapDistanceM
                is RouteResult.Unreachable -> result.snapDistanceM
            } ?: fail("Expected snapDistanceM but was null")
            assertClose(actualSnap, expSnap, 0.005, "snapDistanceM")
        }

        if (result is RouteResult.Ok) {
            assertEq(result.targetSafePointId, expected.str("targetSafePointId"), "targetSafePointId")
            assertClose(result.distanceM, expected.num("distanceM")!!, expected.num("toleranceM")!!, "distanceM")
            assertClose(result.etaSeconds, expected.num("etaSeconds")!!, 1e-6, "etaSeconds")
            expected.arr("pathMustInclude")?.items?.forEach { node ->
                val id = (node as JsonValue.Str).value
                if (id !in result.pathNodeIds) fail("Expected path to include " + id)
            }
            expected.arr("pathMustExclude")?.items?.forEach { node ->
                val id = (node as JsonValue.Str).value
                if (id in result.pathNodeIds) fail("Expected path to exclude " + id)
            }
            expected.arr("pathNodeIds")?.let { expIds ->
                assertEq(result.pathNodeIds, expIds.items.map { (it as JsonValue.Str).value }, "pathNodeIds")
            }
            expected.arr("coordinates")?.let { expCoords ->
                assertEq(result.coordinates, expCoords.items.map(::parseLngLat), "coordinates")
            }
            expected.arr("steps")?.let { expSteps ->
                val actualSteps = Json.arr(result.steps.map { s ->
                    Json.obj(
                        "maneuver" to Json.str(s.maneuver),
                        "coordinates" to Json.arr(listOf(Json.num(s.coordinates.lng), Json.num(s.coordinates.lat))),
                        "instruction" to Json.str(s.instruction),
                        "distanceM" to Json.num(s.distanceM),
                        "edgeName" to s.edgeName?.let { Json.str(it) },
                    )
                })
                assertMatchesObject(actualSteps, expSteps, "steps")
            }
        }
    }

    private fun runSafetyCase(input: JsonValue.Obj, expected: JsonValue.Obj) {
        val invObj = input.obj("inventory")!!
        val layers = invObj.arr("layers")!!.items.map { item ->
            val l = item as JsonValue.Obj
            SafetyInventoryLayer(
                sourceId = l.str("sourceId")!!,
                dataset = l.str("dataset")!!,
                version = l.str("version")!!,
                inputFeatureIds = l.arr("inputFeatureIds")!!.items.map { (it as JsonValue.Str).value },
                outputFeatureIds = l.arr("outputFeatureIds")!!.items.map { (it as JsonValue.Str).value },
                exclusions = (l.arr("exclusions")?.items ?: emptyList()).map { ex ->
                    val e = ex as JsonValue.Obj
                    SafetyExclusion(e.str("featureId")!!, e.str("reason")!!)
                },
                geometryFeatureIds = l.arr("geometryFeatureIds")?.items?.map { (it as JsonValue.Str).value },
                officialSafePoints = l.arr("officialSafePoints")?.items?.map { sp ->
                    val r = sp as JsonValue.Obj
                    OfficialSafePointRecord(
                        safePointId = r.str("safePointId")!!,
                        featureId = r.str("featureId")!!,
                        unreachableReason = r.str("unreachableReason"),
                        builtVes = r.bool("builtVes"),
                    )
                },
            )
        }
        val comparisons = (input.arr("geometryComparisons")?.items ?: emptyList()).map { item ->
            val c = item as JsonValue.Obj
            SafetyGeometryComparison(
                sourceId = c.str("sourceId")!!,
                featureId = c.str("featureId")!!,
                source = parseSafetyGeometry(c["source"]),
                output = parseSafetyGeometry(c["output"]),
            )
        }
        fun parsePackSize(o: JsonValue.Obj): SafetyPackSize = SafetyPackSize(
            manifestBytes = (o["manifestBytes"] as JsonValue.Num).asLong!!,
            files = o.arr("files")!!.items.map { item ->
                val f = item as JsonValue.Obj
                SafetyPackFile(
                    path = f.str("path")!!,
                    fileClass = f.str("class")!!,
                    sha256 = f.str("sha256")!!,
                    bytes = (f["bytes"] as JsonValue.Num).asLong!!,
                )
            },
        )
        val safetyInput = SafetyInvariantInput(
            inventory = SafetyInventory(layers),
            geometryComparisons = comparisons,
            zoneTestPoints = (input.arr("zoneTestPoints")?.items ?: emptyList()).map(::parseLngLat),
            graph = parseGraph(input["graph"]!!),
            safePoints = input["safePoints"]?.let(::parseSafePoints) ?: emptyList(),
            evacuationStartNodeIds = (input.arr("evacuationStartNodeIds")?.items ?: emptyList()).map { (it as JsonValue.Str).value },
            pack = parsePackSize(input.obj("pack")!!),
            trimmedPack = input.obj("trimmedPack")?.let(::parsePackSize),
        )
        val res = SafetyInvariants.checkSafetyInvariants(safetyInput)
        assertEq(res.ok, expected.bool("ok"), "safety.ok")
        assertEq(
            res.failures.map { it.code },
            expected.arr("failureCodes")!!.items.map { (it as JsonValue.Str).value },
            "safety.failureCodes",
        )
    }

    fun runAllGoldenVectors(fixturesDir: File): List<CaseOutcome> {
        val vectorsDir = File(fixturesDir, "vectors")
        val files = vectorsDir.listFiles { f -> f.name.endsWith(".json") }?.sortedBy { it.name }
            ?: fail("Missing vectors directory: " + vectorsDir)
        val outcomes = mutableListOf<CaseOutcome>()
        val areas = mutableSetOf<String>()
        val coveredRuleIds = mutableSetOf<String?>()

        for (file in files) {
            val parsed = Json.parse(file.readText(Charsets.UTF_8)) as JsonValue.Obj
            val area = parsed.str("area")!!
            // Trust and pack-manifest-v3 vectors are replayed by TrustVectorsTest.
            if (area == "trust" || area == "pack-manifest-v3") continue
            areas.add(area)
            val cases = parsed.arr("cases")!!.items
            for (c in cases) {
                val entry = c as JsonValue.Obj
                val id = entry.str("id")!!
                val input = entry.obj("input")!!
                val expected = entry.obj("expected")!!
                if (area == "rules" && !input.containsKey("table")) {
                    coveredRuleIds.add(expected.str("matchedRuleId"))
                }
                val outcome = try {
                    when (area) {
                        "geometry" -> runGeometryCase(input, expected)
                        "cap" -> runCapCase(fixturesDir, input, expected)
                        "rules" -> runRulesCase(input, expected)
                        "router" -> runRouterCase(fixturesDir, input, expected)
                        "safety" -> runSafetyCase(input, expected)
                        else -> fail("Unknown vector area: " + area)
                    }
                    CaseOutcome(area, id, true)
                } catch (t: Throwable) {
                    CaseOutcome(area, id, false, t.message ?: t.toString())
                }
                outcomes.add(outcome)
            }
        }

        val expectedAreas = setOf("geometry", "cap", "rules", "router", "safety")
        outcomes.add(
            if (areas == expectedAreas) CaseOutcome("meta", "loads-all-golden-vector-areas", true)
            else CaseOutcome("meta", "loads-all-golden-vector-areas", false, "Got " + areas)
        )
        val allRuleIds = RulesEngine.rulesV1.rows.map { it.id }.toSet()
        outcomes.add(
            if (coveredRuleIds == allRuleIds) CaseOutcome("meta", "covers-every-rules-table-row", true)
            else CaseOutcome("meta", "covers-every-rules-table-row", false, "Missing: " + (allRuleIds - coveredRuleIds))
        )
        return outcomes
    }

    /** Verifies Ed25519 manifest signing, SHA-256 tamper rejection, rollback floor, and RouteProgressTracker. */
    fun runCryptoAndProgressTests(): List<CaseOutcome> {
        val out = mutableListOf<CaseOutcome>()
        fun test(name: String, block: () -> Unit) {
            out.add(
                try {
                    block()
                    CaseOutcome("unit", name, true)
                } catch (t: Throwable) {
                    CaseOutcome("unit", name, false, t.message ?: t.toString())
                }
            )
        }

        test("bundled-trusted-pack-keys-load") {
            val keys = PackCrypto.loadBundledTrustedPackKeys()
            assertEq(keys.size >= 1, true, "trusted keys non-empty")
            assertEq(keys.first().algorithm, "Ed25519", "algorithm")
        }

        test("ed25519-sign-verify-tamper-and-rollback") {
            val kpg = KeyPairGenerator.getInstance("Ed25519")
            val kp = kpg.generateKeyPair()
            val spkiB64 = Base64.getEncoder().encodeToString(kp.public.encoded)
            val trusted = listOf(
                TrustedPackKey("test-key-1", "Ed25519", spkiB64, "2026-12-20T00:00:00Z", "test")
            )
            val verifier = PackCrypto.createEd25519Verifier(trusted)

            val zonesBytes = """{"zones":[]}""".toByteArray(Charsets.UTF_8)
            val zonesSha = PackCrypto.sha256Hex(zonesBytes)
            val draftManifest = PackManifest(
                schemaVersion = 1,
                packId = "or-testpack0001",
                region = "test",
                builtAt = "2026-12-20T12:00:00Z",
                sources = listOf(PackDatasetSource("s1", "Test", "1.0", "CC0", "Test")),
                files = listOf(PackFile("zones.json", zonesSha, zonesBytes.size.toLong())),
                signature = PackSignature("Ed25519", "test-key-1", ""),
            )
            val payload = PackCrypto.packSignaturePayload(draftManifest)
            val signer = Signature.getInstance("Ed25519")
            signer.initSign(kp.private)
            signer.update(payload)
            val sigB64 = Base64.getEncoder().encodeToString(signer.sign())

            val signedManifestJson = (
                "{" +
                "\"schemaVersion\":1," +
                "\"packId\":\"or-testpack0001\"," +
                "\"region\":\"test\"," +
                "\"builtAt\":\"2026-12-20T12:00:00Z\"," +
                "\"sources\":[{\"id\":\"s1\",\"dataset\":\"Test\",\"version\":\"1.0\",\"license\":\"CC0\",\"attribution\":\"Test\"}]," +
                "\"files\":[{\"path\":\"zones.json\",\"sha256\":\"" + zonesSha + "\",\"bytes\":" + zonesBytes.size + "}]," +
                "\"signature\":{\"algorithm\":\"Ed25519\",\"keyId\":\"test-key-1\",\"value\":\"" + sigB64 + "\"}" +
                "}"
            ).toByteArray(Charsets.UTF_8)

            val floor = HashMap<String, String>()
            val sequences = HashMap<String, Long>()
            val rollbackStore = object : RollbackStore {
                override fun getMinimumBuiltAt(packId: String): String? = floor[packId]
                override fun setMinimumBuiltAt(packId: String, builtAt: String) { floor[packId] = builtAt }
                override fun getMinimumSequence(packId: String): Long? = sequences[packId]
                override fun setMinimumSequence(packId: String, sequence: Long) { sequences[packId] = sequence }
                override fun acceptFloors(packId: String, builtAt: String, sequence: Long?): Boolean {
                    val existingBuilt = floor[packId]
                    if (existingBuilt != null && builtAt < existingBuilt) return false
                    val existingSeq = sequences[packId]
                    if (existingSeq != null && (sequence == null || sequence < existingSeq)) return false
                    floor[packId] = builtAt
                    if (sequence != null) sequences[packId] = sequence
                    return true
                }
            }
            val src = object : PackSource {
                override fun getBytes(path: String): ByteArray = when (path) {
                    "manifest.json" -> signedManifestJson
                    "zones.json" -> zonesBytes
                    else -> throw FileNotFoundException(path)
                }
            }

            // 1. Valid signed pack passes and advances rollback floor.
            val reader = PackReader(src, PackReaderOptions(verifySignature = verifier, rollbackStore = rollbackStore))
            val loaded = reader.loadZones()
            assertEq(loaded.zones.size, 0, "zones")
            assertEq(floor["or-testpack0001"], "2026-12-20T12:00:00Z", "rollback floor updated")

            // 2. Tampered file fails SHA-256 verification.
            val badSrc = object : PackSource {
                override fun getBytes(path: String): ByteArray = when (path) {
                    "manifest.json" -> signedManifestJson
                    "zones.json" -> """{"zones":[ ]}""".toByteArray(Charsets.UTF_8)
                    else -> throw FileNotFoundException(path)
                }
            }
            val badReader = PackReader(badSrc, PackReaderOptions(verifySignature = verifier))
            val check = badReader.verifyAllFiles()
            assertEq(check.ok, false, "tampered pack rejected")

            // 3. Rollback to older builtAt is rejected.
            val olderManifestJson = String(signedManifestJson, Charsets.UTF_8)
                .replace("2026-12-20T12:00:00Z", "2026-12-19T12:00:00Z")
                .toByteArray(Charsets.UTF_8)
            val oldSrc = object : PackSource {
                override fun getBytes(path: String): ByteArray =
                    if (path == "manifest.json") olderManifestJson else zonesBytes
            }
            var rejectedRollback = false
            try {
                PackReader(oldSrc, PackReaderOptions(verifySignature = verifier, rollbackStore = rollbackStore)).loadManifest()
            } catch (_: IllegalStateException) {
                rejectedRollback = true
            }
            assertEq(rejectedRollback, true, "rollback rejected")

            // 4. Tampered signature is rejected with PackSignatureError.
            val badSigJson = String(signedManifestJson, Charsets.UTF_8)
                .replace(sigB64, "A".repeat(86) + "==")
                .toByteArray(Charsets.UTF_8)
            val badSigSrc = object : PackSource {
                override fun getBytes(path: String): ByteArray =
                    if (path == "manifest.json") badSigJson else zonesBytes
            }
            var sigRejected = false
            try {
                PackReader(badSigSrc, PackReaderOptions(verifySignature = verifier)).loadManifest()
            } catch (e: PackSignatureError) {
                sigRejected = e.reason == "invalid"
            }
            assertEq(sigRejected, true, "invalid signature rejected")
        }

        test("route-progress-off-route-hysteresis-and-arrival-latch") {
            val route = RouteResult.Ok(
                pathNodeIds = listOf("n1", "n2"),
                coordinates = listOf(LngLat(-123.9200, 45.9900), LngLat(-123.9180, 45.9900)),
                distanceM = 155.0,
                steps = listOf(
                    RouteStep("start", LngLat(-123.9200, 45.9900), 0, "Start on Broadway.", 155.0, "Broadway", "Broadway"),
                    RouteStep("arrive", LngLat(-123.9180, 45.9900), 1, "Arrive at the evacuation point.", 0.0),
                ),
                etaSeconds = 138.0,
                targetSafePointId = "sp-1",
                snapDistanceM = 2.0,
            )
            val tracker = RouteProgressTracker(route)

            val offFix = GpsFix(lat = 45.9910, lon = -123.9190, accuracyM = 5.0)
            assertEq(tracker.update(offFix).offRoute, false, "fix 1 not offRoute")
            assertEq(tracker.update(offFix).offRoute, false, "fix 2 not offRoute")
            assertEq(tracker.update(offFix).offRoute, true, "fix 3 enters offRoute")

            val onFix = GpsFix(lat = 45.9900, lon = -123.9190, accuracyM = 5.0)
            assertEq(tracker.update(onFix).offRoute, true, "exit fix 1 still offRoute")
            assertEq(tracker.update(onFix).offRoute, false, "exit fix 2 back onRoute")

            val arriveFix = GpsFix(lat = 45.9900, lon = -123.9180, accuracyM = 5.0)
            assertEq(tracker.update(arriveFix).arrived, true, "arrived")
            val drifted = tracker.update(offFix)
            assertEq(drifted.arrived, true, "arrival stays latched")
            assertEq(drifted.offRoute, false, "never offRoute after arrival")
        }

        return out
    }

    @JvmStatic
    fun main(args: Array<String>) {
        val fixturesPath = args.firstOrNull()
            ?: System.getProperty("evacup.fixtures.dir")
            ?: "../../fixtures"
        val fixturesDir = File(fixturesPath).canonicalFile
        val results = runAllGoldenVectors(fixturesDir) + runCryptoAndProgressTests()
        val bySuite = results.groupBy { it.suite }
        for ((suite, items) in bySuite) {
            val passed = items.count { it.passed }
            println("SUITE " + suite + ": " + passed + "/" + items.size + " passed")
            for (f in items.filter { !it.passed }) {
                println("  FAIL [" + f.suite + "] " + f.id + ": " + f.error)
            }
        }
        val totalPassed = results.count { it.passed }
        println("TOTAL: " + totalPassed + "/" + results.size + " passed")
        if (totalPassed != results.size) {
            System.exit(1)
        }
    }
}
