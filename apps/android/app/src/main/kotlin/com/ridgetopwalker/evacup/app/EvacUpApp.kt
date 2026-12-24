/*
 * Copyright 2026 RidgetopWalker LLC
 * Licensed under the Apache License, Version 2.0.
 */
package com.ridgetopwalker.evacup.app

import android.Manifest
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Scaffold
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import com.ridgetopwalker.evacup.app.data.AlertsRepository
import com.ridgetopwalker.evacup.app.data.AlertsSnapshot
import com.ridgetopwalker.evacup.app.data.ArrivalRecord
import com.ridgetopwalker.evacup.app.data.CustomPointsStore
import com.ridgetopwalker.evacup.app.data.DeviceLocationProvider
import com.ridgetopwalker.evacup.app.data.DistanceUnits
import com.ridgetopwalker.evacup.app.data.LoadedAreaPack
import com.ridgetopwalker.evacup.app.data.LocalPackStore
import com.ridgetopwalker.evacup.app.data.UiPrefs
import com.ridgetopwalker.evacup.app.data.UnitsPreference
import com.ridgetopwalker.evacup.app.ui.AboutScreen
import com.ridgetopwalker.evacup.app.ui.AboutSection
import com.ridgetopwalker.evacup.app.ui.AlertDetailScreen
import com.ridgetopwalker.evacup.app.ui.AlertKind
import com.ridgetopwalker.evacup.app.ui.AreaChoice
import com.ridgetopwalker.evacup.app.ui.ChangeDestinationScreen
import com.ridgetopwalker.evacup.app.ui.ChooseAreaScreen
import com.ridgetopwalker.evacup.app.ui.ChooserRow
import com.ridgetopwalker.evacup.app.ui.DestinationPoint
import com.ridgetopwalker.evacup.app.ui.DownloadAreaRow
import com.ridgetopwalker.evacup.app.ui.EditCustomPointDialog
import com.ridgetopwalker.evacup.app.ui.DownloadedAreasScreen
import com.ridgetopwalker.evacup.app.ui.GoNowStartScreen
import com.ridgetopwalker.evacup.app.ui.HazardConfirmDialog
import com.ridgetopwalker.evacup.app.ui.HomeAlertState
import com.ridgetopwalker.evacup.app.ui.HomeArrival
import com.ridgetopwalker.evacup.app.ui.HomeScreen
import com.ridgetopwalker.evacup.app.ui.LayersScreen
import com.ridgetopwalker.evacup.app.ui.LicencesScreen
import com.ridgetopwalker.evacup.app.ui.MapChrome
import com.ridgetopwalker.evacup.app.ui.MapPointCard
import com.ridgetopwalker.evacup.app.ui.MapScreen
import com.ridgetopwalker.evacup.app.ui.MoreScreen
import com.ridgetopwalker.evacup.app.ui.NavDetailsScreen
import com.ridgetopwalker.evacup.app.ui.NavigationScreen
import com.ridgetopwalker.evacup.app.ui.OfficialAlertBanner
import com.ridgetopwalker.evacup.app.ui.OfflineMapsScreen
import com.ridgetopwalker.evacup.app.ui.PointListItem
import com.ridgetopwalker.evacup.app.ui.PointsScreen
import com.ridgetopwalker.evacup.app.ui.PracticeScreen
import com.ridgetopwalker.evacup.app.ui.RiskCase
import com.ridgetopwalker.evacup.app.ui.RiskCheckDialog
import com.ridgetopwalker.evacup.app.ui.SettingsScreen
import com.ridgetopwalker.evacup.app.ui.StopDirectionsDialog
import com.ridgetopwalker.evacup.app.ui.TestBuildBanner
import com.ridgetopwalker.evacup.app.ui.WarningGoNowBar
import com.ridgetopwalker.evacup.app.ui.WebColors
import com.ridgetopwalker.evacup.app.ui.WebTab
import com.ridgetopwalker.evacup.app.ui.WebTabBar
import com.ridgetopwalker.evacup.app.ui.riskSteps
import com.ridgetopwalker.evacup.core.PointsOrder
import com.ridgetopwalker.evacup.core.geo.OfficialPointHazard
import com.ridgetopwalker.evacup.core.DataFreshness
import com.ridgetopwalker.evacup.core.GpsFix
import com.ridgetopwalker.evacup.core.LngLat
import com.ridgetopwalker.evacup.core.RouteProgress
import com.ridgetopwalker.evacup.core.RouteRequest
import com.ridgetopwalker.evacup.core.RouteResult
import com.ridgetopwalker.evacup.core.SafePoint
import com.ridgetopwalker.evacup.core.Situation
import com.ridgetopwalker.evacup.core.ZoneStatus
import com.ridgetopwalker.evacup.core.areas.AreaIndexEntry
import com.ridgetopwalker.evacup.core.areas.AreasIndex
import com.ridgetopwalker.evacup.core.areas.AreasIndexParser
import com.ridgetopwalker.evacup.core.geo.Geometry
import com.ridgetopwalker.evacup.core.json.Json
import com.ridgetopwalker.evacup.core.json.JsonValue
import com.ridgetopwalker.evacup.core.router.RerouteController
import com.ridgetopwalker.evacup.core.router.RerouteStatus
import com.ridgetopwalker.evacup.core.router.RouteProgressTracker
import com.ridgetopwalker.evacup.core.router.RouterRerouteHelper
import com.ridgetopwalker.evacup.core.router.Router
import com.ridgetopwalker.evacup.core.router.RouterOptions
import com.ridgetopwalker.evacup.core.rules.RulesEngine
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File
import java.util.Locale

private enum class Screen {
    START, CHOOSE_DEST, AREA_PICKER, OFFLINE_MAPS, LAYERS, ABOUT, LICENCES, SETTINGS,
    DOWNLOADED_AREAS, ALERT_DETAIL, NAV_DETAILS, PRACTICE, MAP_POINT,
}

private data class PendingRisk(val point: DestinationPoint, val steps: List<com.ridgetopwalker.evacup.app.ui.RiskStep>, val index: Int, val hazardConfirm: Boolean)

/**
 * Top-level Compose coordinator for EvacUp Android, following the web app's tabs layout:
 * Home, Map, GO NOW (centre), Points, More, with pushed screens (GO NOW start, Change
 * destination, Choose your area, Offline maps, Layers, About, Licences, Details) on top.
 *
 * Manages offline pack loading, area-only alert refreshes, live GPS progress tracking,
 * and the destination choice for directions.
 */
