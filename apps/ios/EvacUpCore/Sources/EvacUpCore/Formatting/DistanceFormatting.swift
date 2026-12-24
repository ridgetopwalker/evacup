import Foundation
import Observation

public enum UnitsPreference: String, Codable, CaseIterable, Sendable { case automatic, imperial, metric }
public enum DistanceUnits: Sendable, Equatable { case imperial, metric }

public func resolveUnits(preference: UnitsPreference, regionCode: String?) -> DistanceUnits {
    switch preference {
    case .imperial: return .imperial
    case .metric: return .metric
    case .automatic: return ["US", "LR", "MM", "GB"].contains(regionCode?.uppercased() ?? "") ? .imperial : .metric
    }
}

public func formatDistance(meters: Double, units: DistanceUnits) -> String {
    guard meters.isFinite, meters > 0 else { return "" }
    // Choose the unit before rounding, so 999 metres can display as 1000 m.
    let feet = meters * 3.28084
    if units == .imperial && feet < 1000 {
        return "\(max(10, Int((feet / 10).rounded()) * 10)) ft"
    }
    if units == .metric && meters < 1000 {
        let increment = meters < 100 ? 1 : 10
        return "\(max(1, Int((meters / Double(increment)).rounded()) * increment)) m"
    }
    let value = meters / (units == .metric ? 1000 : 1609.344)
    let suffix = units == .metric ? " km" : " mi"
    if value >= 10 { return String(format: "%.0f", value.rounded()) + suffix }
    let rounded = (value * 10).rounded() / 10
    // Android keeps the trailing decimal for kilometres only.
    return (units == .imperial && rounded == rounded.rounded() ? String(Int(rounded)) : String(rounded)) + suffix
}

public func straightLineMeters(from: LngLat, to: LngLat) -> Double {
    GeoMath.haversineDistance(from, to)
}

public func directionWord(from: LngLat, to: LngLat) -> String {
    let a = from.lat * Double.pi / 180
    let b = to.lat * Double.pi / 180
    let delta = (to.lng - from.lng) * Double.pi / 180
    let bearing = atan2(sin(delta) * cos(b), cos(a) * sin(b) - sin(a) * cos(b) * cos(delta))
    guard bearing.isFinite else { return "" }
    let winds = ["north", "northeast", "east", "southeast", "south", "southwest", "west", "northwest"]
    return winds[Int((bearing * 4 / .pi + 8).rounded()) % 8]
}

public func distanceDirectionText(from: LngLat?, to: LngLat?, units: DistanceUnits) -> String {
    guard let from, let to else { return "" }
    return formatDistance(meters: max(1, straightLineMeters(from: from, to: to)), units: units)
        + " " + directionWord(from: from, to: to)
}

public struct ArrivalRecord: Codable, Equatable, Sendable {
    public let pointId: String
    public let pointName: String
    public let inHazardZone: Bool
    public let alertId: String?
    public let arrivedAt: Date

    public var expiresAt: Date? {
        alertId == nil ? arrivedAt.addingTimeInterval(6 * 3600) : nil
    }

    public init(pointId: String, pointName: String, inHazardZone: Bool, alertId: String?, arrivedAt: Date = Date()) {
        self.pointId = pointId
        self.pointName = pointName
        self.inHazardZone = inHazardZone
        self.alertId = alertId
        self.arrivedAt = arrivedAt
    }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        pointId = try values.decode(String.self, forKey: .pointId)
        pointName = try values.decode(String.self, forKey: .pointName)
        inHazardZone = try values.decode(Bool.self, forKey: .inHazardZone)
        alertId = try values.decodeIfPresent(String.self, forKey: .alertId)
        // Older records have no timestamp. Only unalerted arrivals need one.
        arrivedAt = try values.decodeIfPresent(Date.self, forKey: .arrivedAt) ?? .distantPast
    }
}

public enum UiPrefsDefaults {
    public static let unitsPreference = UnitsPreference.automatic
    public static let dangerZoneShown = false
    public static let topoShown = true
    public static let autoDownloadOnAlert = true
    public static let areaChosenByUser = false
}

@Observable public final class UiPrefs {
    private let store: UserDefaults
    public var unitsPreference: UnitsPreference { didSet { store.set(unitsPreference.rawValue, forKey: "unitsPreference") } }
    public var dangerZoneShown: Bool { didSet { store.set(dangerZoneShown, forKey: "dangerZoneShown") } }
    public var topoShown: Bool { didSet { store.set(topoShown, forKey: "topoShown") } }
    public var autoDownloadOnAlert: Bool { didSet { store.set(autoDownloadOnAlert, forKey: "autoDownloadOnAlert") } }
    public var areaChosenByUser: Bool { didSet { store.set(areaChosenByUser, forKey: "areaChosenByUser") } }
    public var arrival: ArrivalRecord? {
        didSet {
            // Save the point and alert together so they cannot get out of sync.
            store.set(arrival.flatMap { try? JSONEncoder().encode($0) }, forKey: "arrival")
        }
    }

    public func visibleArrival(alertID: String?, stale: Bool, now: Date = Date()) -> ArrivalRecord? {
        guard let record = arrival else { return nil }
        if let acknowledged = record.alertId {
            // A previous acknowledgement must never hide a new warning.
            return acknowledged == alertID || (stale && alertID == nil) ? record : nil
        }
        if let expiry = record.expiresAt, now >= expiry {
            arrival = nil
            return nil
        }
        return alertID == nil ? record : nil
    }

    public init(store: UserDefaults = .standard) {
        self.store = store
        unitsPreference = UnitsPreference(rawValue: store.string(forKey: "unitsPreference") ?? "") ?? UiPrefsDefaults.unitsPreference
        dangerZoneShown = store.object(forKey: "dangerZoneShown") as? Bool ?? UiPrefsDefaults.dangerZoneShown
        topoShown = store.object(forKey: "topoShown") as? Bool ?? UiPrefsDefaults.topoShown
        autoDownloadOnAlert = store.object(forKey: "autoDownloadOnAlert") as? Bool ?? UiPrefsDefaults.autoDownloadOnAlert
        areaChosenByUser = store.object(forKey: "areaChosenByUser") as? Bool ?? UiPrefsDefaults.areaChosenByUser
        arrival = store.data(forKey: "arrival").flatMap { try? JSONDecoder().decode(ArrivalRecord.self, from: $0) }
    }
}
