/*
 * Copyright 2026 RidgetopWalker LLC
 * Licensed under the Apache License, Version 2.0.
 */
package com.ridgetopwalker.evacup.core.rules

import com.ridgetopwalker.evacup.core.CapAlert
import com.ridgetopwalker.evacup.core.EvacuationDecision
import com.ridgetopwalker.evacup.core.RuleAlertConditions
import com.ridgetopwalker.evacup.core.RuleConditions
import com.ridgetopwalker.evacup.core.RuleDecisionTemplate
import com.ridgetopwalker.evacup.core.RuleFreshnessConditions
import com.ridgetopwalker.evacup.core.RuleRow
import com.ridgetopwalker.evacup.core.RulesTable
import com.ridgetopwalker.evacup.core.Situation
import com.ridgetopwalker.evacup.core.ZoneStatus
import com.ridgetopwalker.evacup.core.json.Json
import com.ridgetopwalker.evacup.core.json.JsonValue

/**
 * Stay-or-go evacuation rules engine.
 *
 * Loads the shared rules.v1.json decision table and evaluates rows in order;
 * the FIRST matching row wins, so row order encodes safety priority (official
 * evacuation orders first, then stale-data fallbacks, then hazard-specific rows).
 */
object RulesEngine {
    val rulesV1: RulesTable by lazy { loadBundledRulesV1() }

    fun loadBundledRulesV1(): RulesTable {
        val stream = RulesEngine::class.java.classLoader.getResourceAsStream("rules.v1.json")
            ?: throw IllegalStateException("Bundled rules.v1.json resource is missing")
        val text = stream.bufferedReader(Charsets.UTF_8).use { it.readText() }
        return parseRulesTable(Json.parse(text))
    }

    fun parseRulesTable(value: JsonValue): RulesTable {
        val obj = value as JsonValue.Obj
        val version = obj.num("version")?.toInt() ?: throw IllegalArgumentException("Missing rules version")
        val rows = (obj.arr("rows") ?: throw IllegalArgumentException("Missing rules rows")).items.map { item ->
            val r = item as JsonValue.Obj
            val c = r.obj("conditions") ?: throw IllegalArgumentException("Missing conditions")
            val d = r.obj("decision") ?: throw IllegalArgumentException("Missing decision")
            val df = c.obj("dataFreshness")
            val al = c.obj("alert")
            RuleRow(
                id = r.str("id")!!,
                citationId = r.str("citationId")!!,
                citationIds = r.arr("citationIds")?.items?.map { (it as JsonValue.Str).value },
                conditions = RuleConditions(
                    hazard = c.str("hazard"),
                    zoneStatus = c.str("zoneStatus")?.let { ZoneStatus.fromWire(it) },
                    officialOrderPresent = c.bool("officialOrderPresent"),
                    feltStrongShaking = c.bool("feltStrongShaking"),
                    maxMinutesSinceFeltShaking = c.num("maxMinutesSinceFeltShaking"),
                    dataFreshness = df?.let {
                        RuleFreshnessConditions(alerts = it.str("alerts"), pack = it.str("pack"))
                    },
                    dataUnavailable = c.bool("dataUnavailable"),
                    mode = c.str("mode"),
                    tsunamiSource = c.str("tsunamiSource"),
                    hasTimeWindow = c.bool("hasTimeWindow"),
                    lowLying = c.bool("lowLying"),
                    alert = al?.let {
                        RuleAlertConditions(
                            event = it.str("event"),
                            urgency = it.str("urgency"),
                            severity = it.str("severity"),
                            certainty = it.str("certainty"),
                        )
                    },
                ),
                decision = RuleDecisionTemplate(
                    action = d.str("action")!!,
                    mode = if (d["mode"] is JsonValue.Null) null else d.str("mode"),
                    reasons = d.arr("reasons")!!.items.map { (it as JsonValue.Str).value },
                    firstActions = d.arr("firstActions")?.items?.map { (it as JsonValue.Str).value },
                ),
            )
        }
        return RulesTable(version = version, rows = rows)
    }

    /**
     * Live mode uses only real ("Actual", isLive) Alert/Update messages.
     * Simulation mode uses only Exercise or Test Alert/Update messages so a
     * drill can never be mistaken for a real alert and vice versa.
     */
    private fun eligible(alert: CapAlert, mode: String): Boolean {
        if (alert.msgType != "Alert" && alert.msgType != "Update") return false
        if (mode == "simulation") return alert.status == "Exercise" || alert.status == "Test"
        return alert.isLive && alert.status == "Actual"
    }

