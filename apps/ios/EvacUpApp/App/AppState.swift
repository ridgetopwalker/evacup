// Copyright 2026 RidgetopWalker LLC. Licensed under the Apache License, Version 2.0.
//
// Central @MainActor coordinator for the EvacUp iPhone app.
//
// Connects the native Swift EvacUpCore engine (geometry, CAP/NWS alerts, rules,
// verified pack loading, Dijkstra router, RouteProgressTracker) to the SwiftUI views.
// No debug-only state or mock location toggles exist here.

import Foundation
import Observation
import EvacUpCore

public struct ActiveNavigationSession: Equatable {
    public let route: ComputedRoute
    public let destinationName: String
    public let mode: TravelMode
    public var snapshot: RouteProgressSnapshot?
    public var rerouteCount: Int
}

@MainActor
@Observable
public final class AppState {
    public let locationService = LocationService()
    public let customPointsStore = CustomPointsStore()

    private let packStorage: PackStorageService?
    private let alertsService = AlertsService()

    // Area catalog & selected offline pack
    public private(set) var areasIndex: AreasIndex?
    public private(set) var downloadedAreaIds: Set<String> = []
    public private(set) var selectedArea: AreaIndexEntry?
    public private(set) var loadedPack: LoadedOfflinePack? {
        didSet {
            // A replacement download can change the graph even for the same area.
            hazardIndex = HazardIndex(zones: loadedPack?.zones)
            pointHazards.removeAll()
            rebuildTask?.cancel()
            graphBuild?.cancel()
            graphBuild = nil
            routerCache?.build.cancel()
            routerCache = nil
            routeGeneration = UUID()
            suggestedID = nil
        }
    }
    public private(set) var isDownloadingPack = false
    public var statusErrorMessage: String?

    // Official alerts & rules decision
    public private(set) var activeAlerts: [CapAlert] = [] {
        didSet {
            // Cached and refreshed warnings both invalidate an unstarted trip.
            if warning && !showingNavigation { destination = nil }
        }
    }
    public private(set) var alertHistory: [StoredAlertRecord] = []
    public private(set) var lastAlertRefresh: Date?
    public private(set) var isRefreshingAlerts = false

    // Active turn-by-turn navigation
    public private(set) var activeNavSession: ActiveNavigationSession?
    public private(set) var rerouteStatus: RerouteStatus = .idle
    public private(set) var navToast: String?
    public private(set) var previousFixPosition: LngLat?
    public var showingNavigation = false
    let prefs = UiPrefs()
    var tab = MainTab.home
    var stack: [Screen] = []
    var destination: SafePoint?
    var guideDismissed = false
    var directionsList = false
    var placeId = UserDefaults.standard.string(forKey: "selectedPlace") {
        didSet { UserDefaults.standard.set(placeId, forKey: "selectedPlace") }
    }

    // Pre-index polygons once instead of scanning every vertex for each row redraw.
    @ObservationIgnored private var hazardIndex = HazardIndex(zones: nil)
    @ObservationIgnored private var pointHazards: [LngLat: Bool] = [:]
    private var suggestedID: String?
    private var routeGeneration = UUID()
    private(set) var computingRoute = false
    private var rebuildTask: Task<Void, Never>?
    private var graphBuild: Task<EvacuationRouter, Error>?
    private var routerCache: (areaId: String, candidates: [SafePoint], build: Task<EvacuationRouter, Error>)?
    private var activeRouter: EvacuationRouter?
    private var progressTracker: RouteProgressTracker?
    @ObservationIgnored private let rerouteController = RerouteController()

    private static let selectedAreaKey = "evacup.selectedAreaId"

    public init() {
        self.packStorage = try? PackStorageService()
    }

    // MARK: - Startup & Area Auto-Detection

