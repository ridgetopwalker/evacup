// Copyright 2026 RidgetopWalker LLC. Licensed under the Apache License, Version 2.0.
//
// Stay-or-go evacuation rules engine.
//
// Loads the shared ordered rules table (rules.v1.json) and evaluates a Situation
// into one Decision: GO_NOW, GO, STAY, or NO_DATA, along with plain-English reasons,
// first actions, travel mode, and official guidance citations.
//
// The FIRST row whose conditions all match wins, so row order encodes safety priority
// (official orders first, then stale-data fallbacks, then hazard-specific rows).

import Foundation

public struct AlertCondition: Equatable, Sendable, Codable {
    public let event: String?
    public let urgency: CapUrgency?
    public let severity: CapSeverity?
    public let certainty: CapCertainty?
}

public struct FreshnessCondition: Equatable, Sendable, Codable {
    public let alerts: Freshness?
    public let pack: Freshness?
}

public struct RuleConditions: Equatable, Sendable, Codable {
    public let hazard: HazardType?
    public let zoneStatus: ZoneStatus?
    public let officialOrderPresent: Bool?
    public let feltStrongShaking: Bool?
    public let maxMinutesSinceFeltShaking: Double?
    public let dataFreshness: FreshnessCondition?
    public let dataUnavailable: Bool?
    public let mode: SituationMode?
    public let tsunamiSource: TsunamiSource?
    public let hasTimeWindow: Bool?
    public let lowLying: Bool?
    public let alert: AlertCondition?
}

public struct RuleDecisionTemplate: Equatable, Sendable, Codable {
    public let action: DecisionAction
    public let mode: DecisionMode?
    public let reasons: [String]
    public let firstActions: [String]?
}

public struct RuleRow: Equatable, Sendable, Codable {
    public let id: String
    public let citationId: String
    public let citationIds: [String]?
    public let conditions: RuleConditions
    public let decision: RuleDecisionTemplate
}

public struct RulesTable: Equatable, Sendable, Codable {
    public let version: Int
    public let rows: [RuleRow]
}

public enum RulesEngine {
    /// Bundled v1 rules table loaded directly from Resources/rules.v1.json.
    public static let rulesV1: RulesTable = {
        guard let url = Bundle.module.url(forResource: "rules.v1", withExtension: "json", subdirectory: "Resources")
                ?? Bundle.module.url(forResource: "rules.v1", withExtension: "json"),
              let data = try? Data(contentsOf: url),
              let table = try? JSONDecoder().decode(RulesTable.self, from: data) else {
            fatalError("EvacUpCore: missing or invalid bundled rules.v1.json")
        }
        return table
    }()

    /// Live mode accepts only Actual live alerts; simulation mode accepts only Exercise/Test alerts.
    /// Cancels and acknowledgements never drive an evacuation decision.
    private static func isEligible(_ alert: CapAlert, mode: SituationMode?) -> Bool {
        guard alert.msgType == .alert || alert.msgType == .update else { return false }
        if mode == .simulation {
            return alert.status == .exercise || alert.status == .test
        }
        return alert.isLive && alert.status == .actual
    }

    private static func matchesAlert(_ condition: AlertCondition, situation: Situation) -> Bool {
        situation.alerts.contains { alert in
            guard isEligible(alert, mode: situation.mode) else { return false }
            return alert.info.contains { info in
                (condition.event == nil
                    || condition.event!.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
                        == info.event.trimmingCharacters(in: .whitespacesAndNewlines).lowercased())
                    && (condition.urgency == nil || condition.urgency == info.urgency)
                    && (condition.severity == nil || condition.severity == info.severity)
                    && (condition.certainty == nil || condition.certainty == info.certainty)
            }
        }
    }

