/*
 * Copyright 2026 RidgetopWalker LLC
 * Licensed under the Apache License, Version 2.0.
 */
package com.ridgetopwalker.evacup.core.cap

import com.ridgetopwalker.evacup.core.AreaGeometry
import com.ridgetopwalker.evacup.core.CapAlert
import com.ridgetopwalker.evacup.core.CapArea
import com.ridgetopwalker.evacup.core.CapCircle
import com.ridgetopwalker.evacup.core.CapGeocode
import com.ridgetopwalker.evacup.core.CapInfo
import com.ridgetopwalker.evacup.core.CapParseError
import com.ridgetopwalker.evacup.core.CapParseResult
import com.ridgetopwalker.evacup.core.CapReference
import com.ridgetopwalker.evacup.core.CapXmlParseOptions
import com.ridgetopwalker.evacup.core.LngLat
import com.ridgetopwalker.evacup.core.NwsAlertCollectionParseOptions
import com.ridgetopwalker.evacup.core.Validation
import com.ridgetopwalker.evacup.core.json.Json
import com.ridgetopwalker.evacup.core.json.JsonValue

/**
 * Official alert parsing (CAP 1.2 XML + NWS GeoJSON) and lifecycle folding.
 *
 * Terms:
 * - CAP (Common Alerting Protocol): OASIS XML standard used by NTWC tsunami bulletins.
 * - NWS GeoJSON: National Weather Service api.weather.gov alert format.
 * - UGC (Universal Geographic Code, e.g. ORZ001 or ORC007): NWS zone or county code.
 * - FNV-1a 64: fast non-cryptographic fingerprint over normalized alert JSON used
 *   solely for deduplication (it does NOT prove message authenticity).
 */
object CapParser {
    private val statuses = listOf("Actual", "Exercise", "System", "Test", "Draft")
    private val messageTypes = listOf("Alert", "Update", "Cancel", "Ack", "Error")
    private val scopes = listOf("Public", "Restricted", "Private")
    private val urgencies = listOf("Immediate", "Expected", "Future", "Past", "Unknown")
    private val severities = listOf("Extreme", "Severe", "Moderate", "Minor", "Unknown")
    private val certainties = listOf("Observed", "Likely", "Possible", "Unlikely", "Unknown")
    private val categories = listOf(
        "Geo", "Met", "Safety", "Security", "Rescue", "Fire", "Health",
        "Env", "Transport", "Infra", "CBRNE", "Other",
    )

    private val decimalRegex = Regex("""^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$""")
    private val ugcUrlRegex = Regex("""^(?:https://api\.weather\.gov/zones/[a-z]+/)?([A-Z]{2}[CZ]\d{3})$""")

    private val messageOrder = mapOf(
        "Alert" to 0,
        "Update" to 1,
        "Cancel" to 2,
        "Ack" to 3,
        "Error" to 4,
    )

    private class InvalidField(val path: String, message: String) : Exception(message)

    private fun requiredText(value: String?, path: String): String {
        if (value == null || value.isBlank()) throw InvalidField(path, "Expected nonempty text")
        return value.trim()
    }

    private fun optionalText(value: String?, path: String): String? =
        if (value == null || value.isEmpty()) null else requiredText(value, path)

    private fun timestamp(value: String?, path: String): String {
        if (value == null || !Validation.isTimestamp(value)) {
            throw InvalidField(path, "Expected an ISO 8601 timestamp with an offset")
        }
        return value
    }

    private fun choice(value: String?, allowed: List<String>, path: String): String {
        if (value == null || value !in allowed) {
            throw InvalidField(path, "Expected one of " + allowed.joinToString(", "))
        }
        return value
    }

    private fun parseReference(sender: String?, identifier: String?, sent: String?): CapReference =
        CapReference(
            sender = requiredText(sender, "references.sender"),
            identifier = requiredText(identifier, "references.identifier"),
            sent = timestamp(sent, "references.sent"),
        )

    /**
     * Computes the 64-bit FNV-1a hash over UTF-8 normalized JSON, matching
     * @evacup/core/src/cap/index.ts byte-for-byte.
     */
    internal fun fnv1a64Hex(utf8Bytes: ByteArray): String {
        // Unsigned 64-bit FNV-1a offset basis and prime.
        var hash: ULong = 0xcbf29ce484222325uL
        val prime: ULong = 0x100000001b3uL
        for (b in utf8Bytes) {
            hash = (hash xor (b.toUByte().toULong())) * prime
        }
        return hash.toString(16).padStart(16, '0')
    }

