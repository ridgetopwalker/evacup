// Copyright 2026 RidgetopWalker LLC. Licensed under the Apache License, Version 2.0.
//
// Official NWS alert fetcher and 30-day local alert history store.
//
// Privacy rule: Alert requests ONLY name the selected area's two-letter state code
// (e.g. `https://api.weather.gov/alerts?area=WA`). User GPS coordinates are NEVER
// included in any network request. Filtering to the area's UGC zone codes happens on-device.

import Foundation
import EvacUpCore

public struct StoredAlertRecord: Equatable, Identifiable, Sendable, Codable {
    public let id: String
    public let alert: CapAlert
    public let fetchedAt: Date
    public let areaId: String

    public var eventName: String {
        alert.info.first?.event ?? "Official Alert"
    }

    public var headline: String {
        alert.info.first?.headline ?? alert.info.first?.description ?? eventName
    }
}

public actor AlertsService {
    private let historyURL: URL
    private var history: [StoredAlertRecord] = []
    /// Retain 30 days of official alert history locally for review and search.
    private static let retentionSeconds: TimeInterval = 30 * 24 * 60 * 60

    public init() {
        let appSupport = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first!
        let dir = appSupport.appendingPathComponent("EvacUp", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        self.historyURL = dir.appendingPathComponent("alerts-history-30d.json")
        if let data = try? Data(contentsOf: historyURL),
           let decoded = try? JSONDecoder().decode([StoredAlertRecord].self, from: data) {
            self.history = decoded
        }
    }

    /// Fetches official NWS GeoJSON alerts for the area's state(s), filters on-device to the
    /// area's UGC zones, updates the 30-day history, and returns currently active alerts.
    public func refreshAlerts(for area: AreaIndexEntry, now: Date = Date()) async throws -> (active: [CapAlert], history: [StoredAlertRecord]) {
        let zoneSet = Set(area.alerts.alertZones)
        var fetchedAlerts: [CapAlert] = []

        // A failed feed must never produce a fresh "No active official alert" status.
        guard !area.alerts.nwsAreas.isEmpty else { throw URLError(.badServerResponse) }
        for stateCode in area.alerts.nwsAreas {
            guard var components = URLComponents(string: "https://api.weather.gov/alerts") else { continue }
            components.queryItems = [URLQueryItem(name: "area", value: stateCode)]
            guard let url = components.url else { continue }

            var request = URLRequest(url: url)
            request.setValue("application/geo+json", forHTTPHeaderField: "Accept")
            // NWS API requires a descriptive User-Agent header.
            request.setValue("EvacUp-iOS/1.0 (dev@ridgetopwalker.com)", forHTTPHeaderField: "User-Agent")
            request.timeoutInterval = 15

            let (data, response) = try await URLSession.shared.data(for: request)
            guard let http = response as? HTTPURLResponse, (200...299).contains(http.statusCode) else { throw URLError(.badServerResponse) }

            let parsedResults = CapParser.parseNwsAlertCollection(data, preserveOfficialText: true)
            for result in parsedResults {
                guard case .ok(let alert) = result else { continue }
                // Match alerts covering any of this area's UGC forecast/county codes.
                let alertUgcs = Set(alert.info.flatMap { $0.areas.flatMap { $0.geocodes.filter { $0.valueName == "UGC" }.map(\.value) } })
                if zoneSet.isEmpty || !zoneSet.isDisjoint(with: alertUgcs) {
                    fetchedAlerts.append(alert)
                }
            }
        }

        // Merge into 30-day history, pruning entries older than 30 days.
        let cutoff = now.addingTimeInterval(-Self.retentionSeconds)
        var byKey: [String: StoredAlertRecord] = [:]
        for record in history where record.fetchedAt >= cutoff {
            byKey["\(record.alert.id):\(record.alert.contentHash)"] = record
        }
        for alert in fetchedAlerts {
            let key = "\(alert.id):\(alert.contentHash)"
            byKey[key] = StoredAlertRecord(id: key, alert: alert, fetchedAt: now, areaId: area.areaId)
        }
        history = byKey.values.sorted { $0.alert.sent > $1.alert.sent }
        if let encoded = try? JSONEncoder().encode(history) {
            try? encoded.write(to: historyURL, options: .atomic)
        }

        let isoFormatter = ISO8601DateFormatter()
        isoFormatter.formatOptions = [.withInternetDateTime]
        let nowIso = isoFormatter.string(from: now)

        let areaAlerts = history.filter { $0.areaId == area.areaId }.map(\.alert)
        let active = CapParser.getActiveAlerts(areaAlerts, now: nowIso)
        return (active, history)
    }

    public func loadHistory() -> [StoredAlertRecord] {
        let cutoff = Date().addingTimeInterval(-Self.retentionSeconds)
        return history.filter { $0.fetchedAt >= cutoff }
    }
}