    private static func matches(_ conditions: RuleConditions, situation: Situation, hasTimeWindow: Bool) -> Bool {
        let unavailable = situation.dataFreshness.alerts != .fresh || situation.dataFreshness.pack != .fresh
        let minutesShaking = situation.minutesSinceFeltShaking

        if let h = conditions.hazard, h != situation.hazard { return false }
        if let z = conditions.zoneStatus, z != situation.zoneStatus { return false }
        if let o = conditions.officialOrderPresent, o != situation.officialOrderPresent { return false }
        if let s = conditions.feltStrongShaking, s != situation.feltStrongShaking { return false }
        if let maxMin = conditions.maxMinutesSinceFeltShaking {
            guard let m = minutesShaking, m >= 0, m <= maxMin else { return false }
        }
        if let alertsFresh = conditions.dataFreshness?.alerts, alertsFresh != situation.dataFreshness.alerts { return false }
        if let packFresh = conditions.dataFreshness?.pack, packFresh != situation.dataFreshness.pack { return false }
        if let u = conditions.dataUnavailable, u != unavailable { return false }
        if let mode = conditions.mode, mode != (situation.mode ?? .live) { return false }
        if let ts = conditions.tsunamiSource, ts != (situation.tsunamiSource ?? .unknown) { return false }
        if let htw = conditions.hasTimeWindow, htw != hasTimeWindow { return false }
        if let alertCond = conditions.alert, !matchesAlert(alertCond, situation: situation) { return false }
        return true
    }

    /// Evaluates `situation` against `table` (defaults to bundled `rulesV1`).
    /// - Tornadoes never accept a driving rule (shelter in place, never drive).
    /// - Flood low-lying assessment runs lazily only when a row asks for `lowLying`.
    /// - Flood evacuations automatically set `avoidWater = true` for the router.
    public static func evaluate(table: RulesTable = rulesV1, situation: Situation) -> Decision {
        let minutes = situation.timeWindowMinutes
        let hasTimeWindow = (minutes != nil && minutes!.isFinite && minutes! > 0)
        var floodAssessment: FloodAssessmentResult?

        let matched = table.rows.first { row in
            if situation.hazard == .tornado && row.decision.mode == .drive { return false }
            guard matches(row.conditions, situation: situation, hasTimeWindow: hasTimeWindow) else { return false }
            if let expectedLowLying = row.conditions.lowLying {
                let assessed = floodAssessment ?? FloodAssessment.assessLowLying(situation)
                floodAssessment = assessed
                return assessed.lowLying == expectedLowLying
            }
            return true
        }

        guard let row = matched else {
            return Decision(
                action: .noData,
                mode: nil,
                reasons: ["Follow official instructions."],
                firstActions: nil,
                timeWindowMinutes: nil,
                avoidWater: nil,
                citationIds: [],
                matchedRuleId: nil
            )
        }

        let decision = row.decision
        let evacuate = (decision.action == .go || decision.action == .goNow)
        let forwardTimeWindow = evacuate && row.conditions.hasTimeWindow == true && hasTimeWindow

        var reasons = decision.reasons
        if row.conditions.lowLying != nil, let floodAssessment {
            reasons.append(floodAssessment.reason)
        }

        var firstActions = decision.firstActions
        if forwardTimeWindow, let minutes {
            // Format whole numbers cleanly (e.g., 90 -> "90") to match JS String(minutes).
            let formatted = minutes.truncatingRemainder(dividingBy: 1) == 0
                ? String(Int64(minutes))
                : String(minutes)
            firstActions = firstActions?.map { $0.replacingOccurrences(of: "{timeWindowMinutes}", with: formatted) }
        }

        // Preserve insertion order while deduplicating citation IDs.
        var citations: [String] = []
        var seenCitations: Set<String> = []
        for cid in [row.citationId] + (row.citationIds ?? []) {
            if seenCitations.insert(cid).inserted {
                citations.append(cid)
            }
        }

        return Decision(
            action: decision.action,
            mode: decision.mode,
            reasons: reasons,
            firstActions: firstActions,
            timeWindowMinutes: forwardTimeWindow ? minutes : nil,
            avoidWater: (evacuate && situation.hazard == .flood) ? true : nil,
            citationIds: citations,
            matchedRuleId: row.id
        )
    }
}