    private fun geometryToJson(g: AreaGeometry): JsonValue = when (g) {
        is AreaGeometry.Polygon -> Json.obj(
            "type" to Json.str("Polygon"),
            "coordinates" to Json.arr(g.coordinates.map { ring ->
                Json.arr(ring.map { pt -> Json.arr(listOf(Json.num(pt.lng), Json.num(pt.lat))) })
            }),
        )
        is AreaGeometry.MultiPolygon -> Json.obj(
            "type" to Json.str("MultiPolygon"),
            "coordinates" to Json.arr(g.coordinates.map { poly ->
                Json.arr(poly.map { ring ->
                    Json.arr(ring.map { pt -> Json.arr(listOf(Json.num(pt.lng), Json.num(pt.lat))) })
                })
            }),
        )
    }

    private fun alertForHashToJson(alert: CapAlert): JsonValue = Json.obj(
        "id" to Json.str(alert.id),
        "sender" to Json.str(alert.sender),
        "sent" to Json.str(alert.sent),
        "status" to Json.str(alert.status),
        "msgType" to Json.str(alert.msgType),
        "scope" to Json.str(alert.scope),
        "references" to Json.arr(alert.references.map { ref ->
            Json.obj(
                "sender" to Json.str(ref.sender),
                "identifier" to Json.str(ref.identifier),
                "sent" to Json.str(ref.sent),
            )
        }),
        "info" to Json.arr(alert.info.map { info ->
            Json.obj(
                "event" to Json.str(info.event),
                "category" to Json.arr(info.category.map { Json.str(it) }),
                "urgency" to Json.str(info.urgency),
                "severity" to Json.str(info.severity),
                "certainty" to Json.str(info.certainty),
                "areas" to Json.arr(info.areas.map { area ->
                    Json.obj(
                        "areaDesc" to Json.str(area.areaDesc),
                        "polygons" to Json.arr(area.polygons.map { geometryToJson(it) }),
                        "circles" to Json.arr(area.circles.map { c ->
                            Json.obj(
                                "center" to Json.arr(listOf(Json.num(c.center.lng), Json.num(c.center.lat))),
                                "radiusKm" to Json.num(c.radiusKm),
                            )
                        }),
                        "geocodes" to Json.arr(area.geocodes.map { g ->
                            Json.obj("valueName" to Json.str(g.valueName), "value" to Json.str(g.value))
                        }),
                    )
                }),
                "language" to info.language?.let { Json.str(it) },
                "headline" to info.headline?.let { Json.str(it) },
                "description" to info.description?.let { Json.str(it) },
                "instruction" to info.instruction?.let { Json.str(it) },
                "web" to info.web?.let { Json.str(it) },
                "effective" to info.effective?.let { Json.str(it) },
                "onset" to info.onset?.let { Json.str(it) },
                "expires" to info.expires?.let { Json.str(it) },
            )
        }),
        "isLive" to Json.bool(alert.isLive),
    )

    private fun normalizeAlert(
        identifier: String?,
        sender: String?,
        sent: String?,
        statusRaw: String?,
        msgTypeRaw: String?,
        scopeRaw: String?,
        references: List<CapReference>,
        info: List<CapInfo>,
    ): CapAlert {
        val status = choice(statusRaw, statuses, "status")
        val draft = CapAlert(
            id = requiredText(identifier, "identifier"),
            sender = requiredText(sender, "sender"),
            sent = timestamp(sent, "sent"),
            status = status,
            msgType = choice(msgTypeRaw, messageTypes, "msgType"),
            scope = choice(scopeRaw, scopes, "scope"),
            references = references,
            info = info,
            isLive = status == "Actual",
            contentHash = "",
        )
        val normalizedJson = Json.stringify(alertForHashToJson(draft))
        val hash = fnv1a64Hex(normalizedJson.toByteArray(Charsets.UTF_8))
        return draft.copy(contentHash = hash)
    }