    /// Loads cached/remote v3 area catalog, detects the user's coastal area locally via
    /// reduced-accuracy CoreLocation, and restores any previously downloaded verified pack.
    public func bootstrap() async {
        alertHistory = await alertsService.loadHistory()
        locationService.requestCoarseLocationForAreaDetection()

        guard let packStorage else { return }
        downloadedAreaIds = Set(await packStorage.downloadedAreaIds())

        do {
            let index = try await packStorage.fetchAreasIndex()
            self.areasIndex = index

            // Prefer explicit saved area, else match coarse on-device location locally, else first area.
            if let savedId = UserDefaults.standard.string(forKey: Self.selectedAreaKey),
               let saved = index.areas.first(where: { $0.areaId == savedId }) {
                await selectArea(saved)
            } else if let coarse = locationService.coarseLocation,
                      let match = AreasIndexParser.matchArea(for: coarse, in: index) {
                placeId = match.place?.placeId
                await selectArea(match.area)
            } else if let first = index.areas.first {
                // The fallback town is not a GPS match.
                prefs.areaChosenByUser = true
                await selectArea(first)
            }
        } catch {
            statusErrorMessage = "Offline catalog not yet downloaded. Connect briefly to download your coastal area pack."
        }
    }

    /// Re-runs local-only area detection using the latest coarse CoreLocation fix.
    public func detectAreaLocally() async {
        locationService.requestCoarseLocationForAreaDetection()
        guard let index = areasIndex, let coarse = locationService.coarseLocation,
              let match = AreasIndexParser.matchArea(for: coarse, in: index) else {
            return
        }
        await selectArea(match.area)
    }

    public func selectArea(_ area: AreaIndexEntry) async {
        // Never display another area's alerts or routes during a pack switch.
        if selectedArea?.areaId != area.areaId {
            if selectedArea != nil { prefs.arrival = nil }
            destination = nil
            loadedPack = nil
            activeRouter = nil
            let cached = alertHistory.filter { $0.areaId == area.areaId }.map(\.alert)
            activeAlerts = CapParser.getActiveAlerts(cached, now: ISO8601DateFormatter().string(from: Date())).filter(\.isLive)
            lastAlertRefresh = nil
        }
        selectedArea = area
        UserDefaults.standard.set(area.areaId, forKey: Self.selectedAreaKey)
        statusErrorMessage = nil

        if let packStorage, downloadedAreaIds.contains(area.areaId) {
            do {
                let pack = try await packStorage.loadVerifiedPack(areaId: area.areaId)
                guard selectedArea?.areaId == area.areaId else { return }
                applyLoadedPack(pack)
            } catch {
                guard selectedArea?.areaId == area.areaId else { return }
                statusErrorMessage = "Stored pack failed cryptographic verification. Please re-download."
                loadedPack = nil
                activeRouter = nil
            }
        } else {
            loadedPack = nil
            activeRouter = nil
        }

        await refreshAlerts()
    }

    public func downloadPack(for area: AreaIndexEntry) async {
        guard let packStorage, !isDownloadingPack else { return }
        isDownloadingPack = true
        statusErrorMessage = nil
        defer { isDownloadingPack = false }

        do {
            let pack = try await packStorage.downloadAndVerifyPack(areaId: area.areaId, dir: area.dir, lineage: area.lineage)
            downloadedAreaIds.insert(area.areaId)
            if selectedArea?.areaId == area.areaId {
                applyLoadedPack(pack)
            }
        } catch {
            statusErrorMessage = "Pack download or signature verification failed: \(error.localizedDescription)"
        }
    }

    public func deletePack(areaId: String) async {
        guard let packStorage else { return }
        guard !showingNavigation || selectedArea?.areaId != areaId else { return }
        do { try await packStorage.deletePack(areaId: areaId) }
        catch { statusErrorMessage = "Could not remove this map."; return }
        downloadedAreaIds.remove(areaId)
        if loadedPack?.areaId == areaId {
            destination = nil
            loadedPack = nil
            activeRouter = nil
        }
    }

    private func applyLoadedPack(_ pack: LoadedOfflinePack) {
        self.loadedPack = pack
        rebuildRouter()
    }

