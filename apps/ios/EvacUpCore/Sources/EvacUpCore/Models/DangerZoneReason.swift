// Copyright 2026 RidgetopWalker LLC. Licensed under the Apache License, Version 2.0.

public enum DangerZoneReason: String, CaseIterable, Codable, Equatable, Hashable, Sendable {
    case evacuationStructure = "evacuation-structure"
    case evacuationBerms = "evacuation-berms"
    case mapIncorrect = "map-incorrect"

    public var label: String {
        switch self {
        case .evacuationStructure: return "Evacuation Structure"
        case .evacuationBerms: return "Evacuation Berms"
        case .mapIncorrect: return "Map Is Incorrect"
        }
    }

    public static let placeholder = "Select a reason…"

    public static func fromStorage(_ value: String?) -> DangerZoneReason? {
        value.flatMap(Self.init(rawValue:))
    }

    public static func displayText(_ reason: DangerZoneReason?) -> String {
        reason.map { "Reason: " + $0.label } ?? ""
    }
}