    private fun normalizeInfo(
        event: String?,
        categoryList: List<String?>,
        urgency: String?,
        severity: String?,
        certainty: String?,
        areas: List<CapArea>,
        language: String?,
        headline: String?,
        description: String?,
        instruction: String?,
        web: String?,
        effective: String?,
        onset: String?,
        expires: String?,
        preserveOfficialText: Boolean = false,
    ): CapInfo {
        if (categoryList.isEmpty()) {
            throw InvalidField("info.category", "Expected one or more categories")
        }
        val cats = categoryList.map { choice(it, categories, "info.category") }
        fun official(value: String?, fieldName: String): String? =
            if (preserveOfficialText && value != null) value else optionalText(value, "info." + fieldName)
        fun optTime(value: String?, fieldName: String): String? =
            if (value == null || value.isEmpty()) null else timestamp(value, "info." + fieldName)

        return CapInfo(
            event = requiredText(event, "info.event"),
            category = cats,
            urgency = choice(urgency, urgencies, "info.urgency"),
            severity = choice(severity, severities, "info.severity"),
            certainty = choice(certainty, certainties, "info.certainty"),
            areas = areas,
            language = optionalText(language, "info.language"),
            headline = official(headline, "headline"),
            description = official(description, "description"),
            instruction = official(instruction, "instruction"),
            web = optionalText(web, "info.web"),
            effective = optTime(effective, "effective"),
            onset = optTime(onset, "onset"),
            expires = optTime(expires, "expires"),
        )
    }

    /** CAP writes points as "lat,lon"; convert to GeoJSON [lng, lat]. */
    private fun capPosition(value: String): LngLat {
        val parts = value.split(",")
        if (parts.size != 2 || parts.any { !decimalRegex.matches(it) }) {
            throw InvalidField("area", "Invalid CAP latitude,longitude pair")
        }
        val lat = parts[0].toDoubleOrNull()
        val lng = parts[1].toDoubleOrNull()
        val pt = if (lat != null && lng != null) LngLat(lng, lat) else null
        if (pt == null || !Validation.isLngLat(pt)) {
            throw InvalidField("area", "Invalid CAP latitude,longitude pair")
        }
        return pt
    }

    private fun parseXmlArea(element: CapXml.Element): CapArea {
        val polygons = CapXml.children(element, "polygon").map { polyEl ->
            val raw = CapXml.elementText(polyEl)
            val ring = if (raw.isEmpty()) emptyList() else raw.split(Regex("\\s+")).map(::capPosition)
            if (!Validation.isLinearRing(ring)) {
                throw InvalidField("area.polygon", "Expected a closed ring of at least four positions")
            }
            AreaGeometry.Polygon(listOf(ring))
        }
        val circles = CapXml.children(element, "circle").map { circleEl ->
            val tokens = CapXml.elementText(circleEl).split(Regex("\\s+"))
            if (tokens.size != 2 || !decimalRegex.matches(tokens[1])) {
                throw InvalidField("area.circle", "Expected latitude,longitude and a nonnegative radius in km")
            }
            val radiusKm = tokens[1].toDoubleOrNull()
            if (radiusKm == null || !radiusKm.isFinite() || radiusKm < 0.0) {
                throw InvalidField("area.circle", "Expected latitude,longitude and a nonnegative radius in km")
            }
            CapCircle(center = capPosition(tokens[0]), radiusKm = radiusKm)
        }
        val geocodes = CapXml.children(element, "geocode").map { geoEl ->
            CapGeocode(
                valueName = requiredText(CapXml.field(geoEl, "valueName"), "area.geocode.valueName"),
                value = requiredText(CapXml.field(geoEl, "value"), "area.geocode.value"),
            )
        }
        return CapArea(
            areaDesc = requiredText(CapXml.field(element, "areaDesc"), "area.areaDesc"),
            polygons = polygons,
            circles = circles,
            geocodes = geocodes,
        )
    }

    private fun parseFailure(error: Throwable): CapParseResult.Error =
        if (error is InvalidField) {
            CapParseResult.Error(listOf(CapParseError(message = error.message ?: "Invalid alert", path = error.path)))
        } else {
            CapParseResult.Error(listOf(CapParseError(message = error.message ?: "Invalid alert")))
        }