@Composable
fun EvacUpApp() {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()

    val packStore = remember { LocalPackStore(context) }
    val customPointsStore = remember { CustomPointsStore(context) }
    val alertsRepo = remember { AlertsRepository(context) }
    val locationProvider = remember { DeviceLocationProvider(context) }
    val uiPrefs = remember { UiPrefs(context) }

    var selectedTab by remember { mutableStateOf(WebTab.HOME) }
    var lastTab by remember { mutableStateOf(WebTab.HOME) }
    val stack = remember { mutableStateListOf<Screen>() }
    fun push(s: Screen) { stack.add(s) }
    fun pop() { if (stack.isNotEmpty()) stack.removeAt(stack.lastIndex) }
    fun clearStack() { stack.clear() }

    var catalog by remember { mutableStateOf<AreasIndex?>(null) }
    var downloadedIds by remember { mutableStateOf(packStore.listDownloadedAreaIds().toSet()) }
    var activeAreaId by remember { mutableStateOf(packStore.getActiveAreaId()) }
    var activePlaceId by remember { mutableStateOf(packStore.getActivePlaceId()) }
    var areaChosenByUser by remember { mutableStateOf(uiPrefs.areaChosenByUser()) }
    var loadedPack by remember { mutableStateOf<LoadedAreaPack?>(null) }
    var customPoints by remember { mutableStateOf(customPointsStore.loadAll()) }
    // Id (without "custom-") of the custom point being edited from its Map point card, if any.
    var editingCustomPointId by remember { mutableStateOf<String?>(null) }
    var alertsSnapshot by remember {
        mutableStateOf(AlertsSnapshot(emptyList(), alertsRepo.loadHistory30Days(), null, false))
    }
    var refreshingAlerts by remember { mutableStateOf(false) }

    var downloadingAreaId by remember { mutableStateOf<String?>(null) }
    var downloadProgress by remember { mutableFloatStateOf(0f) }
    var statusMessage by remember { mutableStateOf<String?>(null) }
    var areaQuery by remember { mutableStateOf("") }
    var detectingArea by remember { mutableStateOf(false) }

    var unitsPref by remember { mutableStateOf(uiPrefs.unitsPreference()) }
    val units: DistanceUnits = UiPrefs.resolveUnits(unitsPref)
    var dangerZoneShown by remember { mutableStateOf(uiPrefs.dangerZoneShown()) }
    var topoShown by remember { mutableStateOf(uiPrefs.topoShown()) }
    var autoDownload by remember { mutableStateOf(uiPrefs.autoDownloadOnAlert()) }
    var arrival by remember { mutableStateOf(uiPrefs.loadArrival()) }

    var lastFix by remember { mutableStateOf<GpsFix?>(null) }
    var previousFixLngLat by remember { mutableStateOf<LngLat?>(null) }
    var lastBearingDeg by remember { mutableStateOf<Double?>(null) }
    var lastSpeedMps by remember { mutableStateOf<Double?>(null) }
    var activeRoute by remember { mutableStateOf<RouteResult.Ok?>(null) }
    var activeRouter by remember { mutableStateOf<Router?>(null) }
    var progressTracker by remember { mutableStateOf<RouteProgressTracker?>(null) }
    var routeProgress by remember { mutableStateOf<RouteProgress?>(null) }
    val rerouteController = remember { RerouteController() }
    var rerouteStatus by remember { mutableStateOf(RerouteStatus.IDLE) }
    var navMode by remember { mutableStateOf("walk") }
    var guideNoticeShown by remember { mutableStateOf(true) }
    var navToast by remember { mutableStateOf<String?>(null) }
    var stopConfirm by remember { mutableStateOf(false) }

    var chosenDestId by remember { mutableStateOf<String?>(null) }
    var pendingRisk by remember { mutableStateOf<PendingRisk?>(null) }
    var chooseReturnTo by remember { mutableStateOf<Screen?>(null) }

    var mapPointId by remember { mutableStateOf<String?>(null) }
    var mapReturnTo by remember { mutableStateOf<WebTab?>(null) }

    val activeArea: AreaIndexEntry? = remember(catalog, activeAreaId) {
        catalog?.areas?.firstOrNull { it.areaId == activeAreaId }
    }

    var hasLocationPermission by remember { mutableStateOf(locationProvider.hasCoarsePermission()) }
    val permissionLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions()
    ) {
        hasLocationPermission = locationProvider.hasCoarsePermission()
    }

    // Initial startup: request location permission, load catalog + active verified pack.
    LaunchedEffect(Unit) {
        if (!locationProvider.hasCoarsePermission()) {
            permissionLauncher.launch(
                arrayOf(Manifest.permission.ACCESS_COARSE_LOCATION, Manifest.permission.ACCESS_FINE_LOCATION)
            )
        }
        packStore.loadAreasIndex(forceRefresh = false).onSuccess { catalog = it }
        val saved = activeAreaId
        if (saved != null) {
            packStore.loadVerifiedArea(saved).onSuccess { loadedPack = it }
        }
    }

    fun triggerReroute(fix: GpsFix, manual: Boolean) {
        val currentRoute = activeRoute ?: return
        val router = activeRouter ?: return
        val token = rerouteController.tryBegin(manual = manual) ?: return
        rerouteStatus = rerouteController.status
        val mode = navMode
        scope.launch {
            val rerouted = withContext(Dispatchers.Default) {
                RouterRerouteHelper.rerouteWithFallback(router, currentRoute, fix, mode)
            }
            val succeeded = rerouted is RouteResult.Ok
            if (!rerouteController.finish(token, succeeded)) return@launch
            rerouteStatus = rerouteController.status
            if (rerouted is RouteResult.Ok) {
                activeRoute = rerouted
                val nextTracker = RouteProgressTracker(rerouted)
                progressTracker = nextTracker
                routeProgress = nextTracker.update(fix)
                navToast = "New route found."
                scope.launch {
                    delay(3_500L)
                    if (navToast == "New route found.") navToast = null
                }
            }
        }
    }

    // Collect live GPS fixes strictly on-device whenever location permission is granted,
    // including immediately after the user grants the runtime permission prompt.
    LaunchedEffect(hasLocationPermission) {
        if (hasLocationPermission) {
            locationProvider.liveLocationFlow().collect { update ->
                val fix = update.fix
                lastFix?.let { prev -> previousFixLngLat = LngLat(prev.lon, prev.lat) }
                lastFix = fix
                lastBearingDeg = update.bearingDeg
                lastSpeedMps = update.speedMps
                progressTracker?.let { tracker ->
                    val progress = tracker.update(fix)
                    routeProgress = progress
                    if (progress.offRoute && !progress.arrived) {
                        triggerReroute(fix, manual = false)
                    } else if (!progress.offRoute) {
                        rerouteController.markOnRoute()
                        rerouteStatus = rerouteController.status
                    }
                }
            }
        }
    }

    // Refresh official NWS alerts (area-only, never sending GPS) whenever active area changes.
    LaunchedEffect(activeArea?.areaId) {
        val area = activeArea ?: return@LaunchedEffect
        refreshingAlerts = true
        alertsSnapshot = alertsRepo.refreshAlertsForArea(area)
        refreshingAlerts = false
    }

    // Auto-download on alert: when an official alert is active and this area's pack is missing,
    // download and verify it (same behaviour as the web app's Offline maps switch).
    LaunchedEffect(alertsSnapshot.activeAlerts.size, autoDownload, activeAreaId, downloadedIds) {
        val area = activeArea ?: return@LaunchedEffect
        if (autoDownload && alertsSnapshot.activeAlerts.isNotEmpty() && area.areaId !in downloadedIds && downloadingAreaId == null) {
            downloadingAreaId = area.areaId
            packStore.downloadAndVerifyArea(area) { p -> downloadProgress = p }
                .onSuccess { pack ->
                    downloadedIds = packStore.listDownloadedAreaIds().toSet()
                    loadedPack = pack
                }
            downloadingAreaId = null
        }
    }

    val deviceLngLat = lastFix?.let { LngLat(it.lon, it.lat) }
    val areaCustomPoints = remember(customPoints, activeAreaId) {
        customPoints.filter { activeAreaId == null || it.areaId == activeAreaId }
    }
    val zoneStatus = remember(deviceLngLat, loadedPack) {
        Geometry.classifyTsunamiZoneLocation(deviceLngLat, loadedPack?.zones, nearDistanceM = 50.0)
    }
    val decision = remember(zoneStatus, alertsSnapshot, loadedPack) {
        RulesEngine.evaluateRules(
            RulesEngine.rulesV1,
            Situation(
                hazard = "tsunami",
                zoneStatus = zoneStatus,
                alerts = alertsSnapshot.activeAlerts,
                officialOrderPresent = false,
                feltStrongShaking = false,
                dataFreshness = DataFreshness(
                    alerts = if (alertsSnapshot.feedFresh) "fresh" else "stale",
                    pack = if (loadedPack != null) "fresh" else "unavailable",
                ),
            ),
        )
    }

    // Alert state, same kinds as the web tabs shell.
    val alertState: HomeAlertState = remember(alertsSnapshot, decision) {
        val active = alertsSnapshot.activeAlerts
        val events = active.mapNotNull { it.info.firstOrNull()?.event }
        val warning = events.firstOrNull { it.contains("Tsunami Warning", true) && !it.contains("Distant", true) }
        val advisory = events.firstOrNull { it.contains("Advisory", true) || it.contains("Watch", true) }
        val chosen = warning ?: advisory ?: events.firstOrNull()
        val kind = when {
            warning != null || decision.action == "GO_NOW" && active.isNotEmpty() -> AlertKind.WARNING
            advisory != null -> AlertKind.ADVISORY
            active.isNotEmpty() -> AlertKind.OTHER
            !alertsSnapshot.feedFresh -> AlertKind.NONE_STALE
            else -> AlertKind.NONE_FRESH
        }
        val alert = active.firstOrNull { it.info.firstOrNull()?.event == chosen }
        HomeAlertState(
            kind = kind,
            eventName = chosen ?: "",
            issuerLine = alert?.let { a -> a.sender + " · " + a.sent } ?: "",
            alertId = alert?.let { it.id + ":" + it.sent },
        )
    }
    val warning = alertState.kind == AlertKind.WARNING
    val officialAlertActive = alertState.kind == AlertKind.WARNING || alertState.kind == AlertKind.ADVISORY || alertState.kind == AlertKind.OTHER

    // Destination points: official assembly areas plus the user's own points.
    fun inZoneOf(loc: LngLat): Boolean =
        Geometry.classifyTsunamiZoneLocation(loc, loadedPack?.zones, nearDistanceM = 0.0) == ZoneStatus.INSIDE

    fun officialLines(sp: SafePoint): List<String> {
        val tier2 = sp.kind == "published-local-assembly-area" || sp.sourceTier == 2
        val lines = mutableListOf("Official assembly area.")
        when {
            sp.sourceId.startsWith("wadnr-ds22") && !tier2 -> {
                lines.add("From Washington Geological Survey tsunami hazard data (Washington DNR).")
                lines.add("Washington DNR did not make EvacUp and does not endorse it.")
            }
            sp.sourceId.contains("brochure") || tier2 -> {
                lines.add("Approximate location. Published 2014. Check with local officials for changes.")
                lines.add("From Washington DNR's tsunami evacuation map for Ocean Park and Vicinity (2014).")
                lines.add("Washington DNR did not make EvacUp and does not endorse it.")
            }
            sp.sourceId.contains("dogami") -> lines.add("From DOGAMI tsunami evacuation maps.")
        }
        return lines
    }

    val destinations: List<DestinationPoint> = remember(loadedPack, areaCustomPoints) {
        val official = loadedPack?.safePoints?.map { sp ->
            // A kept official point that is inside the hazard but on its border is "fine" (Sean,
            // Dec 21, 2026), so it is shown without the inside-hazard warning styling.
            val border = OfficialPointHazard.classify(sp.coordinates, loadedPack?.zones).placement ==
                OfficialPointHazard.Placement.BORDER
            DestinationPoint(sp.id, sp.name ?: sp.id, sp.coordinates, custom = false, inZone = inZoneOf(sp.coordinates) && !border, detailLines = officialLines(sp))
        } ?: emptyList()
        val custom = areaCustomPoints.map { cp ->
            run {
                // A custom point on the safe-zone border is allowed (Sean, Dec 21, 2026), so it is
                // not marked as inside the hazard zone, even if an older build stored it as inside.
                val placement = OfficialPointHazard.classify(cp.coordinates, loadedPack?.zones).placement
                val border = placement == OfficialPointHazard.Placement.BORDER
                val inZone = (cp.insideHazardZone || inZoneOf(cp.coordinates)) && !border
                val lines = mutableListOf("Your point. Stored only on this device.")
                // Sean (Dec 21, 2026): show the reason given on the second danger-zone warning, on
                // the Points list and on the map point card (both read detailLines).
                cp.dangerZoneReason?.let { lines.add("Reason: " + it.label) }
                DestinationPoint("custom-" + cp.id, cp.name, cp.coordinates, custom = true, inZone = inZone, detailLines = lines)
            }
        }
        official + custom
    }

    // Default destination: the point the automatic GO NOW route reaches (nearest safe point).
    val autoRoutable = remember(loadedPack, areaCustomPoints) {
        loadedPack?.let { CustomPointsStore.autoRoutableSafePoints(it.safePoints, areaCustomPoints, it.zones) } ?: emptyList()
    }
    val startForRouting: LngLat? = deviceLngLat ?: loadedPack?.graph?.nodes?.firstOrNull()?.coordinates
    // Building a Router measures every graph edge against the hazard zone, which takes many seconds
    // on a full coastal pack, so it runs off the main thread; doing it during composition froze the UI.
    var nearestId by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(loadedPack, autoRoutable, startForRouting) {
        val pack = loadedPack
        val start = startForRouting
        nearestId = if (pack == null || start == null) null else withContext(Dispatchers.Default) {
            val res = Router(pack.graph, autoRoutable, RouterOptions(hazardZone = pack.tsunamiHazardUnion)).route(RouteRequest(start = start, mode = "walk"))
            (res as? RouteResult.Ok)?.targetSafePointId
        }
    }
    val currentDest: DestinationPoint? = destinations.firstOrNull { it.id == chosenDestId }
        ?: destinations.firstOrNull { it.id == nearestId }
        ?: destinations.firstOrNull { !it.custom && !it.inZone }

    fun distText(to: LngLat?): String = UiPrefs.distanceDirectionText(deviceLngLat, to, units)

    fun stopNavigation() {
        rerouteController.reset()
        rerouteStatus = RerouteStatus.IDLE
        activeRoute = null
        activeRouter = null
        progressTracker = null
        routeProgress = null
        navToast = null
        clearStack()
    }

    var routingBusy by remember { mutableStateOf(false) }

    /**
     * Starts directions to [target] (or the current destination). Router construction takes many
     * seconds on a full pack, so it runs off the main thread; [onDone] reports on the main thread
     * whether a route was found.
     */
    fun startDirections(target: DestinationPoint? = currentDest, onDone: (Boolean) -> Unit = {}) {
        // Live directions are walking directions, as on the web; driving appears only as the Details estimate.
        val mode = "walk"
        val pack = loadedPack ?: run { statusMessage = "Download maps for your area first."; onDone(false); return }
        val start = startForRouting ?: run { onDone(false); return }
        if (routingBusy) return
        routingBusy = true
        val nearest = nearestId
        val chosen = chosenDestId
        val points = autoRoutable
        scope.launch {
        val computed = withContext(Dispatchers.Default) {
            val router: Router
            val res: RouteResult
            if (target == null || (target.id == nearest && chosen == null)) {
                router = Router(pack.graph, points, RouterOptions(hazardZone = pack.tsunamiHazardUnion))
                res = router.route(RouteRequest(start = start, mode = mode))
            } else {
                // Route to one chosen point: a router seeded with only that point.
                val sp = SafePoint(id = target.id, kind = "assembly-area", coordinates = target.location, sourceId = "destination", name = target.name)
                router = Router(pack.graph, listOf(sp), RouterOptions(hazardZone = pack.tsunamiHazardUnion))
                res = router.route(RouteRequest(start = start, mode = mode))
            }
            router to res
        }
        routingBusy = false
        val router = computed.first
        val res = computed.second
        if (res is RouteResult.Ok) {
            rerouteController.reset()
            rerouteStatus = RerouteStatus.IDLE
            activeRouter = router
            activeRoute = res
            navMode = mode
            progressTracker = RouteProgressTracker(res)
            routeProgress = lastFix?.let { progressTracker?.update(it) }
            guideNoticeShown = true
            clearStack()
            onDone(true)
        } else {
        navToast = "No route found. In a tsunami warning or after a strong earthquake, officials advise going to high ground or inland right away. Follow official instructions."
        onDone(false)
        }
        }

    }

    /** "Driving is N min for M." from a separate drive-mode route to the same destination, or null when none exists. */
    fun driveEstimateText(route: RouteResult.Ok): String? {
        val pack = loadedPack ?: return null
        val start = startForRouting ?: return null
        val sp = SafePoint(id = route.targetSafePointId, kind = "assembly-area", coordinates = destinations.firstOrNull { it.id == route.targetSafePointId }?.location ?: route.coordinates.last(), sourceId = "destination", name = route.targetSafePointId)
        val res = Router(pack.graph, listOf(sp), RouterOptions(hazardZone = pack.tsunamiHazardUnion)).route(RouteRequest(start = route.coordinates.firstOrNull() ?: start, mode = "drive"))
        val ok = res as? RouteResult.Ok ?: return null
        val mins = (ok.etaSeconds / 60.0).toInt().coerceAtLeast(1)
        return "Driving is " + mins + " min for " + UiPrefs.formatDistance(ok.distanceM, units) + "."
    }

    fun targetNameOf(route: RouteResult.Ok): String =
        destinations.firstOrNull { it.id == route.targetSafePointId }?.name ?: route.targetSafePointId

    fun selectTab(tab: WebTab) {
        clearStack()
        mapPointId = null
        mapReturnTo = null
        lastTab = tab
        selectedTab = tab
    }

    fun onGoNowTab() {
        if (warning) {
            startDirections()
        } else {
            lastTab = selectedTab
            clearStack()
            push(Screen.START)
        }
    }

    fun openChooser(from: Screen?) {
        chooseReturnTo = from
        push(Screen.CHOOSE_DEST)
    }

    /** Applies a destination pick, running the web app's step checks when the point needs them. */
    fun pickDestination(p: DestinationPoint) {
        val inTrip = activeRoute != null
        val needsChecks = p.id != nearestId && p.id != currentDest?.id
        if (needsChecks) {
            if (officialAlertActive && p.inZone) {
                pendingRisk = PendingRisk(p, emptyList(), 0, hazardConfirm = true)
                return
            }
            if (!officialAlertActive) {
                val c = when {
                    p.inZone -> RiskCase.HAZARD
                    p.custom -> RiskCase.CUSTOM
                    else -> RiskCase.FARTHER
                }
                pendingRisk = PendingRisk(p, riskSteps(c, p.name), 0, hazardConfirm = false)
                return
            }
        }
        chosenDestId = p.id
        if (inTrip) {
            startDirections(p) { ok -> if (ok) navToast = "Going to " + p.name + ". New route found." }
        } else {
            pop()
        }
    }

    fun confirmPending() {
        val pr = pendingRisk ?: return
        pendingRisk = null
        chosenDestId = pr.point.id
        if (activeRoute != null) {
            startDirections(pr.point) { ok -> if (ok) navToast = "Going to " + pr.point.name + ". New route found." }
        } else {
            if (stack.lastOrNull() == Screen.CHOOSE_DEST) pop()
        }
    }

    suspend fun activateArea(entry: AreaIndexEntry, placeId: String?, chosenByUser: Boolean): Boolean {
        if (entry.areaId !in packStore.listDownloadedAreaIds()) {
            downloadingAreaId = entry.areaId
            statusMessage = "Downloading & verifying " + entry.name + "…"
            val r = packStore.downloadAndVerifyArea(entry) { p -> downloadProgress = p }
            downloadingAreaId = null
            if (r.isFailure) {
                statusMessage = "Download/verification failed: " + r.exceptionOrNull()?.message
                return false
            }
            downloadedIds = packStore.listDownloadedAreaIds().toSet()
        }
        return packStore.loadVerifiedArea(entry.areaId)
            .onSuccess { pack ->
                packStore.saveActiveAreaChoice(entry.areaId, placeId)
                activeAreaId = entry.areaId
                activePlaceId = placeId
                loadedPack = pack
                areaChosenByUser = chosenByUser
                uiPrefs.saveAreaChosenByUser(chosenByUser)
                chosenDestId = null
                statusMessage = null
            }
            .onFailure { statusMessage = "Failed to verify pack: " + it.message }
            .isSuccess
    }

    fun useMyLocation() {
        scope.launch {
            detectingArea = true
            val idx = catalog ?: packStore.loadAreasIndex(forceRefresh = true).getOrNull()
            if (idx == null) {
                statusMessage = "Could not load the area list. Connect briefly and try again."
                detectingArea = false
                return@launch
            }
            catalog = idx
            val rough = locationProvider.getRoughLocation() ?: deviceLngLat
            if (rough == null) {
                statusMessage = "Allow location, or choose your area from the list."
                detectingArea = false
                return@launch
            }
            val match = AreasIndexParser.detectAreaLocally(rough, idx)
            if (match == null) {
                statusMessage = "Your location is outside the currently supported evacuation areas. Choose your area from the list."
            } else if (activateArea(match.area, match.nearestPlace?.placeId, chosenByUser = false)) {
                clearStack()
                selectedTab = WebTab.HOME
            }
            detectingArea = false
        }
    }

    val activePlace = activeArea?.pickablePlaces?.firstOrNull { it.placeId == activePlaceId }
    val areaDisplay: String? = activeArea?.let { a -> (activePlace?.name ?: a.name) + ", " + stateName(a.state) }
    val areaZoneText: String? = when (zoneStatus) {
        ZoneStatus.INSIDE -> "In the tsunami zone"
        ZoneStatus.OUTSIDE, ZoneStatus.NEAR -> "Outside the tsunami zone"
        ZoneStatus.UNKNOWN -> null
    }
    val areaSourceText = if (areaChosenByUser) "Chosen by you" else "From your location"
    val mapsSavedText: String? = loadedPack?.let { p ->
        val bytes = p.packDir.walkTopDown().filter { it.isFile }.sumOf { it.length() }
        "Maps saved for offline use · " + String.format(Locale.US, "%.1f MB", bytes / 1_048_576.0)
    }

    val top = stack.lastOrNull()
    val needsArea = activeAreaId == null && catalog != null

    BackHandler(enabled = stack.isNotEmpty() || selectedTab != WebTab.HOME || activeRoute != null) {
        when {
            stack.isNotEmpty() -> pop()
            activeRoute != null -> stopConfirm = true
            else -> selectedTab = WebTab.HOME
        }
    }

    // Full-screen Practice drill.
    val packForPractice = loadedPack
    if (top == Screen.PRACTICE && packForPractice != null) {
        Column(Modifier.fillMaxSize().background(WebColors.Foam).navigationBarsPadding()) {
            TestBuildBanner()
            PracticeScreen(
                area = activeArea,
                pack = packForPractice,
                customPoints = areaCustomPoints,
                deviceLocation = deviceLngLat,
                units = units,
                alertActive = officialAlertActive,
                onGoHome = { clearStack(); selectedTab = WebTab.HOME },
                onExitPractice = { pop() },
            )
        }
        return
    }

    // Full-screen directions (and its Details / Change destination pushes).
    val navRoute = activeRoute
    // The driving estimate builds its own Router, so it is computed off the main thread when Details opens.
    var driveEstimate by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(navRoute, top, units) {
        driveEstimate = null
        if (navRoute != null && top == Screen.NAV_DETAILS) {
            driveEstimate = withContext(Dispatchers.Default) { driveEstimateText(navRoute) }
        }
    }
    if (navRoute != null && (top == null || top == Screen.NAV_DETAILS || top == Screen.CHOOSE_DEST || top == Screen.LAYERS || top == Screen.SETTINGS || top == Screen.DOWNLOADED_AREAS)) {
        val targetName = targetNameOf(navRoute)
        val destPoint = destinations.firstOrNull { it.id == navRoute.targetSafePointId }
        Column(Modifier.fillMaxSize().background(WebColors.Foam).navigationBarsPadding()) {
            TestBuildBanner()
            Box(Modifier.weight(1f)) {
                when (top) {
                    Screen.NAV_DETAILS -> {
                        val mins = (navRoute.etaSeconds / 60.0).toInt().coerceAtLeast(1)
                        NavDetailsScreen(
                            targetName = targetName,
                            summary = "Walk " + mins + " min · " + UiPrefs.formatDistance(navRoute.distanceM, units),
                            hazardLine = if (destPoint?.inZone == true) "This point is in the hazard zone. Go higher or farther inland if you can." else null,
                            driveEstimate = driveEstimate,
                            onChangeDestination = { openChooser(Screen.NAV_DETAILS) },
                            onOpenLayers = { push(Screen.LAYERS) },
                            onOpenUnits = { push(Screen.SETTINGS) },
                            onStopDirections = { stopConfirm = true },
                            onBack = { pop() },
                        )
                    }
                    Screen.CHOOSE_DEST -> ChangeDestinationScreen(
                        rows = chooserRows(destinations, deviceLngLat, units, navRoute.targetSafePointId, nearestId),
                        onBack = { pop() },
                        onPick = { pickDestination(it) },
                    )
                    Screen.LAYERS -> LayersScreen(topoShown, { topoShown = it; uiPrefs.saveTopoShown(it) }, onBack = { pop() })
                    Screen.SETTINGS -> SettingsScreen(unitsPref, UiPrefs.unitsLabel(UiPrefs.resolveUnits(UnitsPreference.AUTOMATIC)), {
                        unitsPref = it; uiPrefs.saveUnitsPreference(it)
                    }, onOpenDownloadedAreas = { push(Screen.DOWNLOADED_AREAS) }, onBack = { pop() })
                    Screen.DOWNLOADED_AREAS -> DownloadedAreasScreen(
                        rows = downloadRows(catalog, downloadedIds, activeAreaId, downloadingAreaId, downloadProgress),
                        statusMessage = statusMessage,
                        onRefreshCatalog = { scope.launch { packStore.loadAreasIndex(true).onSuccess { catalog = it } } },
                        onDownload = { id -> catalog?.areas?.firstOrNull { it.areaId == id }?.let { e -> scope.launch { activateArea(e, null, true) } } },
                        onUse = { id -> catalog?.areas?.firstOrNull { it.areaId == id }?.let { e -> scope.launch { activateArea(e, null, true) } } },
                        onDelete = { id ->
                            packStore.deleteDownloadedArea(id)
                            downloadedIds = packStore.listDownloadedAreaIds().toSet()
                            if (activeAreaId == id) { activeAreaId = null; loadedPack = null }
                        },
                        onBack = { pop() },
                    )
                    else -> NavigationScreen(
                        route = navRoute,
                        targetName = targetName,
                        progress = routeProgress,
                        pack = loadedPack,
                        customPoints = areaCustomPoints,
                        deviceLocation = deviceLngLat,
                        previousLocation = previousFixLngLat,
                        gpsBearingDeg = lastBearingDeg,
                        speedMps = lastSpeedMps,
                        rerouteStatus = rerouteStatus,
                        units = units,
                        dangerZoneShown = dangerZoneShown,
                        onToggleDangerZone = { dangerZoneShown = !dangerZoneShown; uiPrefs.saveDangerZoneShown(dangerZoneShown) },
                        mode = navMode,
                        destinationDistanceSummary = "",
                        showGuideNotice = guideNoticeShown,
                        onDismissGuideNotice = { guideNoticeShown = false },
                        onOpenDetails = { push(Screen.NAV_DETAILS) },
                        onChangeDestination = { openChooser(null) },
                        onArrived = {
                            val rec = ArrivalRecord(navRoute.targetSafePointId, targetName, destPoint?.inZone == true, if (officialAlertActive) alertState.alertId else null)
                            uiPrefs.saveArrival(rec)
                            arrival = rec
                            stopNavigation()
                            selectedTab = WebTab.HOME
                        },
                        onReroute = {
                            val fix = lastFix ?: return@NavigationScreen
                            triggerReroute(fix, manual = true)
                        },
                        toast = navToast,
                    )
                }
            }
        }
        RiskDialogs(pendingRisk, onCancel = { pendingRisk = null }, onNext = {
            val pr = pendingRisk
            if (pr != null) {
                if (pr.hazardConfirm || pr.index + 1 >= pr.steps.size) confirmPending() else pendingRisk = pr.copy(index = pr.index + 1)
            }
        })
        if (stopConfirm) {
            StopDirectionsDialog(officialAlertActive, onKeep = { stopConfirm = false }, onStop = { stopConfirm = false; stopNavigation() })
        }
        return
    }

    val arrivalOnHome: HomeArrival? = arrival?.takeIf { rec ->
        when (alertState.kind) {
            AlertKind.NONE_STALE -> true
            AlertKind.NONE_FRESH -> rec.alertId == null
            else -> rec.alertId != null && rec.alertId == alertState.alertId
        }
    }?.let { HomeArrival(it.pointName, it.inHazardZone) }

    val areaChoices: List<AreaChoice> = remember(catalog, activeAreaId, activePlaceId) {
        catalog?.areas?.flatMap { a ->
            if (a.pickablePlaces.isEmpty()) {
                listOf(AreaChoice(a.areaId, null, a.name + ", " + stateName(a.state), "", a.areaId == activeAreaId))
            } else {
                a.pickablePlaces.map { p ->
                    AreaChoice(a.areaId, p.placeId, p.name + ", " + stateName(a.state), "Part of " + a.name + " map", a.areaId == activeAreaId && (activePlaceId == null || p.placeId == activePlaceId))
                }
            }
        } ?: emptyList()
    }

    Scaffold(
        containerColor = WebColors.Foam,
        topBar = { TestBuildBanner() },
        bottomBar = {
            // The Paper background runs behind the system navigation bar; the tabs sit above it.
            val takeover = top == Screen.START || top == Screen.CHOOSE_DEST || top == Screen.AREA_PICKER || top == Screen.SETTINGS
            if (!takeover && !needsArea) {
              Column(Modifier.fillMaxWidth().background(WebColors.Paper).navigationBarsPadding()) {
                Column {
                    if (top == null && (alertState.kind == AlertKind.ADVISORY || alertState.kind == AlertKind.OTHER) && selectedTab != WebTab.HOME) {
                        OfficialAlertBanner(alertState.eventName, alertState.issuerLine, { push(Screen.ALERT_DETAIL) })
                    }
                    if (warning) WarningGoNowBar { startDirections() }
                    WebTabBar(
                        active = if (top == Screen.MAP_POINT) WebTab.MAP else if (top != null && top != Screen.OFFLINE_MAPS && top != Screen.LAYERS && top != Screen.ABOUT && top != Screen.LICENCES && top != Screen.DOWNLOADED_AREAS && top != Screen.ALERT_DETAIL) null else selectedTab,
                        warning = warning,
                        onTab = { selectTab(it) },
                        onGoNow = { onGoNowTab() },
                    )
                }
            }
            }
        },
    ) { innerPadding ->
        Box(Modifier.padding(innerPadding).fillMaxSize()) {
            if (needsArea && top != Screen.AREA_PICKER) {
                ChooseAreaScreen(
                    choices = areaChoices,
                    query = areaQuery,
                    onQueryChange = { areaQuery = it },
                    showBack = false,
                    onBack = {},
                    onUseMyLocation = { useMyLocation() },
                    onPick = { c ->
                        catalog?.areas?.firstOrNull { it.areaId == c.areaId }?.let { e ->
                            scope.launch { activateArea(e, c.placeId, chosenByUser = true) }
                        }
                    },
                    statusMessage = statusMessage,
                    busy = detectingArea || downloadingAreaId != null,
                )
            } else when (top) {
                Screen.START -> GoNowStartScreen(
                    alert = alertState,
                    destination = currentDest,
                    destinationChosen = chosenDestId != null,
                    destinationDistanceText = distText(currentDest?.location),
                    onBack = { pop(); selectedTab = lastTab },
                    onChangeDestination = { openChooser(Screen.START) },
                    onStartDirections = { startDirections() },
                )
                Screen.CHOOSE_DEST -> ChangeDestinationScreen(
                    rows = chooserRows(destinations, deviceLngLat, units, currentDest?.id, nearestId),
                    onBack = { pop() },
                    onPick = { pickDestination(it) },
                )
                Screen.AREA_PICKER -> ChooseAreaScreen(
                    choices = areaChoices,
                    query = areaQuery,
                    onQueryChange = { areaQuery = it },
                    showBack = true,
                    onBack = { pop() },
                    onUseMyLocation = { useMyLocation() },
                    onPick = { c ->
                        catalog?.areas?.firstOrNull { it.areaId == c.areaId }?.let { e ->
                            scope.launch { if (activateArea(e, c.placeId, chosenByUser = true)) pop() }
                        }
                    },
                    statusMessage = statusMessage,
                    busy = detectingArea || downloadingAreaId != null,
                )
                Screen.OFFLINE_MAPS -> OfflineMapsScreen(
                    autoDownload = autoDownload,
                    onAutoDownloadChange = { autoDownload = it; uiPrefs.saveAutoDownloadOnAlert(it) },
                    mapsSavedText = mapsSavedText,
                    onDownloadMaps = { push(Screen.DOWNLOADED_AREAS) },
                    onOpenAbout = { push(Screen.ABOUT) },
                    onBack = { pop() },
                )
                Screen.DOWNLOADED_AREAS -> DownloadedAreasScreen(
                    rows = downloadRows(catalog, downloadedIds, activeAreaId, downloadingAreaId, downloadProgress),
                    statusMessage = statusMessage,
                    onRefreshCatalog = { scope.launch { packStore.loadAreasIndex(true).onSuccess { catalog = it }.onFailure { statusMessage = "Could not load the area list." } } },
                    onDownload = { id -> catalog?.areas?.firstOrNull { it.areaId == id }?.let { e -> scope.launch { activateArea(e, null, true) } } },
                    onUse = { id -> catalog?.areas?.firstOrNull { it.areaId == id }?.let { e -> scope.launch { activateArea(e, null, true) } } },
                    onDelete = { id ->
                        packStore.deleteDownloadedArea(id)
                        downloadedIds = packStore.listDownloadedAreaIds().toSet()
                        if (activeAreaId == id) { activeAreaId = null; loadedPack = null }
                    },
                    onBack = { pop() },
                )
                Screen.LAYERS -> LayersScreen(topoShown, { topoShown = it; uiPrefs.saveTopoShown(it) }, onBack = { pop() })
                Screen.ABOUT -> AboutScreen(aboutSections(loadedPack), onBack = { pop() })
                Screen.LICENCES -> LicencesScreen(licencesText(loadedPack), onBack = { pop() })
                Screen.SETTINGS -> SettingsScreen(unitsPref, UiPrefs.unitsLabel(UiPrefs.resolveUnits(UnitsPreference.AUTOMATIC)), {
                    unitsPref = it; uiPrefs.saveUnitsPreference(it)
                }, onOpenDownloadedAreas = { push(Screen.DOWNLOADED_AREAS) }, onBack = { pop() })
                Screen.ALERT_DETAIL -> {
                    val active = alertsSnapshot.activeAlerts.firstOrNull()
                    val info = active?.info?.firstOrNull()
                    AlertDetailScreen(
                        alert = alertState,
                        officialHeadline = info?.headline,
                        officialBody = listOfNotNull(info?.description, info?.instruction),
                        whyParagraphs = (decision.reasons.ifEmpty { listOf("A strong earthquake is your tsunami warning. Don't wait for an alert.") }),
                        sourceLines = listOf(
                            if (alertsSnapshot.feedFresh) "Official alerts checked with the National Weather Service for your area only." else "Last update time unknown. Follow local officials.",
                            alertsSnapshot.lastUpdatedIso?.let { "Last checked: " + it } ?: "No successful check yet.",
                        ),
                        snapshot = alertsSnapshot,
                        refreshing = refreshingAlerts,
                        onRefresh = {
                            val area = activeArea ?: return@AlertDetailScreen
                            scope.launch {
                                refreshingAlerts = true
                                alertsSnapshot = alertsRepo.refreshAlertsForArea(area)
                                refreshingAlerts = false
                            }
                        },
                        onBack = { pop() },
                    )
                }
                Screen.MAP_POINT, null -> {
                    val mapShown = top == Screen.MAP_POINT || selectedTab == WebTab.MAP
                    if (mapShown) {
                        val focusPoint = destinations.firstOrNull { it.id == mapPointId }
                        MapScreen(
                            loadedPack = loadedPack,
                            customPoints = areaCustomPoints,
                            activeRoute = null,
                            onSaveCustomPoint = { name, location, reason ->
                                val areaId = activeAreaId ?: loadedPack?.areaId ?: "local"
                                customPoints = customPointsStore.addPoint(areaId, name, location, loadedPack?.zones, reason)
                            },
                            chrome = MapChrome(
                                areaLabel = areaDisplay,
                                areaSource = areaSourceText,
                                onAreaChip = { push(Screen.AREA_PICKER) },
                                backLabel = if (top == Screen.MAP_POINT) "Back" else null,
                                onBack = if (top == Screen.MAP_POINT) { { pop(); mapPointId = null; mapReturnTo?.let { selectedTab = it } } } else null,
                                dangerZoneShown = dangerZoneShown,
                                onToggleDangerZone = { dangerZoneShown = !dangerZoneShown; uiPrefs.saveDangerZoneShown(dangerZoneShown) },
                                deviceLocation = deviceLngLat,
                                onLocate = {
                                    if (!locationProvider.hasCoarsePermission()) {
                                        permissionLauncher.launch(arrayOf(Manifest.permission.ACCESS_COARSE_LOCATION, Manifest.permission.ACCESS_FINE_LOCATION))
                                    }
                                },
                                onCredit = { push(Screen.ABOUT) },
                                focus = focusPoint?.location,
                                card = focusPoint?.let {
                                    MapPointCard(it.id, it.name, it.location, it.detailLines, distText(it.location), it.inZone, it.custom)
                                },
                                onCloseCard = { mapPointId = null },
                                onEditCustomPoint = { id -> editingCustomPointId = id.removePrefix("custom-") },
                                onGoHere = { id ->
                                    destinations.firstOrNull { it.id == id }?.let { p ->
                                        chosenDestId = if (p.id == nearestId) null else p.id
                                        if (warning) startDirections(p) else { clearStack(); push(Screen.START) }
                                    }
                                },
                                onPointTap = { id -> mapPointId = id },
                            ),
                        )
                    } else when (selectedTab) {
                        WebTab.HOME -> Column(Modifier.fillMaxSize()) {
                            Box(Modifier.weight(1f)) {
                                HomeScreen(
                                    alert = alertState,
                                    arrival = arrivalOnHome,
                                    areaDisplay = areaDisplay,
                                    areaZoneText = areaZoneText,
                                    areaSourceText = areaSourceText,
                                    areaChosenByUser = areaChosenByUser,
                                    mapsSavedText = mapsSavedText,
                                    warningSubline = "With family and friends · " + (areaDisplay ?: ""),
                                    warningRows = listOf("Grab family and friends" to "Don't pack — leave now"),
                                    onOpenMap = { selectedTab = WebTab.MAP },
                                    onChangeArea = { areaQuery = ""; push(Screen.AREA_PICKER) },
                                    onUseMyLocation = { useMyLocation() },
                                    onDownloadMaps = { push(Screen.DOWNLOADED_AREAS) },
                                    onOpenPoints = { selectedTab = WebTab.POINTS },
                                    onOpenPractice = { push(Screen.PRACTICE) },
                                    onStartDirections = { startDirections() },
                                    onOpenAlertDetail = { push(Screen.ALERT_DETAIL) },
                                )
                            }
                            if (warning && arrivalOnHome == null) {
                                Box(Modifier.padding(horizontal = 20.dp, vertical = 12.dp)) {
                                    com.ridgetopwalker.evacup.app.ui.GoNowBigButton("to high ground", { startDirections() }, enabled = loadedPack != null)
                                }
                            }
                        }
                        WebTab.POINTS -> PointsScreen(
                            points = pointListItems(destinations, deviceLngLat, units),
                            packLoaded = loadedPack != null,
                            canSaveAtCurrentLocation = deviceLngLat != null,
                            onOpenPoint = { id ->
                                mapPointId = id
                                mapReturnTo = WebTab.POINTS
                                push(Screen.MAP_POINT)
                            },
                            onSaveNamedPoint = { name ->
                                val loc = deviceLngLat ?: return@PointsScreen
                                val areaId = activeAreaId ?: loadedPack?.areaId ?: "local"
                                customPoints = customPointsStore.addPoint(areaId, name, loc, loadedPack?.zones)
                            },
                            onDeleteCustomPoint = { id -> customPoints = customPointsStore.deletePoint(id) },
                            onRenameCustomPoint = { id, name -> customPoints = customPointsStore.renamePoint(id, name) },
                        )
                        WebTab.MORE -> MoreScreen(
                            unitsPref = unitsPref,
                            automaticUnitsLabel = UiPrefs.unitsLabel(UiPrefs.resolveUnits(UnitsPreference.AUTOMATIC)),
                            onUnitsChange = { unitsPref = it; uiPrefs.saveUnitsPreference(it) },
                            onOpenOfflineMaps = { push(Screen.OFFLINE_MAPS) },
                            onOpenLayers = { push(Screen.LAYERS) },
                            onOpenAbout = { push(Screen.ABOUT) },
                            onOpenLicences = { push(Screen.LICENCES) },
                        )
                        WebTab.MAP -> Unit
                    }
                }
                Screen.PRACTICE -> {
                    // Pack missing: nothing to practise with, so return to Home.
                    LaunchedEffect(Unit) { pop() }
                }
                Screen.NAV_DETAILS -> LaunchedEffect(Unit) { pop() }
            }
        }
    }

    // Edit dialog opened by the small Edit button on a custom point's Map card.
    editingCustomPointId?.let { id ->
        val editing = customPoints.firstOrNull { it.id == id }
        if (editing == null) {
            editingCustomPointId = null
        } else {
            EditCustomPointDialog(
                pointName = editing.name,
                onRename = { name -> customPoints = customPointsStore.renamePoint(id, name) },
                onRemove = {
                    customPoints = customPointsStore.deletePoint(id)
                    // The removed point's card must not stay open on the Map.
                    if (mapPointId == "custom-" + id) mapPointId = null
                    if (chosenDestId == "custom-" + id) chosenDestId = null
                },
                onDismiss = { editingCustomPointId = null },
            )
        }
    }

    RiskDialogs(pendingRisk, onCancel = { pendingRisk = null }, onNext = {
        val pr = pendingRisk
        if (pr != null) {
            if (pr.hazardConfirm || pr.index + 1 >= pr.steps.size) confirmPending() else pendingRisk = pr.copy(index = pr.index + 1)
        }
    })
}