    public func rebuildRouter() {
        rebuildTask?.cancel()
        routeGeneration = UUID()
        let generation = routeGeneration
        suggestedID = nil
        guard let pack = loadedPack, let start = origin ?? pack.graph.nodes.first?.coordinates else { return }
        let candidates = points.filter { !hazardous($0) }
        // The task holds its finished router, so GO NOW and Practice can also
        // join an unfinished build instead of checking every road a second time.
        if routerCache == nil {
            let build = Task.detached(priority: .userInitiated) {
                let hazard = pack.zones.zones.first { $0.hazard == .tsunami && $0.outsideHazard != true }?.geometry
                return try EvacuationRouter(graph: pack.graph, safePoints: candidates,
                                            options: RouterOptions(hazardZone: hazard),
                                            checkCancellation: { try Task.checkCancellation() })
            }
            graphBuild = build
            routerCache = (pack.areaId, candidates, build)
        } else if let graphBuild, routerCache?.candidates != candidates {
            if routerCache?.build != graphBuild { routerCache?.build.cancel() }
            let build = Task.detached(priority: .userInitiated) {
                let router = try await graphBuild.value
                try Task.checkCancellation()
                return router.retargeted(to: candidates)
            }
            routerCache = (pack.areaId, candidates, build)
        }
        rebuildTask = Task {
            guard !Task.isCancelled else { return }
            let result = await prepareRoute(candidates: candidates, start: start, mode: .walk,
                                            avoidWater: currentDecision.avoidWater)
            guard !Task.isCancelled, generation == routeGeneration, !showingNavigation else { return }
            suggestedID = result?.1.targetSafePointId
        }
    }

    func prepareRoute(candidates: [SafePoint], start: LngLat, mode: TravelMode,
                      avoidWater: Bool? = nil) async -> (EvacuationRouter, ComputedRoute)? {
        let generation = routeGeneration
        guard let cache = routerCache, cache.areaId == loadedPack?.areaId,
              let router = try? await cache.build.value,
              !Task.isCancelled, generation == routeGeneration else { return nil }
        let result = await Self.search(router: router, targets: cache.candidates == candidates ? nil : candidates,
                                       start: start, mode: mode, avoidWater: avoidWater)
        return generation == routeGeneration ? result : nil
    }

    private nonisolated static func search(router: EvacuationRouter, targets: [SafePoint]?,
                                           start: LngLat, mode: TravelMode, avoidWater: Bool?) async
        -> (EvacuationRouter, ComputedRoute)? {
        let selected = targets.map { router.retargeted(to: $0) } ?? router
        let request = RouteRequest(start: start, mode: mode, avoidWater: avoidWater)
        guard case .ok(let route) = selected.route(request) else { return nil }
        return (selected, route)
    }

    // MARK: - Alerts & Evacuation Decision

    /// Refreshes official NWS alerts strictly by the selected area's state/UGC codes (no GPS sent).
    public func refreshAlerts() async {
        guard let area = selectedArea else { return }
        isRefreshingAlerts = true
        defer { isRefreshingAlerts = false }

        do {
            let result = try await alertsService.refreshAlerts(for: area)
            guard selectedArea?.areaId == area.areaId else { return }
            self.activeAlerts = result.active.filter(\.isLive)
            self.alertHistory = result.history
            self.lastAlertRefresh = Date()
            if prefs.autoDownloadOnAlert, !activeAlerts.isEmpty, loadedPack == nil, !isDownloadingPack {
                await downloadPack(for: area)
            }
        } catch {
            // Expire old warnings even when there is no network response.
            guard selectedArea?.areaId == area.areaId else { return }
            activeAlerts = CapParser.getActiveAlerts(activeAlerts, now: ISO8601DateFormatter().string(from: Date()))
        }
    }

    /// Current zone classification of the user's coarse on-device location against the verified pack.
    public var currentZoneStatus: ZoneStatus {
        guard let pack = loadedPack else { return .unknown }
        return GeoMath.classifyTsunamiZoneLocation(
            point: locationService.coarseLocation,
            zoneSet: pack.zones,
            nearDistanceM: 100
        )
    }

    /// Evaluates the shared EvacUpCore rules table (rules.v1.json) for the current situation.
    public var currentDecision: Decision {
        let alertsFresh: Freshness
        if let last = lastAlertRefresh {
            alertsFresh = Date().timeIntervalSince(last) <= 600 ? .fresh : .stale
        } else {
            alertsFresh = .missing
        }
        let packFresh: Freshness = (loadedPack != nil) ? .fresh : .missing

        let situation = Situation(
            hazard: .tsunami,
            zoneStatus: currentZoneStatus,
            officialOrderPresent: false,
            alerts: activeAlerts,
            feltStrongShaking: false,
            dataFreshness: DataFreshness(alerts: alertsFresh, pack: packFresh),
            mode: .live
        )
        return RulesEngine.evaluate(situation: situation)
    }

    // MARK: - Live Evacuation Navigation