    /** Parses a CAP 1.2 XML alert document. Never throws; returns Error on any malformed input. */
    fun parseCapXml(xml: String, options: CapXmlParseOptions = CapXmlParseOptions()): CapParseResult {
        return try {
            val root = CapXml.parseXml(xml, options)
            if (!CapXml.hasName(root, "alert")) throw InvalidField("alert", "Expected a CAP alert root")
            val refText = CapXml.field(root, "references")
            val references = if (refText.isNullOrEmpty()) {
                emptyList()
            } else {
                refText.split(Regex("\\s+")).map { item ->
                    val triple = item.split(",")
                    if (triple.size != 3) {
                        throw InvalidField("references", "Expected sender,identifier,sent triples")
                    }
                    parseReference(triple[0], triple[1], triple[2])
                }
            }
            val preserve = options.preserveOfficialText
            val info = CapXml.children(root, "info").map { entry ->
                normalizeInfo(
                    event = CapXml.field(entry, "event"),
                    categoryList = CapXml.children(entry, "category").map { CapXml.elementText(it) },
                    urgency = CapXml.field(entry, "urgency"),
                    severity = CapXml.field(entry, "severity"),
                    certainty = CapXml.field(entry, "certainty"),
                    areas = CapXml.children(entry, "area").map(::parseXmlArea),
                    language = CapXml.field(entry, "language"),
                    headline = CapXml.field(entry, "headline", preserve),
                    description = CapXml.field(entry, "description", preserve),
                    instruction = CapXml.field(entry, "instruction", preserve),
                    web = CapXml.field(entry, "web"),
                    effective = CapXml.field(entry, "effective"),
                    onset = CapXml.field(entry, "onset"),
                    expires = CapXml.field(entry, "expires"),
                    preserveOfficialText = preserve,
                )
            }
            CapParseResult.Ok(
                normalizeAlert(
                    identifier = CapXml.field(root, "identifier"),
                    sender = CapXml.field(root, "sender"),
                    sent = CapXml.field(root, "sent"),
                    statusRaw = CapXml.field(root, "status"),
                    msgTypeRaw = CapXml.field(root, "msgType"),
                    scopeRaw = CapXml.field(root, "scope"),
                    references = references,
                    info = info,
                )
            )
        } catch (t: Throwable) {
            parseFailure(t)
        }
    }

    private fun jsonToLngLat(value: JsonValue): LngLat? {
        val arr = value as? JsonValue.Arr ?: return null
        if (arr.items.size != 2) return null
        val lng = (arr.items[0] as? JsonValue.Num)?.value ?: return null
        val lat = (arr.items[1] as? JsonValue.Num)?.value ?: return null
        val pt = LngLat(lng, lat)
        return if (Validation.isLngLat(pt)) pt else null
    }

    internal fun jsonToAreaGeometry(value: JsonValue): AreaGeometry? {
        val obj = value as? JsonValue.Obj ?: return null
        val type = obj.str("type") ?: return null
        val coords = obj.arr("coordinates") ?: return null
        return when (type) {
            "Polygon" -> {
                val rings = coords.items.map { ringVal ->
                    val ringArr = ringVal as? JsonValue.Arr ?: return null
                    ringArr.items.map { jsonToLngLat(it) ?: return null }
                }
                val poly = AreaGeometry.Polygon(rings)
                if (Validation.isAreaGeometry(poly)) poly else null
            }
            "MultiPolygon" -> {
                val polys = coords.items.map { polyVal ->
                    val polyArr = polyVal as? JsonValue.Arr ?: return null
                    polyArr.items.map { ringVal ->
                        val ringArr = ringVal as? JsonValue.Arr ?: return null
                        ringArr.items.map { jsonToLngLat(it) ?: return null }
                    }
                }
                val multi = AreaGeometry.MultiPolygon(polys)
                if (Validation.isAreaGeometry(multi)) multi else null
            }
            else -> null
        }
    }

    private fun jsonStrStrict(obj: JsonValue.Obj, key: String, path: String): String? {
        val v = obj[key] ?: return null
        if (v is JsonValue.Null) return null
        return (v as? JsonValue.Str)?.value ?: throw InvalidField(path, "Expected nonempty text")
    }

    private fun nwsGeocodes(value: JsonValue?): List<CapGeocode> {
        if (value == null || value is JsonValue.Null) return emptyList()
        val obj = value as? JsonValue.Obj ?: throw InvalidField("properties.geocode", "Expected a geocode map")
        val out = mutableListOf<CapGeocode>()
        for (valueName in obj.fields.keys.sorted()) {
            val codes = obj[valueName] as? JsonValue.Arr
                ?: throw InvalidField("properties.geocode", "Expected a geocode list")
            for (codeVal in codes.items) {
                val code = (codeVal as? JsonValue.Str)?.value
                out.add(CapGeocode(valueName = valueName, value = requiredText(code, "properties.geocode")))
            }
        }
        return out
    }