@Composable
private fun RiskDialogs(pending: PendingRisk?, onCancel: () -> Unit, onNext: () -> Unit) {
    if (pending == null) return
    if (pending.hazardConfirm) {
        HazardConfirmDialog(pending.point.name, onPickAnother = onCancel, onGoAnyway = onNext)
    } else {
        RiskCheckDialog(pending.steps, pending.index, onPickAnother = onCancel, onNext = onNext)
    }
}

private fun chooserRows(
    destinations: List<DestinationPoint>,
    from: LngLat?,
    units: DistanceUnits,
    currentId: String?,
    nearestId: String?,
): List<ChooserRow> {
    // Sean (Dec 21, 2026): nearest first when the user location is known, otherwise north to south.
    val sorted = PointsOrder.sort(destinations, from, { it.location }, { it.name })
    return sorted.map { p ->
        ChooserRow(p, UiPrefs.distanceDirectionText(from, p.location, units), current = p.id == currentId, nearest = p.id == nearestId)
    }
}

private fun pointListItems(destinations: List<DestinationPoint>, from: LngLat?, units: DistanceUnits): List<PointListItem> {
    // Sean (Dec 21, 2026): nearest first when the user location is known, otherwise north to south.
    val sorted = PointsOrder.sort(destinations, from, { it.location }, { it.name })
    return sorted.map { p ->
        PointListItem(p.id, p.name, p.detailLines, p.custom, p.inZone, true, UiPrefs.distanceDirectionText(from, p.location, units))
    }
}

