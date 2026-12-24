import XCTest
import EvacUpCore

final class DistanceFormattingAndPrefsTests: XCTestCase {
    func testDistances() {
        // Thresholds use the unrounded measurement, even when the label rounds up.
        for (meters, label) in [(0.1, "10 ft"), (91.44, "300 ft"), (304.7, "1000 ft"), (304.8, "0.2 mi"),
                                (1609.344, "1 mi"), (2400, "1.5 mi"), (17000, "11 mi")] {
            XCTAssertEqual(formatDistance(meters: meters, units: .imperial), label)
        }
        for (meters, label) in [(0.0, ""), (0.1, "1 m"), (-1, ""), (Double.infinity, ""), (Double.nan, ""), (98.5, "99 m"), (100, "100 m"),
                                (105, "110 m"), (999, "1000 m"), (1000, "1.0 km"), (1250, "1.3 km"),
                                (9999, "10.0 km"), (10000, "10 km"), (10500, "11 km")] {
            XCTAssertEqual(formatDistance(meters: meters, units: .metric), label)
        }
    }

    func testCompass() {
        let origin = LngLat(0, 0)
        XCTAssertEqual(directionWord(from: origin, to: LngLat(.nan, 0)), "")
        XCTAssertEqual(directionWord(from: LngLat(0, .infinity), to: origin), "")
        let winds = ["north", "northeast", "east", "southeast", "south", "southwest", "west", "northwest"]
        for (index, wind) in winds.enumerated() {
            let angle = Double(index) * .pi / 4
            XCTAssertEqual(directionWord(from: origin, to: LngLat(sin(angle), cos(angle))), wind)
        }
        XCTAssertEqual(straightLineMeters(from: origin, to: LngLat(1, 0)), 111195, accuracy: 1)
        XCTAssertEqual(distanceDirectionText(from: nil, to: origin, units: .metric), "")
        XCTAssertEqual(distanceDirectionText(from: origin, to: LngLat(0.001, 0), units: .metric), "110 m east")
    }

    func testArrivalExpiryAndWarningChanges() throws {
        let suite = UUID().uuidString
        let store = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { store.removePersistentDomain(forName: suite) }
        let prefs = UiPrefs(store: store)
        let start = Date(timeIntervalSince1970: 1_700_000_000)
        let expiry = start.addingTimeInterval(6 * 3600)
        prefs.arrival = ArrivalRecord(pointId: "1", pointName: "Hill", inHazardZone: false,
                                      alertId: nil, arrivedAt: start)
        XCTAssertNotNil(prefs.visibleArrival(alertID: nil, stale: false, now: expiry.addingTimeInterval(-1)))
        XCTAssertNil(prefs.visibleArrival(alertID: "new", stale: true, now: start))
        XCTAssertNil(prefs.visibleArrival(alertID: nil, stale: true, now: expiry))
        XCTAssertNil(UiPrefs(store: store).arrival)

        // An acknowledgement saved before timestamps were added must still work.
        let legacy = #"{"pointId":"1","pointName":"Hill","inHazardZone":false,"alertId":"old"}"#
        store.set(Data(legacy.utf8), forKey: "arrival")
        let restored = UiPrefs(store: store)
        XCTAssertNotNil(restored.visibleArrival(alertID: "old", stale: false))
        XCTAssertNotNil(restored.visibleArrival(alertID: nil, stale: true))
        XCTAssertNil(restored.visibleArrival(alertID: nil, stale: false))
        XCTAssertNil(restored.visibleArrival(alertID: "new", stale: true))
    }

    func testRegionsAndPreferences() throws {
        for code in ["us", "LR", "MM", "GB"] {
            XCTAssertEqual(resolveUnits(preference: .automatic, regionCode: code), .imperial)
        }
        XCTAssertEqual(resolveUnits(preference: .automatic, regionCode: "CA"), .metric)
        XCTAssertEqual(resolveUnits(preference: .imperial, regionCode: "CA"), .imperial)
        XCTAssertEqual(resolveUnits(preference: .metric, regionCode: "US"), .metric)
        let suite = UUID().uuidString
        let store = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { store.removePersistentDomain(forName: suite) }
        let prefs = UiPrefs(store: store)
        XCTAssertEqual(prefs.unitsPreference, .automatic)
        XCTAssertFalse(prefs.dangerZoneShown)
        XCTAssertFalse(prefs.areaChosenByUser)
        XCTAssertTrue(prefs.topoShown)
        XCTAssertTrue(prefs.autoDownloadOnAlert)
        XCTAssertNil(prefs.arrival)
        prefs.arrival = ArrivalRecord(pointId: "1", pointName: "Hill", inHazardZone: false, alertId: nil)
        prefs.topoShown = false
        prefs.autoDownloadOnAlert = false
        prefs.areaChosenByUser = true
        prefs.dangerZoneShown = true
        prefs.unitsPreference = .metric
        let restored = UiPrefs(store: store)
        XCTAssertEqual(restored.arrival, prefs.arrival)
        XCTAssertTrue(restored.areaChosenByUser)
        XCTAssertFalse(restored.autoDownloadOnAlert)
        XCTAssertFalse(restored.topoShown)
        XCTAssertTrue(restored.dangerZoneShown)
        XCTAssertEqual(restored.unitsPreference, .metric)
        restored.arrival = nil
        XCTAssertNil(UiPrefs(store: store).arrival)
    }
}