    private fun nwsZoneCodes(value: JsonValue?, geocodes: List<CapGeocode>): List<CapGeocode> {
        val arr = value as? JsonValue.Arr ?: return geocodes
        val existingUgc = geocodes.filter { it.valueName == "UGC" }.map { it.value }.toSet()
        val extra = sortedSetOf<String>()
        for (item in arr.items) {
            val url = (item as? JsonValue.Str)?.value ?: continue
            val code = ugcUrlRegex.matchEntire(url)?.groupValues?.get(1)
            if (code != null && code !in existingUgc) extra.add(code)
        }
        return geocodes + extra.map { CapGeocode(valueName = "UGC", value = it) }
    }

    /** Converts one NWS GeoJSON Feature into a normalized CapAlert. */
    fun parseNwsAlert(feature: JsonValue, preserveOfficialText: Boolean = false): CapParseResult {
        return try {
            val obj = feature as? JsonValue.Obj
                ?: throw InvalidField("feature", "Expected an NWS GeoJSON alert feature")
            if (obj.str("type") != "Feature") {
                throw InvalidField("feature", "Expected an NWS GeoJSON alert feature")
            }
            val props = obj.obj("properties")
                ?: throw InvalidField("feature", "Expected an NWS GeoJSON alert feature")
            val geomVal = obj["geometry"]
            val geometry = if (geomVal == null || geomVal is JsonValue.Null) {
                null
            } else {
                jsonToAreaGeometry(geomVal)
                    ?: throw InvalidField("geometry", "Expected a Polygon, MultiPolygon, or null geometry")
            }
            val refsVal = props["references"]
            val references = when (refsVal) {
                null, is JsonValue.Null -> emptyList()
                is JsonValue.Arr -> refsVal.items.map { item ->
                    val r = item as? JsonValue.Obj
                        ?: throw InvalidField("properties.references", "Expected a reference object")
                    parseReference(
                        sender = (r["sender"] as? JsonValue.Str)?.value,
                        identifier = (r["identifier"] as? JsonValue.Str)?.value,
                        sent = (r["sent"] as? JsonValue.Str)?.value,
                    )
                }
                else -> throw InvalidField("properties.references", "Expected a reference list")
            }
            val msgType = (props["messageType"] as? JsonValue.Str)?.value
            val areaDesc = optionalText(jsonStrStrict(props, "areaDesc", "properties.areaDesc"), "properties.areaDesc")
            val geocodes = nwsZoneCodes(props["affectedZones"], nwsGeocodes(props["geocode"]))
            val polygons = if (geometry == null) emptyList() else listOf(geometry)
            val areas = if (areaDesc != null || geometry != null || geocodes.isNotEmpty()) {
                listOf(CapArea(areaDesc = areaDesc ?: "", polygons = polygons, circles = emptyList(), geocodes = geocodes))
            } else {
                emptyList()
            }
            val eventVal = props["event"]
            val noEvent = eventVal == null || eventVal is JsonValue.Null
            val info = if (noEvent && msgType in listOf("Cancel", "Ack", "Error")) {
                emptyList()
            } else {
                val catVal = (props["category"] as? JsonValue.Str)?.value
                listOf(
                    normalizeInfo(
                        event = (props["event"] as? JsonValue.Str)?.value,
                        categoryList = listOf(catVal),
                        urgency = (props["urgency"] as? JsonValue.Str)?.value,
                        severity = (props["severity"] as? JsonValue.Str)?.value,
                        certainty = (props["certainty"] as? JsonValue.Str)?.value,
                        areas = areas,
                        language = jsonStrStrict(props, "language", "info.language"),
                        headline = jsonStrStrict(props, "headline", "info.headline"),
                        description = jsonStrStrict(props, "description", "info.description"),
                        instruction = jsonStrStrict(props, "instruction", "info.instruction"),
                        web = jsonStrStrict(props, "web", "info.web"),
                        effective = jsonStrStrict(props, "effective", "info.effective"),
                        onset = jsonStrStrict(props, "onset", "info.onset"),
                        expires = jsonStrStrict(props, "expires", "info.expires"),
                        preserveOfficialText = preserveOfficialText,
                    )
                )
            }
            val idVal = (props["id"] as? JsonValue.Str)?.value ?: (obj["id"] as? JsonValue.Str)?.value
            val scopeVal = if (props["scope"] == null || props["scope"] is JsonValue.Null) {
                "Public"
            } else {
                (props["scope"] as? JsonValue.Str)?.value
            }
            CapParseResult.Ok(
                normalizeAlert(
                    identifier = idVal,
                    sender = (props["sender"] as? JsonValue.Str)?.value,
                    sent = (props["sent"] as? JsonValue.Str)?.value,
                    statusRaw = (props["status"] as? JsonValue.Str)?.value,
                    msgTypeRaw = msgType,
                    scopeRaw = scopeVal,
                    references = references,
                    info = info,
                )
            )
        } catch (t: Throwable) {
            parseFailure(t)
        }
    }