    public func startAutoEvacuation(mode: TravelMode = .walk) {
        route(to: nil, mode: mode)
    }

    public func startEvacuation(to point: SafePoint, mode: TravelMode = .walk) {
        route(to: point, mode: mode)
    }

    private func route(to explicit: SafePoint?, mode: TravelMode) {
        guard !computingRoute else { return }
        guard let pack = loadedPack,
              let start = origin ?? pack.graph.nodes.first?.coordinates else {
            statusErrorMessage = "Download maps for your area first."
            return
        }
        let candidates = explicit.map { [$0] } ?? points.filter { !hazardous($0) }
        computingRoute = true
        let generation = routeGeneration
        let avoidWater = currentDecision.avoidWater
        Task {
            defer { computingRoute = false }
            let result = await prepareRoute(candidates: candidates, start: start, mode: mode, avoidWater: avoidWater)
            guard generation == routeGeneration else { return }
            guard let (router, route) = result, let chosen = candidates.first(where: { $0.id == route.targetSafePointId }) else {
                statusErrorMessage = "No reachable route found. Follow official instructions."
                return
            }
            // Only replace live guidance once a route to the new destination exists.
            destination = chosen
            activeRouter = router
            beginNavigationSession(route: route, destinationName: chosen.displayName, mode: mode)
        }
    }

    private func beginNavigationSession(route: ComputedRoute, destinationName: String, mode: TravelMode) {
        if activeNavSession == nil {
            guideDismissed = false
            directionsList = false
        }
        stack.removeAll()
        prefs.arrival = nil
        statusErrorMessage = nil
        rerouteController.reset()
        rerouteStatus = .idle
        navToast = nil
        self.progressTracker = try? RouteProgressTracker(route: route)
        self.activeNavSession = ActiveNavigationSession(
            route: route,
            destinationName: destinationName,
            mode: mode,
            snapshot: nil,
            rerouteCount: 0
        )
        self.showingNavigation = true
        locationService.startLiveNavigationUpdates()
    }

    /// Feeds each fresh on-device GPS fix into RouteProgressTracker and triggers automatic reroute if off-route.
    public func processLiveFix(_ fix: NavigationFix) {
        guard var session = activeNavSession, let tracker = progressTracker else { return }
        if let prev = session.snapshot?.snappedPosition {
            previousFixPosition = prev
        }
        guard let snapshot = try? tracker.update(fix: fix) else { return }
        session.snapshot = snapshot
        self.activeNavSession = session

        if snapshot.offRoute, !snapshot.arrived {
            triggerReroute(from: fix, manual: false)
        } else if !snapshot.offRoute {
            rerouteController.markOnRoute()
            rerouteStatus = rerouteController.status
        }
    }

    public func triggerReroute(from fix: NavigationFix, manual: Bool = false) {
        guard let session = activeNavSession, let router = activeRouter else { return }
        guard let token = rerouteController.tryBegin(manual: manual) else { return }
        rerouteStatus = rerouteController.status
        let previousRoute = session.route
        let mode = session.mode
        let avoidWater = currentDecision.avoidWater ?? false
        let destName = session.destinationName
        let nextCount = session.rerouteCount + 1
        Task {
            let result = await Task.detached(priority: .userInitiated) {
                RouterRerouteHelper.rerouteWithFallback(
                    router: router,
                    previousRoute: previousRoute,
                    fix: fix,
                    mode: mode,
                    avoidWater: avoidWater
                )
            }.value
            let succeeded: Bool
            if case .ok = result { succeeded = true } else { succeeded = false }
            guard rerouteController.finish(token: token, succeeded: succeeded) else { return }
            rerouteStatus = rerouteController.status
            if case .ok(let newRoute) = result {
                let nextTracker = try? RouteProgressTracker(route: newRoute)
                let freshSnap = try? nextTracker?.update(fix: fix)
                self.progressTracker = nextTracker
                self.activeNavSession = ActiveNavigationSession(
                    route: newRoute,
                    destinationName: destName,
                    mode: mode,
                    snapshot: freshSnap,
                    rerouteCount: nextCount
                )
                self.navToast = "New route found."
                Task { @MainActor [weak self] in
                    try? await Task.sleep(nanoseconds: 3_500_000_000)
                    if self?.navToast == "New route found." { self?.navToast = nil }
                }
            }
        }
    }