private fun downloadRows(
    catalog: AreasIndex?,
    downloaded: Set<String>,
    activeId: String?,
    downloadingId: String?,
    progress: Float,
): List<DownloadAreaRow> = catalog?.areas?.map { a ->
    DownloadAreaRow(
        areaId = a.areaId,
        name = a.name + ", " + stateName(a.state),
        detail = String.format(Locale.US, "%.1f MB", a.bytes / 1_048_576.0) + " · " + a.pickablePlaces.size + " towns",
        downloaded = a.areaId in downloaded,
        active = a.areaId == activeId,
        downloading = a.areaId == downloadingId,
        progress = progress,
    )
} ?: emptyList()

private fun stateName(code: String): String = when (code.uppercase(Locale.ROOT)) {
    "WA" -> "Washington"
    "OR" -> "Oregon"
    "CA" -> "California"
    "AK" -> "Alaska"
    "HI" -> "Hawaii"
    else -> code
}

/** About sections from the verified pack's attribution.json, same content as the web About screen. */
private fun aboutSections(pack: LoadedAreaPack?): List<AboutSection> {
    val f = pack?.packDir?.let { File(it, "attribution.json") }
    if (f == null || !f.isFile) {
        return listOf(
            AboutSection("Map and routing data", listOf("Routing data © OpenStreetMap contributors, available under the Open Database License (ODbL) 1.0.")),
            AboutSection("About EvacUp", listOf("EvacUp is not an official emergency information source. Follow Wireless Emergency Alerts, sirens, and instructions from emergency officials.")),
        )
    }
    return runCatching {
        val root = Json.parse(f.readText()) as JsonValue.Obj
        val out = mutableListOf<AboutSection>()
        val sources = root.arr("sources")?.items ?: emptyList()
        val hazard = sources.mapNotNull { (it as? JsonValue.Obj) }.filter { it.str("id")?.contains("zone") == true || it.arr("files")?.items?.any { p -> (p as? JsonValue.Str)?.value == "zones.json" } == true }
        val assembly = sources.mapNotNull { (it as? JsonValue.Obj) }.filter { it !in hazard }
        fun paras(o: JsonValue.Obj): List<String> = listOfNotNull(o.str("attribution"), o.str("licenseUrl"), o.str("disclaimer"))
        if (hazard.isNotEmpty()) out.add(AboutSection("Tsunami hazard data", hazard.flatMap { paras(it) }))
        if (assembly.isNotEmpty()) out.add(AboutSection("Tsunami hazard data", assembly.flatMap { paras(it) }))
        out.add(
            AboutSection(
                "Map and routing data",
                listOf(
                    "Routing data © OpenStreetMap contributors, available under the Open Database License (ODbL) 1.0.",
                    "https://www.openstreetmap.org/copyright · https://opendatacommons.org/licenses/odbl/1-0/",
                ),
            ),
        )
        val lic = root.obj("_license")
        out.add(AboutSection("About EvacUp", listOfNotNull(lic?.str("attribution"), lic?.str("disclaimer"))))
        out
    }.getOrElse { emptyList() }
}

private fun licencesText(pack: LoadedAreaPack?): String {
    val f = pack?.packDir?.let { File(it, "THIRD-PARTY-NOTICES") }
    if (f != null && f.isFile) return f.readText()
    return """EvacUp third-party notices

Map data © OpenStreetMap contributors.
https://www.openstreetmap.org/copyright
https://opendatacommons.org/licenses/odbl/1-0/

Map style based on Protomaps (BSD-3-Clause).
Map rendering by MapLibre Native (BSD-2-Clause)."""
}