    /** Parses an NWS GeoJSON FeatureCollection, returning one result per feature. */
    fun parseNwsAlertCollection(
        collection: JsonValue,
        options: NwsAlertCollectionParseOptions = NwsAlertCollectionParseOptions(),
    ): List<CapParseResult> {
        return try {
            val obj = collection as? JsonValue.Obj
            val features = if (obj != null && obj.str("type") == "FeatureCollection") obj.arr("features") else null
            if (features == null) {
                throw InvalidField("features", "Expected an NWS GeoJSON FeatureCollection")
            }
            if (options.maxFeatures < 0) {
                throw InvalidField("features", "NWS feature limit must be a nonnegative safe integer")
            }
            if (features.items.size > options.maxFeatures) {
                throw InvalidField("features", "NWS feature count limit exceeded")
            }
            features.items.map { parseNwsAlert(it, options.preserveOfficialText) }
        } catch (t: Throwable) {
            listOf(parseFailure(t))
        }
    }

    /** Drops exact repeats (same ID and same contentHash), keeping the first copy. */
    fun deduplicateAlerts(alerts: List<CapAlert>): List<CapAlert> {
        val seen = HashSet<String>()
        return alerts.filter { seen.add(it.id + "\u0000" + it.contentHash) }
    }

    private fun messageKey(status: String, sender: String, id: String, sentMillis: Long): String =
        status + "\u0000" + sender + "\u0000" + id + "\u0000" + sentMillis

    /**
     * Folds a batch of CAP messages into the set of alerts active at [now].
     *
     * Messages are sorted by send time (then Alert -> Update -> Cancel -> Ack -> Error).
     * Status streams (Actual vs Exercise vs Test) are isolated so a Test Cancel can
     * never cancel an Actual Warning. Info blocks at or past their expiry are dropped.
     */
    fun getActiveAlerts(alerts: List<CapAlert>, now: String): List<CapAlert> {
        val nowMillis = Validation.parseTimestampMillis(now) ?: return emptyList()
        val ordered = deduplicateAlerts(alerts)
            .mapNotNull { alert ->
                val sentMs = Validation.parseTimestampMillis(alert.sent) ?: return@mapNotNull null
                if (sentMs <= nowMillis) alert to sentMs else null
            }
            .sortedWith(compareBy<Pair<CapAlert, Long>>({ it.second }, { messageOrder[it.first.msgType] ?: 99 }))

        val active = LinkedHashMap<String, CapAlert>()
        val superseded = HashSet<String>()
        for ((alert, sentMs) in ordered) {
            if (alert.msgType == "Update" || alert.msgType == "Cancel") {
                for (ref in alert.references) {
                    val refMs = Validation.parseTimestampMillis(ref.sent) ?: continue
                    val key = messageKey(alert.status, ref.sender, ref.identifier, refMs)
                    superseded.add(key)
                    active.remove(key)
                }
            }
            if (alert.msgType != "Alert" && alert.msgType != "Update") continue
            val key = messageKey(alert.status, alert.sender, alert.id, sentMs)
            if (key !in superseded) {
                active[key] = alert
            }
        }

        val result = mutableListOf<CapAlert>()
        for (alert in active.values) {
            val validInfo = alert.info.filter { entry ->
                val exp = entry.expires ?: return@filter true
                val expMs = Validation.parseTimestampMillis(exp) ?: return@filter false
                expMs > nowMillis
            }
            if (validInfo.size == alert.info.size) {
                result.add(alert)
            } else if (validInfo.isNotEmpty()) {
                result.add(alert.copy(info = validInfo))
            }
        }
        return result
    }
}