    public func endNavigation() {
        rerouteController.reset()
        rerouteStatus = .idle
        navToast = nil
        locationService.stopLiveNavigationUpdates()
        stack.removeAll()
        tab = .home
        destination = nil
        showingNavigation = false
        activeNavSession = nil
        activeRouter = nil
        progressTracker = nil
        rebuildRouter()
    }

}

enum MainTab: String { case home, map, points, more }
enum Screen: Equatable {
    case start, chooseDest, areaPicker, offlineMaps, layers, about, licences, settings
    case downloadedAreas, alertDetail, navDetails, practice, mapPoint(SafePoint)
}

extension AreaIndexEntry {
    var stateName: String { ["WA": "Washington", "OR": "Oregon"][state.uppercased()] ?? state }
    func contains(_ p: LngLat) -> Bool {
        (bounds.west...bounds.east).contains(p.lng) && (bounds.south...bounds.north).contains(p.lat)
    }
}

extension AppState {
    func back() {
        if stack.popLast() == .start && !showingNavigation { destination = nil }
    }
    func select(_ newTab: MainTab) {
        if !showingNavigation { destination = nil }
        stack.removeAll()
        tab = newTab
    }

    var units: DistanceUnits { resolveUnits(preference: prefs.unitsPreference, regionCode: Locale.current.region?.identifier) }
    var place: AreaIndexPlace? {
        selectedArea?.pickablePlaces.first { $0.placeId == placeId } ?? selectedArea?.pickablePlaces.first
    }
    var areaName: String {
        guard let area = selectedArea else { return "Choose your area" }
        return "\(place?.name ?? area.name), \(area.stateName)"
    }
    var areaSource: String { prefs.areaChosenByUser ? "Chosen by you" : "From your location" }
    var hasLocalFix: Bool {
        guard let fix = locationService.coarseLocation else { return false }
        return selectedArea?.contains(fix) == true
    }
    var origin: LngLat? {
        if let fix = locationService.coarseLocation, selectedArea?.contains(fix) == true { return fix }
        return place?.coordinates
    }
    var mapCenter: LngLat {
        if let origin { return origin }
        guard let b = selectedArea?.bounds else { return LngLat(-124.05, 46.35) }
        return LngLat((b.west + b.east) / 2, (b.south + b.north) / 2)
    }
    var currentAlert: CapAlert? {
        activeAlerts.first { alert in
            alert.info.contains { $0.event.localizedCaseInsensitiveContains("Tsunami Warning") &&
                !$0.event.localizedCaseInsensitiveContains("Distant") }
        } ?? activeAlerts.first { alert in
            alert.info.contains { $0.event.localizedCaseInsensitiveContains("Advisory") || $0.event.localizedCaseInsensitiveContains("Watch") }
        } ?? activeAlerts.first
    }
    var warning: Bool {
        currentAlert?.info.contains { $0.event.localizedCaseInsensitiveContains("Tsunami Warning") &&
            !$0.event.localizedCaseInsensitiveContains("Distant") } == true
    }
    var alertID: String? { currentAlert.map { $0.id + ":" + $0.sent } }
    var stale: Bool { lastAlertRefresh.map { Date().timeIntervalSince($0) > 600 } ?? true }
    var arrival: ArrivalRecord? {
        prefs.visibleArrival(alertID: alertID, stale: stale)
    }
    func clearArrival() { prefs.arrival = nil }
    var custom: [CustomEvacPoint] { customPointsStore.points(for: selectedArea?.areaId ?? "") }

    /// Renames a saved custom point and rebuilds routing, which holds point names.
    func renameCustomPoint(customId: String, name: String) {
        customPointsStore.renamePoint(id: customId, name: name)
        rebuildRouter()
    }

    /// Removes a saved custom point. It must not stay the chosen destination for this trip.
    func removeCustomPoint(customId: String) {
        customPointsStore.removePoint(id: customId)
        if destination?.id == "custom-" + customId { destination = nil }
        rebuildRouter()
    }
    var points: [SafePoint] {
        let all = (loadedPack?.safePoints ?? []) + custom.map { $0.asSafePoint() }
        return PointsOrder.sort(all, from: hasLocalFix ? locationService.coarseLocation : nil)
    }