    private fun matchesAlert(cond: RuleAlertConditions, situation: Situation): Boolean {
        return situation.alerts.any { alert ->
            eligible(alert, situation.mode) && alert.info.any { info ->
                (cond.event == null || cond.event.trim().equals(info.event.trim(), ignoreCase = true))
                    && (cond.urgency == null || cond.urgency == info.urgency)
                    && (cond.severity == null || cond.severity == info.severity)
                    && (cond.certainty == null || cond.certainty == info.certainty)
            }
        }
    }

    private fun matches(cond: RuleConditions, situation: Situation, hasTimeWindow: Boolean): Boolean {
        val unavailable = situation.dataFreshness.alerts != "fresh" || situation.dataFreshness.pack != "fresh"
        val minutes = situation.minutesSinceFeltShaking
        return (cond.hazard == null || cond.hazard == situation.hazard)
            && (cond.zoneStatus == null || cond.zoneStatus == situation.zoneStatus)
            && (cond.officialOrderPresent == null || cond.officialOrderPresent == situation.officialOrderPresent)
            && (cond.feltStrongShaking == null || cond.feltStrongShaking == situation.feltStrongShaking)
            && (cond.maxMinutesSinceFeltShaking == null
                || (minutes != null && minutes >= 0.0 && minutes <= cond.maxMinutesSinceFeltShaking))
            && (cond.dataFreshness?.alerts == null || cond.dataFreshness.alerts == situation.dataFreshness.alerts)
            && (cond.dataFreshness?.pack == null || cond.dataFreshness.pack == situation.dataFreshness.pack)
            && (cond.dataUnavailable == null || cond.dataUnavailable == unavailable)
            && (cond.mode == null || cond.mode == situation.mode)
            && (cond.tsunamiSource == null || cond.tsunamiSource == (situation.tsunamiSource ?: "unknown"))
            && (cond.hasTimeWindow == null || cond.hasTimeWindow == hasTimeWindow)
            && (cond.alert == null || matchesAlert(cond.alert, situation))
    }

    private fun formatMinutes(minutes: Double): String {
        val asLong = minutes.toLong()
        return if (asLong.toDouble() == minutes) asLong.toString() else minutes.toString()
    }

    fun evaluateRules(table: RulesTable, situation: Situation): EvacuationDecision {
        val minutes = situation.timeWindowMinutes
        val hasTimeWindow = minutes != null && minutes.isFinite() && minutes > 0.0
        var floodAssessment: FloodAssessment.Assessment? = null

        val matched = table.rows.firstOrNull { row ->
            // Tornadoes are shelter-in-place: never select a driving row.
            (situation.hazard != "tornado" || row.decision.mode != "drive")
                && matches(row.conditions, situation, hasTimeWindow)
                && (row.conditions.lowLying == null || run {
                    val a = floodAssessment ?: FloodAssessment.assessLowLying(situation).also { floodAssessment = it }
                    a.lowLying == row.conditions.lowLying
                })
        }

        if (matched == null) {
            return EvacuationDecision(
                action = "NO_DATA",
                mode = null,
                reasons = listOf("Follow official instructions."),
                citationIds = emptyList(),
                matchedRuleId = null,
            )
        }

        val d = matched.decision
        val evacuate = d.action == "GO" || d.action == "GO_NOW"
        val forwardTimeWindow = evacuate && matched.conditions.hasTimeWindow == true && hasTimeWindow
        val minuteStr = if (forwardTimeWindow) formatMinutes(minutes!!) else null

        val finalFirstActions = if (forwardTimeWindow && d.firstActions != null) {
            d.firstActions.map { it.replace("{timeWindowMinutes}", minuteStr!!) }
        } else {
            d.firstActions
        }

        val finalReasons = if (matched.conditions.lowLying != null && floodAssessment != null) {
            d.reasons + floodAssessment!!.reason
        } else {
            d.reasons
        }

        val citations = LinkedHashSet<String>()
        citations.add(matched.citationId)
        matched.citationIds?.let { citations.addAll(it) }

        return EvacuationDecision(
            action = d.action,
            mode = d.mode,
            reasons = finalReasons,
            firstActions = finalFirstActions,
            timeWindowMinutes = if (forwardTimeWindow) minutes else null,
            avoidWater = if (evacuate && situation.hazard == "flood") true else null,
            citationIds = citations.toList(),
            matchedRuleId = matched.id,
        )
    }
}
