// Copyright 2026 RidgetopWalker LLC. Licensed under the Apache License, Version 2.0.
//
// Persistent local store for user-saved custom evacuation points.
//
// Automatic routing includes border points and excludes points deep inside the live hazard.

import Foundation
import EvacUpCore

public struct DangerZoneStatus: Equatable, Sendable {
    public let insideHazardZone: Bool
    public let inLocalZone: Bool
    public let inDistantZone: Bool
    public let inUnspecifiedZone: Bool

    public var warningSummary: String {
        if inLocalZone && inDistantZone {
            return "Inside both the local (Cascadia) and distant tsunami hazard zones."
        } else if inLocalZone {
            return "Inside the local tsunami hazard zone."
        } else if inDistantZone {
            return "Inside the distant tsunami hazard zone."
        } else if inUnspecifiedZone {
            return "Inside a mapped tsunami hazard zone."
        }
        return "Outside mapped tsunami hazard zones."
    }
}

public struct CustomEvacPoint: Equatable, Identifiable, Sendable, Codable {
    public let id: String
    public let areaId: String
    public let name: String
    public let note: String
    public let coordinates: LngLat
    /// Saved hazard flag. Map display copies reflect the current pack instead.
    public internal(set) var inHazardZone: Bool
    public let createdAt: Date
    public let dangerZoneReason: DangerZoneReason?

    public func asSafePoint() -> SafePoint {
        SafePoint(
            id: "custom-\(id)",
            name: name,
            kind: .custom,
            coordinates: coordinates,
            nodeId: nil,
            sourceId: nil
        )
    }
}

extension CustomEvacPoint {
    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        id = try values.decode(String.self, forKey: .id)
        areaId = try values.decode(String.self, forKey: .areaId)
        name = try values.decode(String.self, forKey: .name)
        note = try values.decode(String.self, forKey: .note)
        coordinates = try values.decode(LngLat.self, forKey: .coordinates)
        inHazardZone = try values.decode(Bool.self, forKey: .inHazardZone)
        createdAt = try values.decode(Date.self, forKey: .createdAt)
        dangerZoneReason = DangerZoneReason.fromStorage(try values.decodeIfPresent(String.self, forKey: .dangerZoneReason))
    }
}

public enum CustomPointZoneClassifier {
    /// Checks whether `point` lies inside any tsunami hazard polygon in `zoneSet`,
    /// ignoring positive "outsideHazard" polygons.
    public static func classify(_ point: LngLat, zones: ZoneSet?) -> DangerZoneStatus {
        let outside = DangerZoneStatus(insideHazardZone: false, inLocalZone: false, inDistantZone: false, inUnspecifiedZone: false)
        guard let zones else { return outside }
        var local = false
        var distant = false
        var unspecified = false
        for zone in zones.zones where zone.hazard == .tsunami && zone.outsideHazard != true {
            guard GeoMath.pointInPolygon(point, zone.geometry) else { continue }
            switch zone.tsunamiSource {
            case .local: local = true
            case .distant: distant = true
            default: unspecified = true
            }
        }
        if local || distant || unspecified, OfficialPointHazard.isBorderPoint(point, zones: zones) {
            return outside
        }
        return DangerZoneStatus(
            insideHazardZone: local || distant || unspecified,
            inLocalZone: local,
            inDistantZone: distant,
            inUnspecifiedZone: unspecified
        )
    }
}

@MainActor
@Observable
public final class CustomPointsStore {
    public private(set) var points: [CustomEvacPoint] = []
    private let fileURL: URL

    public init() {
        let appSupport = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first!
        let dir = appSupport.appendingPathComponent("EvacUp", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        self.fileURL = dir.appendingPathComponent("custom-points.json")
        if let data = try? Data(contentsOf: fileURL),
           let decoded = try? JSONDecoder().decode([CustomEvacPoint].self, from: data) {
            self.points = decoded
        }
    }

    public func points(for areaId: String) -> [CustomEvacPoint] {
        points.filter { $0.areaId == areaId }
    }

    /// Recheck custom points against the current pack, including points saved before the border rule.
    public func autoRouteTargets(for areaId: String, officialPoints: [SafePoint], zones: ZoneSet?) -> [SafePoint] {
        let safeCustom = points(for: areaId)
            .filter { point in
                !OfficialPointHazard.isDeepInsideDangerZone(point.coordinates, zones: zones)
            }
            .map { $0.asSafePoint() }
        return officialPoints + safeCustom
    }

    public func addPoint(areaId: String, name: String, note: String, coordinates: LngLat, inHazardZone: Bool,
                         dangerZoneReason: DangerZoneReason? = nil) {
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        let entry = CustomEvacPoint(
            id: UUID().uuidString,
            areaId: areaId,
            name: trimmed.isEmpty ? "Custom point" : trimmed,
            note: note.trimmingCharacters(in: .whitespacesAndNewlines),
            coordinates: coordinates,
            inHazardZone: inHazardZone,
            createdAt: Date(),
            dangerZoneReason: inHazardZone ? dangerZoneReason : nil
        )
        points.append(entry)
        persist()
    }

    /// Renames one saved custom point (Sean, Dec 21, 2026: small Edit button on point info).
    /// A blank name is ignored, and names are capped at 80 characters like the web app.
    /// The id, location and hazard status are kept, so routes and the map marker stay the same.
    public func renamePoint(id: String, name: String) {
        let clean = String(name.trimmingCharacters(in: .whitespacesAndNewlines).prefix(80))
        guard !clean.isEmpty, let index = points.firstIndex(where: { $0.id == id }) else { return }
        let old = points[index]
        points[index] = CustomEvacPoint(
            id: old.id,
            areaId: old.areaId,
            name: clean,
            note: old.note,
            coordinates: old.coordinates,
            inHazardZone: old.inHazardZone,
            createdAt: old.createdAt,
            dangerZoneReason: old.dangerZoneReason
        )
        persist()
    }

    public func removePoint(id: String) {
        points.removeAll { $0.id == id }
        persist()
    }

    private func persist() {
        if let data = try? JSONEncoder().encode(points) {
            try? data.write(to: fileURL, options: .atomic)
        }
    }
}