    private func savedPoint(for point: SafePoint) -> CustomEvacPoint? {
        guard point.kind == .custom else { return nil }
        return custom.first { "custom-" + $0.id == point.id }
    }

    func dangerZoneReason(for point: SafePoint) -> DangerZoneReason? {
        savedPoint(for: point)?.dangerZoneReason
    }

    func hazardous(_ point: SafePoint) -> Bool {
        guard loadedPack != nil else { return savedPoint(for: point)?.inHazardZone ?? false }
        if let cached = pointHazards[point.coordinates] { return cached }
        let danger = hazardIndex.classify(point.coordinates).placement == .danger
        pointHazards[point.coordinates] = danger
        return danger
    }

    // MapLibre uses the flag for both annotations and overlays. Refresh only the displayed copies.
    var mapCustomPoints: [CustomEvacPoint] {
        custom.map { saved in
            var displayed = saved
            displayed.inHazardZone = hazardous(saved.asSafePoint())
            return displayed
        }
    }
    var nearest: SafePoint? {
        if let suggestedID, let suggested = points.first(where: { $0.id == suggestedID }) {
            return suggested
        }
        let start = origin
        // Preserve pack order for distance ties. Only use display order without an origin.
        let candidates = start == nil ? points : (loadedPack?.safePoints ?? [])
        return NearestPoint.nearestOfficial(candidates, to: start) { hazardous($0) }
    }
    var target: SafePoint? { destination ?? nearest }
    func distance(_ p: SafePoint) -> String {
        let text = distanceDirectionText(from: origin, to: p.coordinates, units: units)
        // Distinguish the town fallback from a measurement based on a GPS fix.
        guard !hasLocalFix, !text.isEmpty, let place else { return text }
        return text + " from " + place.name
    }
    var oregon: Bool {
        selectedArea?.state.uppercased() == "OR" || selectedArea?.disclaimerSet.localizedCaseInsensitiveContains("dogami") == true
    }
    func source(_ p: SafePoint) -> String {
        if p.kind == .custom { return "My point · Not official" }
        if p.kind == .publishedLocalAssemblyArea || p.sourceId?.contains("brochure") == true {
            return "Official assembly area. Approximate location. Published 2014. Check with local officials for changes. From Washington DNR's tsunami evacuation map for Ocean Park and Vicinity (2014). Washington DNR did not make EvacUp and does not endorse it."
        }
        return oregon ? "Official assembly area. From Oregon DOGAMI tsunami hazard data." :
            "Official assembly area. From Washington Geological Survey tsunami hazard data (Washington DNR). Washington DNR did not make EvacUp and does not endorse it."
    }
    func go(to point: SafePoint?) {
        guard loadedPack != nil else {
            statusErrorMessage = "Download maps for your area first."
            stack.append(.downloadedAreas)
            return
        }
        if let point {
            startEvacuation(to: point)
        } else {
            startAutoEvacuation()
        }
    }
    func arrive() {
        guard let session = activeNavSession else { return }
        prefs.arrival = ArrivalRecord(pointId: session.route.targetSafePointId, pointName: session.destinationName,
                                      inHazardZone: destination.map { hazardous($0) } ?? false, alertId: alertID)
        endNavigation()
    }
    func choose(_ area: AreaIndexEntry, place: AreaIndexPlace?, manual: Bool) async {
        guard !showingNavigation, !isDownloadingPack else { return }
        if !downloadedAreaIds.contains(area.areaId) {
            await downloadPack(for: area)
            guard downloadedAreaIds.contains(area.areaId) else { return }
        }
        prefs.areaChosenByUser = manual
        placeId = place?.placeId
        destination = nil
        stack.removeAll()
        await selectArea(area)
    }
    func useLocation() async {
        locationService.requestCoarseLocationForAreaDetection()
        // Core Location delivers the first fix asynchronously after permission is granted.
        for _ in 0..<40 where locationService.coarseLocation == nil {
            do { try await Task.sleep(for: .milliseconds(250)) } catch { return }
        }
        guard let index = areasIndex, let fix = locationService.coarseLocation,
              let match = AreasIndexParser.matchArea(for: fix, in: index) else {
            statusErrorMessage = "Location unavailable or outside supported areas. Choose an area or try again."
            return
        }
        await choose(match.area, place: match.place, manual: false)
    }
}
