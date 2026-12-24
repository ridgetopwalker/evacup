// Copyright 2026 RidgetopWalker LLC. Licensed under the Apache License, Version 2.0.
//
// On-device CoreLocation wrapper enforcing EvacUp's strict privacy rules:
// - Area auto-detection requests ONLY reduced/coarse accuracy (~kilometer) and matches
//   against the local v3 AreasIndex on-device.
// - Precise GPS fixes are requested ONLY during active turn-by-turn evacuation navigation
//   and stay strictly in RAM (never logged, stored, or transmitted over the network).

import Foundation
import CoreLocation
import EvacUpCore

@MainActor
@Observable
public final class LocationService: NSObject, CLLocationManagerDelegate {
    public private(set) var authorizationStatus: CLAuthorizationStatus
    /// Coarse position used locally for area detection and zone check.
    public private(set) var coarseLocation: LngLat?
    /// Latest live GPS fix used only during active evacuation navigation.
    public private(set) var liveFix: NavigationFix?
    public private(set) var liveCourseDeg: Double?
    public private(set) var liveSpeedMps: Double?

    private let manager = CLLocationManager()
    private var isNavigating = false

    public override init() {
        self.authorizationStatus = manager.authorizationStatus
        super.init()
        manager.delegate = self
        // Default to reduced accuracy so casual standby/area detection uses minimal battery
        // and aligns with EvacUp's coarse-location privacy design.
        manager.desiredAccuracy = kCLLocationAccuracyKilometer
    }

    /// Requests When-In-Use permission if not yet determined, then fetches one coarse fix.
    public func requestCoarseLocationForAreaDetection() {
        if manager.authorizationStatus == .notDetermined {
            manager.requestWhenInUseAuthorization()
        }
        guard manager.authorizationStatus == .authorizedWhenInUse
                || manager.authorizationStatus == .authorizedAlways else {
            return
        }
        isNavigating = false
        manager.desiredAccuracy = kCLLocationAccuracyKilometer
        manager.requestLocation()
    }

    /// Starts continuous high-accuracy on-device updates for live turn-by-turn evacuation guidance.
    public func startLiveNavigationUpdates() {
        if manager.authorizationStatus == .notDetermined {
            manager.requestWhenInUseAuthorization()
        }
        isNavigating = true
        manager.desiredAccuracy = kCLLocationAccuracyBestForNavigation
        manager.distanceFilter = 3
        manager.startUpdatingLocation()
    }

    /// Stops continuous updates when navigation ends so GPS radio returns to standby.
    public func stopLiveNavigationUpdates() {
        isNavigating = false
        manager.stopUpdatingLocation()
        manager.desiredAccuracy = kCLLocationAccuracyKilometer
    }

    // MARK: - CLLocationManagerDelegate

    nonisolated public func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        let status = manager.authorizationStatus
        Task { @MainActor in
            self.authorizationStatus = status
            if status == .authorizedWhenInUse || status == .authorizedAlways {
                if self.isNavigating {
                    self.startLiveNavigationUpdates()
                } else {
                    self.requestCoarseLocationForAreaDetection()
                }
            }
        }
    }

    nonisolated public func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        guard let latest = locations.last, latest.horizontalAccuracy >= 0 else { return }
        let lngLat = LngLat(lng: latest.coordinate.longitude, lat: latest.coordinate.latitude)
        let fix = NavigationFix(
            lat: latest.coordinate.latitude,
            lon: latest.coordinate.longitude,
            accuracyM: latest.horizontalAccuracy
        )
        let courseDeg: Double? = latest.course >= 0 ? latest.course : nil
        let speedMps: Double? = latest.speed >= 0 ? latest.speed : nil
        Task { @MainActor in
            self.coarseLocation = lngLat
            self.liveCourseDeg = courseDeg
            self.liveSpeedMps = speedMps
            if self.isNavigating {
                self.liveFix = fix
            }
        }
    }

    nonisolated public func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
        // Location errors are non-fatal; the user can always pick their area manually.
    }
}
