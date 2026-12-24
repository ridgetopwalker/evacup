/*
 * Copyright 2026 RidgetopWalker LLC
 * Licensed under the Apache License, Version 2.0.
 */
package com.ridgetopwalker.evacup.app.ui

import android.graphics.Color as AndroidColor
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.ArrowUpward
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.GpsFixed
import androidx.compose.material.icons.filled.Explore
import androidx.compose.material.icons.filled.MyLocation
import androidx.compose.material.icons.filled.Navigation
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.ridgetopwalker.evacup.app.data.CustomEvacPoint
import com.ridgetopwalker.evacup.app.data.CustomPointFlowState
import com.ridgetopwalker.evacup.app.data.CustomPointStep
import com.ridgetopwalker.evacup.core.DangerZoneReason
import com.ridgetopwalker.evacup.app.data.LoadedAreaPack
import com.ridgetopwalker.evacup.app.theme.EvacColors
import com.ridgetopwalker.evacup.core.AreaGeometry
import com.ridgetopwalker.evacup.core.basemap.OfflineMapStyle
import com.ridgetopwalker.evacup.core.basemap.OfflinePackTileServer
import java.io.File
import com.ridgetopwalker.evacup.core.LngLat
import com.ridgetopwalker.evacup.core.RouteResult
import com.ridgetopwalker.evacup.core.router.NavCameraMath
import com.ridgetopwalker.evacup.core.router.NavOrientationMode
import com.ridgetopwalker.evacup.core.ZoneSet
import com.ridgetopwalker.evacup.core.ZoneStatus
import com.ridgetopwalker.evacup.core.geo.OfficialPointHazard
import com.ridgetopwalker.evacup.core.json.Json
import com.ridgetopwalker.evacup.core.json.JsonValue
import org.maplibre.android.MapLibre
import org.maplibre.android.camera.CameraPosition
import org.maplibre.android.camera.CameraUpdateFactory
import org.maplibre.android.geometry.LatLng
import org.maplibre.android.geometry.LatLngBounds
import org.maplibre.android.maps.MapLibreMap
import org.maplibre.android.maps.MapView
import org.maplibre.android.maps.Style
import org.maplibre.android.style.expressions.Expression
import org.maplibre.android.style.layers.CircleLayer
import org.maplibre.android.style.layers.FillLayer
import org.maplibre.android.style.layers.LineLayer
import org.maplibre.android.style.layers.Property
import org.maplibre.android.style.layers.PropertyFactory
import org.maplibre.android.style.layers.SymbolLayer
import org.maplibre.android.style.sources.GeoJsonSource

/** Point shown in the map point card (opened from a Points row or by tapping a dot). */
data class MapPointCard(
    val id: String,
    val name: String,
    val location: LngLat,
    val detailLines: List<String>,
    val distanceText: String,
    val inZone: Boolean,
    val custom: Boolean,
)

/** Camera & orientation state for active turn-by-turn navigation mode. */
data class NavMapCameraConfig(
    val orientationMode: NavOrientationMode,
    val follow: Boolean,
    val bearingDeg: Double,
    val onUserPan: () -> Unit,
    val onToggleOrientation: () -> Unit,
    val onRecenter: () -> Unit,
)

/** Controls drawn over the map. The Map tab and the navigation map share one renderer. */
data class MapChrome(
    val areaLabel: String? = null,
    val areaSource: String = "",
    val onAreaChip: (() -> Unit)? = null,
    val backLabel: String? = null,
    val onBack: (() -> Unit)? = null,
    val dangerZoneShown: Boolean = false,
    val onToggleDangerZone: (() -> Unit)? = null,
    val zoneLegendLabel: String = "Modeled flooding area",
    val deviceLocation: LngLat? = null,
    val onLocate: (() -> Unit)? = null,
    val onCredit: (() -> Unit)? = null,
    val focus: LngLat? = null,
    val card: MapPointCard? = null,
    val onCloseCard: (() -> Unit)? = null,
    val onGoHere: ((String) -> Unit)? = null,
    val onPointTap: ((String) -> Unit)? = null,
    val fitRoute: Boolean = false,
    val allowCustomPoints: Boolean = true,
    /** Opens the Edit dialog for a saved custom point shown on the point card (custom points only). */
    val onEditCustomPoint: ((String) -> Unit)? = null,
    val topoShown: Boolean = true,
    val navCamera: NavMapCameraConfig? = null,
)

/**
 * Offline-first evacuation map backed by MapLibre Android.
 *
 * Displays:
 * - Offline Protomaps basemap (land, water, parks, roads, buildings, labels)
 *   read from the pack's basemap.pmtiles, with the pack's glyphs and sprites
 * - Tsunami hazard zones, hidden until the corner eye button shows them (same as web)
 * - Official evacuation points and user custom points
 * - Active route polyline when routing
 * - Long-press gesture to add a custom evacuation point with crosshair fine-tuning
 *   and 2-step confirmation whenever the spot lies inside a tsunami hazard zone.
 */
@Composable
fun MapScreen(
    loadedPack: LoadedAreaPack?,
    customPoints: List<CustomEvacPoint>,
    activeRoute: RouteResult.Ok?,
    onSaveCustomPoint: (name: String, location: LngLat, reason: DangerZoneReason?) -> Unit,
    chrome: MapChrome = MapChrome(),
) {
    val context = LocalContext.current
    val lifecycleOwner = LocalLifecycleOwner.current
    var flow by remember { mutableStateOf(CustomPointFlowState()) }
    var mapRef by remember { mutableStateOf<MapLibreMap?>(null) }
    var northUp by remember { mutableStateOf(true) }

    // Start the loopback-only tile server for the loaded pack's folder. It reads
    // basemap.pmtiles, glyphs and sprites straight from the verified local pack,
    // so the basemap works with no internet. Restarted when the pack folder changes.
    val packDirPath = loadedPack?.packDir?.absolutePath
    val tileServer = remember(packDirPath) {
        loadedPack?.packDir?.let { dir -> runCatching { OfflinePackTileServer(dir) }.getOrNull() }
    }
    DisposableEffect(tileServer) {
        onDispose { tileServer?.close() }
    }
    LaunchedEffect(chrome.navCamera == null) {
        if (chrome.navCamera == null) {
            mapRef?.let { m ->
                val cur = m.cameraPosition
                if (cur.tilt > 0.1 || cur.bearing != 0.0) {
                    val flat = CameraPosition.Builder()
                        .target(cur.target)
                        .zoom(cur.zoom)
                        .tilt(0.0)
                        .bearing(0.0)
                        .padding(0.0, 0.0, 0.0, 0.0)
                        .build()
                    runCatching { m.animateCamera(CameraUpdateFactory.newCameraPosition(flat), 250) }
                }
            }
        }
    }
    // Which pack style has been applied, so switching packs rebuilds the style.
    var appliedStyleKey by remember { mutableStateOf<String?>(null) }
    // Loopback base URL only when the pack really contains a readable basemap archive.
    val basemapBaseUrl = tileServer?.takeIf { it.hasBasemap }?.baseUrl
    val styleKey = (packDirPath ?: "none") + "|" + (basemapBaseUrl ?: "nobasemap")

    val mapView = remember {
        MapLibre.getInstance(context)
        MapView(context).apply { onCreate(null) }
    }

    DisposableEffect(lifecycleOwner, mapView) {
        val observer = LifecycleEventObserver { _, event ->
            when (event) {
                Lifecycle.Event.ON_START -> mapView.onStart()
                Lifecycle.Event.ON_RESUME -> mapView.onResume()
                Lifecycle.Event.ON_PAUSE -> mapView.onPause()
                Lifecycle.Event.ON_STOP -> mapView.onStop()
                Lifecycle.Event.ON_DESTROY -> mapView.onDestroy()
                else -> Unit
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose {
            lifecycleOwner.lifecycle.removeObserver(observer)
        }
    }

    // Latest chrome for map listeners registered once with the style.
    val chromeRef = remember { mutableStateOf(chrome) }
    chromeRef.value = chrome
    val flowRef = remember { mutableStateOf(flow) }
    flowRef.value = flow

    // Frame the route once when navigation opens, and centre on a focused point.
    var framedRoute by remember(activeRoute) { mutableStateOf(false) }
    LaunchedEffect(chrome.focus, mapRef, appliedStyleKey) {
        val f = chrome.focus ?: return@LaunchedEffect
        mapRef?.animateCamera(CameraUpdateFactory.newLatLngZoom(LatLng(f.lat, f.lng), 15.0))
    }

    Box(modifier = Modifier.fillMaxSize()) {
        AndroidView(
            factory = { mapView },
            modifier = Modifier.fillMaxSize(),
            update = { view ->
                view.getMapAsync { map ->
                    mapRef = map
                    val center = loadedPack?.manifest?.bounds?.let { b ->
                        LatLng((b.south + b.north) / 2.0, (b.west + b.east) / 2.0)
                    } ?: LatLng(45.993, -123.922)

                    if (map.style == null || appliedStyleKey != styleKey) {
                        appliedStyleKey = styleKey
                        // Full offline style: Protomaps light basemap layers fed from the
                        // pack's basemap.pmtiles through the loopback server, plus the
                        // pack glyphs (Noto Sans) and sprites, and the evacuation overlays
                        // (tsunami zones, computed route, safe points).
                        val offlineStyle = OfflineMapStyle.build(basemapBaseUrl)
                        map.setStyle(Style.Builder().fromJson(offlineStyle)) { style ->
                            applyPackLayers(style, loadedPack, customPoints, activeRoute, chromeRef.value)
                        }
                        map.cameraPosition = CameraPosition.Builder().target(center).zoom(12.0).build()

                        map.addOnMapLongClickListener { latLng ->
                            if (!chromeRef.value.allowCustomPoints) return@addOnMapLongClickListener false
                            val pt = LngLat(latLng.longitude, latLng.latitude)
                            flow = flow.open(pt, loadedPack?.zones)
                            true
                        }
                        map.uiSettings.isCompassEnabled = false
                        map.addOnCameraMoveStartedListener { reason ->
                            if (reason == MapLibreMap.OnCameraMoveStartedListener.REASON_API_GESTURE) {
                                chromeRef.value.navCamera?.onUserPan?.invoke()
                            }
                        }
                        map.addOnCameraIdleListener {
                            if (flow.step == CustomPointStep.ADJUST) {
                                val t = map.cameraPosition.target ?: return@addOnCameraIdleListener
                                flow = flow.moveCrosshair(LngLat(t.longitude, t.latitude), loadedPack?.zones)
                            }
                        }
                        map.addOnMapClickListener { latLng ->
                            val tap = chromeRef.value.onPointTap ?: return@addOnMapClickListener false
                            if (flowRef.value.step != CustomPointStep.IDLE) return@addOnMapClickListener false
                            val screen = map.projection.toScreenLocation(latLng)
                            val hits = map.queryRenderedFeatures(screen, "evacup-points-circle", "evacup-custom-circle")
                            val id = hits.firstOrNull()?.getStringProperty("pid") ?: return@addOnMapClickListener false
                            tap(id)
                            true
                        }
                    } else {
                        map.style?.let { applyPackLayers(it, loadedPack, customPoints, activeRoute, chromeRef.value) }
                    }
                    val navCam = chrome.navCamera
                    if (navCam != null) {
                        if (navCam.follow) {
                            val targetPos = chrome.deviceLocation ?: activeRoute?.coordinates?.firstOrNull()
                            if (targetPos != null) {
                                val topPad = NavCameraMath.carTopPaddingPx(mapView.height.coerceAtLeast(600), navCam.orientationMode)
                                val cam = if (navCam.orientationMode == NavOrientationMode.HEADING_UP) {
                                    CameraPosition.Builder()
                                        .target(LatLng(targetPos.lat, targetPos.lng))
                                        .zoom(NavCameraMath.FOLLOW_ZOOM)
                                        .tilt(NavCameraMath.HEADING_UP_PITCH_DEG)
                                        .bearing(NavCameraMath.normalizeBearing(navCam.bearingDeg))
                                        .padding(0.0, topPad.toDouble(), 0.0, 0.0)
                                        .build()
                                } else {
                                    CameraPosition.Builder()
                                        .target(LatLng(targetPos.lat, targetPos.lng))
                                        .zoom(NavCameraMath.NORTH_UP_ZOOM)
                                        .tilt(0.0)
                                        .bearing(0.0)
                                        .padding(0.0, 0.0, 0.0, 0.0)
                                        .build()
                                }
                                runCatching { map.animateCamera(CameraUpdateFactory.newCameraPosition(cam), 350) }
                            }
                        }
                    } else if (chrome.fitRoute && !framedRoute && activeRoute != null && activeRoute.coordinates.size >= 2) {
                        framedRoute = true
                        val b = LatLngBounds.Builder()
                        activeRoute.coordinates.forEach { b.include(LatLng(it.lat, it.lng)) }
                        runCatching { map.animateCamera(CameraUpdateFactory.newLatLngBounds(b.build(), 90)) }
                    }
                }
            },
        )

        // Top row: optional Back chip (when opened from Points or Home) and the area chip.
        Row(
            modifier = Modifier
                .align(Alignment.TopStart)
                .padding(top = 12.dp, start = 12.dp, end = 72.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            if (chrome.backLabel != null && chrome.onBack != null) {
                Row(
                    modifier = Modifier
                        .clip(RoundedCornerShape(24.dp))
                        .background(WebColors.Paper)
                        .border(2.dp, WebColors.Navy, RoundedCornerShape(24.dp))
                        .clickable(role = Role.Button, onClick = chrome.onBack)
                        .padding(horizontal = 12.dp, vertical = 8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = chrome.backLabel, tint = WebColors.Navy, modifier = Modifier.size(22.dp))
                    Spacer(Modifier.width(4.dp))
                    Text("Back", color = WebColors.Navy, fontWeight = FontWeight.ExtraBold, fontSize = 17.sp)
                }
            }
            if (chrome.areaLabel != null) {
                Row(
                    modifier = Modifier
                        .clip(RoundedCornerShape(24.dp))
                        .background(WebColors.Paper)
                        .border(2.dp, WebColors.Navy, RoundedCornerShape(24.dp))
                        .clickable(enabled = chrome.onAreaChip != null, role = Role.Button) { chrome.onAreaChip?.invoke() }
                        .padding(horizontal = 14.dp, vertical = 6.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Column {
                        Text(chrome.areaLabel, color = WebColors.Navy, fontWeight = FontWeight.ExtraBold, fontSize = 17.sp)
                        if (chrome.areaSource.isNotBlank()) {
                            Text(chrome.areaSource, color = WebColors.InkSoft, fontWeight = FontWeight.SemiBold, fontSize = 13.sp)
                        }
                    }
                    Spacer(Modifier.width(6.dp))
                    Text("▾", color = WebColors.Navy, fontSize = 18.sp)
                }
            }
        }

        // Corner eye button: shows or hides the danger zone (hidden by default).
        if (chrome.onToggleDangerZone != null) {
            Box(
                modifier = Modifier
                    .align(Alignment.TopEnd)
                    .padding(top = 12.dp, end = 12.dp),
            ) {
                MapRoundButton(
                    contentDescription = if (chrome.dangerZoneShown) "Hide danger zone" else "Show danger zone",
                    onClick = chrome.onToggleDangerZone,
                ) {
                    EyeIcon(slashed = chrome.dangerZoneShown)
                }
            }
        }

        // Legend under the area chip while the danger zone is shown.
        if (chrome.dangerZoneShown && chrome.onToggleDangerZone != null) {
            Column(
                modifier = Modifier
                    .align(Alignment.TopStart)
                    .padding(top = 70.dp, start = 12.dp)
                    .clip(RoundedCornerShape(10.dp))
                    .background(WebColors.Paper.copy(alpha = 0.94f))
                    .border(1.dp, WebColors.Line, RoundedCornerShape(10.dp))
                    .padding(horizontal = 10.dp, vertical = 8.dp),
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                LegendRow(Color(0xFFF2B134), Color(0xFFA8641A), chrome.zoneLegendLabel, circle = false)
                LegendRow(Color(0xFF2C5034), Color.White, "Evacuation points", circle = true)
            }
        }

        if (flow.step == CustomPointStep.ADJUST) {
            Icon(
                imageVector = Icons.Default.GpsFixed,
                contentDescription = "Crosshair",
                tint = EvacColors.GoNowRed,
                modifier = Modifier
                    .align(Alignment.Center)
                    .size(40.dp),
            )
            Box(
                modifier = Modifier
                    .align(Alignment.TopCenter)
                    .padding(top = 70.dp)
                    .clip(RoundedCornerShape(20.dp))
                    .background(WebColors.Paper.copy(alpha = 0.94f))
                    .padding(horizontal = 14.dp, vertical = 8.dp),
            ) {
                Text("Pan map to fine-tune evacuation point", color = WebColors.Navy, fontSize = 14.sp)
            }
        }

        // Bottom-right: in navigation mode show Re-center (when panned) + Heading up / North up pill;
        // in browse mode show Locate and Compass buttons.
        val navCamUi = chrome.navCamera
        if (navCamUi != null) {
            Column(
                modifier = Modifier
                    .align(Alignment.BottomEnd)
                    .padding(end = 12.dp, bottom = 20.dp),
                horizontalAlignment = Alignment.End,
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                if (!navCamUi.follow) {
                    Row(
                        modifier = Modifier
                            .clip(RoundedCornerShape(22.dp))
                            .background(WebColors.Paper)
                            .border(2.dp, WebColors.Navy, RoundedCornerShape(22.dp))
                            .clickable(role = Role.Button, onClick = navCamUi.onRecenter)
                            .padding(horizontal = 14.dp, vertical = 10.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Icon(Icons.Default.MyLocation, contentDescription = null, tint = WebColors.Navy, modifier = Modifier.size(20.dp))
                        Spacer(Modifier.width(6.dp))
                        Text("Re-center", color = WebColors.Navy, fontWeight = FontWeight.ExtraBold, fontSize = 14.sp)
                    }
                }
                val isHeadingUp = navCamUi.orientationMode == NavOrientationMode.HEADING_UP
                Row(
                    modifier = Modifier
                        .clip(RoundedCornerShape(22.dp))
                        .background(if (isHeadingUp) WebColors.Navy else WebColors.Paper)
                        .border(2.dp, WebColors.Navy, RoundedCornerShape(22.dp))
                        .clickable(role = Role.Button, onClick = navCamUi.onToggleOrientation)
                        .padding(horizontal = 14.dp, vertical = 10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Icon(
                        if (isHeadingUp) Icons.Default.Navigation else Icons.Default.Explore,
                        contentDescription = null,
                        tint = if (isHeadingUp) WebColors.Paper else WebColors.Navy,
                        modifier = Modifier.size(20.dp),
                    )
                    Spacer(Modifier.width(6.dp))
                    Text(
                        if (isHeadingUp) "Heading up" else "North up",
                        color = if (isHeadingUp) WebColors.Paper else WebColors.Navy,
                        fontWeight = FontWeight.ExtraBold,
                        fontSize = 14.sp,
                    )
                }
            }
        } else if (chrome.onLocate != null || chrome.onToggleDangerZone != null) {
            Column(
                modifier = Modifier
                    .align(Alignment.BottomEnd)
                    .padding(end = 12.dp, bottom = if (chrome.card != null) 250.dp else 28.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                if (chrome.onLocate != null) {
                    MapRoundButton("Show my location", onClick = {
                        chrome.deviceLocation?.let { loc ->
                            mapRef?.animateCamera(CameraUpdateFactory.newLatLngZoom(LatLng(loc.lat, loc.lng), 15.0))
                        }
                        chrome.onLocate.invoke()
                    }) {
                        Icon(Icons.Default.MyLocation, contentDescription = null, tint = WebColors.Navy, modifier = Modifier.size(24.dp))
                    }
                }
                MapRoundButton("Compass", onClick = {
                    mapRef?.let { m ->
                        m.animateCamera(CameraUpdateFactory.bearingTo(0.0))
                        northUp = true
                    }
                }) {
                    CompassIcon()
                }
            }
        }

        // Bottom-left credit, opens About.
        if (chrome.onCredit != null) {
            Box(
                modifier = Modifier
                    .align(Alignment.BottomStart)
                    .padding(start = 6.dp, bottom = 4.dp)
                    .clip(RoundedCornerShape(4.dp))
                    .background(WebColors.Paper.copy(alpha = 0.8f))
                    .clickable(role = Role.Button, onClick = chrome.onCredit)
                    .padding(horizontal = 4.dp, vertical = 2.dp),
            ) {
                Text("© OpenStreetMap contributors", color = WebColors.Navy, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
            }
        }

        // Point card.
        val card = chrome.card
        if (card != null && flow.step == CustomPointStep.IDLE) {
            Column(
                modifier = Modifier
                    .align(Alignment.BottomCenter)
                    .fillMaxWidth()
                    .padding(12.dp)
                    .clip(RoundedCornerShape(16.dp))
                    .background(WebColors.Paper)
                    .border(2.dp, WebColors.Navy, RoundedCornerShape(16.dp))
                    .padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(card.name, color = WebColors.Navy, fontWeight = FontWeight.ExtraBold, fontSize = 22.sp, modifier = Modifier.weight(1f))
                    // Small Edit button on a custom point's info card, so editing never needs a long press.
                    if (card.custom && chrome.onEditCustomPoint != null) {
                        SmallEditButton(card.name, onClick = { chrome.onEditCustomPoint.invoke(card.id) })
                    }
                    Icon(
                        Icons.Default.Close,
                        contentDescription = "Close",
                        tint = WebColors.Navy,
                        modifier = Modifier
                            .size(28.dp)
                            .clickable(role = Role.Button) { chrome.onCloseCard?.invoke() },
                    )
                }
                for (line in card.detailLines) Text(line, color = WebColors.Navy, fontSize = 16.sp, lineHeight = 21.sp)
                if (card.distanceText.isNotBlank()) {
                    Text(card.distanceText + " · straight line", color = WebColors.Navy, fontWeight = FontWeight.SemiBold, fontSize = 16.sp)
                }
                if (card.inZone) HazardTag()
                if (card.custom) Text("My point · Not official", color = WebColors.InkSoft, fontWeight = FontWeight.SemiBold, fontSize = 15.sp)
                if (chrome.onGoHere != null) {
                    Spacer(Modifier.size(4.dp))
                    NavyButton("Go here", onClick = { chrome.onGoHere.invoke(card.id) }, leading = Icons.Default.ArrowUpward)
                }
            }
        }

        // Bottom sheet for custom evacuation point creation & 2-step hazard confirmation.
        if (flow.step != CustomPointStep.IDLE) {
            CustomPointSheet(
                state = flow,
                onNameChange = { flow = flow.copy(name = it) },
                onAdjust = {
                    flow = flow.startAdjust()
                    // The crosshair is drawn at the centre of the map, and once the user pans, the
                    // candidate point becomes that centre. So adjusting must start with the map
                    // centred on the spot the user long-pressed; otherwise the crosshair sits on
                    // whatever happened to be at screen centre, and the first pan would swap the
                    // chosen spot for that unrelated place (and its hazard status).
                    flow.location?.let { loc ->
                        mapRef?.let { m ->
                            val cur = m.cameraPosition
                            val cam = CameraPosition.Builder(cur).target(LatLng(loc.lat, loc.lng)).build()
                            runCatching { m.animateCamera(CameraUpdateFactory.newCameraPosition(cam), 300) }
                        }
                    }
                },
                onProceed = { flow = flow.proceedFromSelection() },
                onConfirmWarn1 = { flow = flow.confirmWarning1() },
                onReasonChange = { flow = flow.chooseDangerZoneReason(it) },
                onFinalSave = {
                    val loc = flow.location
                    // The second danger-zone warning cannot save until a reason is picked.
                    if (loc != null && flow.finalSaveEnabled) {
                        onSaveCustomPoint(flow.name, loc, if (flow.step == CustomPointStep.WARN_2) flow.dangerZoneReason else null)
                        flow = flow.cancel()
                    }
                },
                onCancel = { flow = flow.cancel() },
                modifier = Modifier
                    .align(Alignment.BottomCenter)
                    .fillMaxWidth()
                    .padding(12.dp),
            )
        }
    }
}

@Composable
private fun LegendRow(fill: Color, stroke: Color, label: String, circle: Boolean) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Box(
            modifier = Modifier
                .size(16.dp)
                .clip(if (circle) androidx.compose.foundation.shape.CircleShape else RoundedCornerShape(3.dp))
                .background(fill)
                .border(1.5.dp, stroke, if (circle) androidx.compose.foundation.shape.CircleShape else RoundedCornerShape(3.dp)),
        )
        Spacer(Modifier.width(6.dp))
        Text(label, color = WebColors.Navy, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
    }
}

/** Eye (tap to show) or eye with slash (tap to hide), drawn to match the web corner button. */
@Composable
fun EyeIcon(slashed: Boolean) {
    androidx.compose.foundation.Canvas(modifier = Modifier.size(24.dp)) {
        val w = size.width
        val h = size.height
        val stroke = androidx.compose.ui.graphics.drawscope.Stroke(width = w * 0.09f, cap = androidx.compose.ui.graphics.StrokeCap.Round)
        val path = androidx.compose.ui.graphics.Path().apply {
            moveTo(w * 0.05f, h * 0.5f)
            cubicTo(w * 0.25f, h * 0.18f, w * 0.75f, h * 0.18f, w * 0.95f, h * 0.5f)
            cubicTo(w * 0.75f, h * 0.82f, w * 0.25f, h * 0.82f, w * 0.05f, h * 0.5f)
        }
        drawPath(path, WebColors.Navy, style = stroke)
        drawCircle(WebColors.Navy, radius = w * 0.13f, center = androidx.compose.ui.geometry.Offset(w / 2, h / 2))
        if (slashed) drawLine(WebColors.Navy, androidx.compose.ui.geometry.Offset(w * 0.1f, h * 0.1f), androidx.compose.ui.geometry.Offset(w * 0.9f, h * 0.9f), strokeWidth = w * 0.09f)
    }
}

@Composable
fun CompassIcon() {
    androidx.compose.foundation.Canvas(modifier = Modifier.size(26.dp)) {
        val w = size.width
        val h = size.height
        val north = androidx.compose.ui.graphics.Path().apply {
            moveTo(w * 0.5f, h * 0.05f); lineTo(w * 0.67f, h * 0.55f); lineTo(w * 0.5f, h * 0.46f); lineTo(w * 0.33f, h * 0.55f); close()
        }
        val south = androidx.compose.ui.graphics.Path().apply {
            moveTo(w * 0.5f, h * 0.95f); lineTo(w * 0.33f, h * 0.45f); lineTo(w * 0.5f, h * 0.54f); lineTo(w * 0.67f, h * 0.45f); close()
        }
        drawPath(north, Color(0xFFC1121F))
        drawPath(south, WebColors.Navy)
    }
}

@Composable
private fun CustomPointSheet(
    state: CustomPointFlowState,
    onNameChange: (String) -> Unit,
    onAdjust: () -> Unit,
    onProceed: () -> Unit,
    onConfirmWarn1: () -> Unit,
    onReasonChange: (DangerZoneReason?) -> Unit,
    onFinalSave: () -> Unit,
    onCancel: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Card(
        modifier = modifier,
        shape = RoundedCornerShape(16.dp),
        colors = CardDefaults.cardColors(containerColor = EvacColors.Surface),
        border = BorderStroke(2.dp, if (state.requiresHazardWarnings) EvacColors.GoNowRed else EvacColors.SafeGreen),
    ) {
        // Scrolls when the screen is short (small phones, 3-button nav) so the reason dropdown and
        // the Save/Cancel buttons are never clipped.
        Column(
            modifier = Modifier.verticalScroll(rememberScrollState()).padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            val onBorder = state.borderPlacement == OfficialPointHazard.Placement.BORDER
            val zoneBadge = when (state.zoneStatus) {
                // A border spot is inside the polygon but within 10 m of safe ground: allowed.
                ZoneStatus.INSIDE -> if (onBorder) "On safe-zone border (allowed)" else "WARNING: Inside Tsunami Hazard Zone"
                ZoneStatus.UNKNOWN -> "WARNING: Hazard Zone Unknown (treated as unsafe)"
                ZoneStatus.NEAR -> "Outside hazard zone (near boundary)"
                ZoneStatus.OUTSIDE -> "Outside mapped tsunami hazard zone"
            }
            Text(
                text = zoneBadge,
                color = if (state.requiresHazardWarnings) EvacColors.GoNowRed else EvacColors.SafeGreen,
                fontWeight = FontWeight.Bold,
                style = MaterialTheme.typography.titleMedium,
            )

            when (state.step) {
                CustomPointStep.MENU, CustomPointStep.ADJUST -> {
                    OutlinedTextField(
                        value = state.name,
                        onValueChange = onNameChange,
                        label = { Text("Point name") },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth(),
                    )
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth()) {
                        if (state.step == CustomPointStep.MENU) {
                            OutlinedButton(onClick = onAdjust, modifier = Modifier.weight(1f)) {
                                Text("Adjust location")
                            }
                        }
                        Button(onClick = onProceed, modifier = Modifier.weight(1f)) {
                            Text("Set as evacuation point")
                        }
                    }
                    OutlinedButton(onClick = onCancel, modifier = Modifier.fillMaxWidth()) {
                        Text("Cancel")
                    }
                }
                CustomPointStep.CONFIRM -> {
                    Text(
                        text = if (onBorder) {
                            "This spot is on the safe-zone border (within 10 m of safe ground). It will be available for automatic GO NOW evacuation routing."
                        } else {
                            "This spot is outside the mapped tsunami hazard zone. It will be available for automatic GO NOW evacuation routing."
                        },
                        style = MaterialTheme.typography.bodyMedium,
                    )
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth()) {
                        OutlinedButton(onClick = onCancel, modifier = Modifier.weight(1f)) { Text("Cancel") }
                        Button(
                            onClick = onFinalSave,
                            modifier = Modifier.weight(1f),
                            colors = ButtonDefaults.buttonColors(containerColor = EvacColors.SafeGreen),
                        ) { Text("Save Point") }
                    }
                }
                CustomPointStep.WARN_1 -> {
                    Text(
                        text = "Confirmation 1 of 2: This location is inside (or not verified outside) a tsunami hazard zone. GO NOW will NEVER automatically route you here. Are you sure you want to continue?",
                        style = MaterialTheme.typography.bodyMedium,
                        color = EvacColors.GoNowRed,
                    )
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth()) {
                        OutlinedButton(onClick = onCancel, modifier = Modifier.weight(1f)) { Text("Cancel") }
                        Button(
                            onClick = onConfirmWarn1,
                            modifier = Modifier.weight(1f),
                            colors = ButtonDefaults.buttonColors(containerColor = EvacColors.GoAmber),
                        ) { Text("Continue Anyway") }
                    }
                }
                CustomPointStep.WARN_2 -> {
                    Text(
                        text = "Confirmation 2 of 2 (Final): Saving a point inside a tsunami hazard zone is unsafe during an evacuation. Save this point anyway?",
                        style = MaterialTheme.typography.bodyMedium,
                        fontWeight = FontWeight.Bold,
                        color = EvacColors.GoNowRed,
                    )
                    // Sean (Dec 21, 2026): before the final confirm is enabled, the user must pick a
                    // reason: Evacuation Structure, Evacuation Berms, or Map Is Incorrect.
                    DangerZoneReasonDropdown(selected = state.dangerZoneReason, onSelect = onReasonChange)
                    if (state.dangerZoneReason == null) {
                        Text("Choose a reason to enable saving.", color = EvacColors.GoNowRed, fontSize = 14.sp)
                    }
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth()) {
                        OutlinedButton(onClick = onCancel, modifier = Modifier.weight(1f)) { Text("Cancel") }
                        Button(
                            onClick = onFinalSave,
                            enabled = state.finalSaveEnabled,
                            modifier = Modifier.weight(1f),
                            colors = ButtonDefaults.buttonColors(containerColor = EvacColors.GoNowRed),
                        ) { Text("Save Anyway") }
                    }
                }
                CustomPointStep.IDLE -> Unit
            }
        }
    }
}

private fun setVisible(style: Style, layerId: String, visible: Boolean) {
    style.getLayer(layerId)?.setProperties(PropertyFactory.visibility(if (visible) Property.VISIBLE else Property.NONE))
}

private fun applyPackLayers(
    style: Style,
    pack: LoadedAreaPack?,
    customPoints: List<CustomEvacPoint>,
    activeRoute: RouteResult.Ok?,
    chrome: MapChrome,
) {
    upsertGeoJsonSource(style, "evacup-zones", buildZonesGeoJson(pack))
    if (style.getLayer("evacup-zones-fill") == null) {
        style.addLayer(
            FillLayer("evacup-zones-fill", "evacup-zones").withProperties(
                PropertyFactory.fillColor(AndroidColor.parseColor("#DC2626")),
                PropertyFactory.fillOpacity(0.24f),
            )
        )
    }
    // Web colours: amber hazard fill (lighter so streets still read) with a brown outline.
    style.getLayer("evacup-zones-fill")?.setProperties(
        PropertyFactory.fillColor(
            Expression.match(
                Expression.get("tsunamiSource"),
                Expression.literal("#f2b134"),
                Expression.stop("distant", "#e8812a"),
                Expression.stop("local", "#f2b134"),
            ),
        ),
        PropertyFactory.fillOpacity(0.2f),
    )
    style.getLayer("evacup-zones-line")?.setProperties(
        PropertyFactory.lineColor(AndroidColor.parseColor("#a8641a")),
        PropertyFactory.lineWidth(2.0f),
    )
    // Sean 2026-12-04: hazard zone overlay hidden until the corner eye button shows it.
    setVisible(style, "evacup-zones-fill", chrome.dangerZoneShown)
    setVisible(style, "evacup-zones-line", chrome.dangerZoneShown)

    // The web map does not draw the pack's routes.json lines, so they stay hidden here too.
    setVisible(style, "evacup-evac-routes-casing", false)
    setVisible(style, "evacup-evac-routes-line", false)

    upsertGeoJsonSource(style, "evacup-route", buildRouteGeoJson(activeRoute))
    if (style.getLayer("evacup-route-casing") == null && style.getLayer("evacup-route-line") != null) {
        style.addLayerBelow(
            LineLayer("evacup-route-casing", "evacup-route").withProperties(
                PropertyFactory.lineColor(AndroidColor.WHITE),
                PropertyFactory.lineWidth(10.0f),
                PropertyFactory.lineCap(Property.LINE_CAP_ROUND),
                PropertyFactory.lineJoin(Property.LINE_JOIN_ROUND),
            ),
            "evacup-route-line",
        )
    }
    style.getLayer("evacup-route-line")?.setProperties(
        PropertyFactory.lineColor(AndroidColor.parseColor("#0b2c4b")),
        PropertyFactory.lineWidth(6.0f),
    )

    upsertGeoJsonSource(style, "evacup-points", buildPointsGeoJson(pack, emptyList()))
    style.getLayer("evacup-points-circle")?.setProperties(
        PropertyFactory.circleColor(AndroidColor.parseColor("#2c5034")),
    )
    upsertGeoJsonSource(style, "evacup-custom", buildCustomGeoJson(customPoints, pack?.zones))
    if (style.getLayer("evacup-custom-circle") == null) {
        style.addLayer(
            CircleLayer("evacup-custom-circle", "evacup-custom").withProperties(
                PropertyFactory.circleRadius(8.0f),
                PropertyFactory.circleColor(
                    Expression.switchCase(
                        Expression.eq(Expression.get("inZone"), Expression.literal(true)),
                        Expression.color(AndroidColor.parseColor("#c1121f")),
                        Expression.color(AndroidColor.parseColor("#6a1b9a")),
                    ),
                ),
                PropertyFactory.circleStrokeWidth(3.0f),
                PropertyFactory.circleStrokeColor(AndroidColor.WHITE),
            ),
        )
        style.addLayer(
            SymbolLayer("evacup-custom-label", "evacup-custom").withProperties(
                PropertyFactory.textField(Expression.get("label")),
                PropertyFactory.textFont(arrayOf("Noto Sans Regular")),
                PropertyFactory.textSize(12f),
                PropertyFactory.textOffset(arrayOf(0f, 1.2f)),
                PropertyFactory.textAnchor(Property.TEXT_ANCHOR_TOP),
                PropertyFactory.textOptional(true),
                PropertyFactory.textColor(AndroidColor.parseColor("#3b0a57")),
                PropertyFactory.textHaloColor(AndroidColor.WHITE),
                PropertyFactory.textHaloWidth(2f),
            ),
        )
    }

    // Focused point ring + label (point opened from the Points tab).
    val focus = chrome.card
    upsertGeoJsonSource(style, "evacup-focus", buildFocusGeoJson(focus))
    if (style.getLayer("evacup-focus-ring") == null) {
        style.addLayer(
            CircleLayer("evacup-focus-ring", "evacup-focus").withProperties(
                PropertyFactory.circleRadius(13.0f),
                PropertyFactory.circleColor(AndroidColor.TRANSPARENT),
                PropertyFactory.circleStrokeWidth(3.0f),
                PropertyFactory.circleStrokeColor(AndroidColor.parseColor("#0b2c4b")),
            ),
        )
        style.addLayer(
            SymbolLayer("evacup-focus-label", "evacup-focus").withProperties(
                PropertyFactory.textField(Expression.get("name")),
                PropertyFactory.textFont(arrayOf("Noto Sans Regular")),
                PropertyFactory.textSize(13f),
                PropertyFactory.textOffset(arrayOf(0f, 1.4f)),
                PropertyFactory.textAnchor(Property.TEXT_ANCHOR_TOP),
                PropertyFactory.textColor(AndroidColor.parseColor("#0b2c4b")),
                PropertyFactory.textHaloColor(AndroidColor.WHITE),
                PropertyFactory.textHaloWidth(2f),
            ),
        )
    }

    // Current location dot.
    upsertGeoJsonSource(style, "evacup-me", buildFocusGeoJson(chrome.deviceLocation?.let { MapPointCard("me", "", it, emptyList(), "", false, false) }))
    if (style.getLayer("evacup-me-dot") == null) {
        style.addLayer(
            CircleLayer("evacup-me-dot", "evacup-me").withProperties(
                PropertyFactory.circleRadius(8.0f),
                PropertyFactory.circleColor(AndroidColor.parseColor("#0b9ac6")),
                PropertyFactory.circleStrokeWidth(3.0f),
                PropertyFactory.circleStrokeColor(AndroidColor.WHITE),
            ),
        )
    }
}

private fun upsertGeoJsonSource(style: Style, id: String, geoJson: String) {
    val existing = style.getSourceAs<GeoJsonSource>(id)
    if (existing != null) {
        existing.setGeoJson(geoJson)
    } else {
        style.addSource(GeoJsonSource(id, geoJson))
    }
}

private fun geometryJson(g: AreaGeometry): JsonValue = when (g) {
    is AreaGeometry.Polygon -> Json.obj(
        "type" to Json.str("Polygon"),
        "coordinates" to Json.arr(g.coordinates.map { ring ->
            Json.arr(ring.map { pt -> Json.arr(listOf(Json.num(pt.lng), Json.num(pt.lat))) })
        }),
    )
    is AreaGeometry.MultiPolygon -> Json.obj(
        "type" to Json.str("MultiPolygon"),
        "coordinates" to Json.arr(g.coordinates.map { poly ->
            Json.arr(poly.map { ring ->
                Json.arr(ring.map { pt -> Json.arr(listOf(Json.num(pt.lng), Json.num(pt.lat))) })
            })
        }),
    )
}

private fun buildZonesGeoJson(pack: LoadedAreaPack?): String {
    val features = pack?.zones?.zones?.filter { it.hazard == "tsunami" && it.outsideHazard != true }?.map { z ->
        Json.obj(
            "type" to Json.str("Feature"),
            "properties" to Json.obj(
                "name" to Json.str(z.name ?: z.id),
                "tsunamiSource" to Json.str(z.tsunamiSource ?: ""),
            ),
            "geometry" to geometryJson(z.geometry),
        )
    } ?: emptyList()
    return Json.stringify(Json.obj("type" to Json.str("FeatureCollection"), "features" to Json.arr(features)))
}

private fun pointFeature(id: String, name: String, loc: LngLat, extra: List<Pair<String, JsonValue>> = emptyList()): JsonValue = Json.obj(
    "type" to Json.str("Feature"),
    "properties" to Json.obj(*(listOf("pid" to Json.str(id), "name" to Json.str(name)) + extra).toTypedArray()),
    "geometry" to Json.obj(
        "type" to Json.str("Point"),
        "coordinates" to Json.arr(listOf(Json.num(loc.lng), Json.num(loc.lat))),
    ),
)

private fun buildPointsGeoJson(pack: LoadedAreaPack?, customPoints: List<CustomEvacPoint>): String {
    val official = pack?.safePoints?.map { sp -> pointFeature(sp.id, sp.name ?: sp.id, sp.coordinates) } ?: emptyList()
    val custom = customPoints.map { cp -> pointFeature("custom-" + cp.id, cp.name, cp.coordinates) }
    return Json.stringify(Json.obj("type" to Json.str("FeatureCollection"), "features" to Json.arr(official + custom)))
}

private fun buildCustomGeoJson(customPoints: List<CustomEvacPoint>, zones: ZoneSet?): String {
    val custom = customPoints.map { cp ->
        // A border point is allowed, even if an older build saved it with insideHazardZone = true.
        val inZone = cp.insideHazardZone &&
            OfficialPointHazard.classify(cp.coordinates, zones).placement != OfficialPointHazard.Placement.BORDER
        pointFeature(
            "custom-" + cp.id,
            cp.name,
            cp.coordinates,
            listOf(
                "inZone" to Json.bool(inZone),
                "label" to Json.str(cp.name + if (inZone) " (in hazard zone)" else ""),
            ),
        )
    }
    return Json.stringify(Json.obj("type" to Json.str("FeatureCollection"), "features" to Json.arr(custom)))
}

private fun buildFocusGeoJson(card: MapPointCard?): String {
    val features = if (card != null) listOf(pointFeature(card.id, card.name, card.location)) else emptyList()
    return Json.stringify(Json.obj("type" to Json.str("FeatureCollection"), "features" to Json.arr(features)))
}

private fun buildRouteGeoJson(route: RouteResult.Ok?): String {
    val features = if (route != null && route.coordinates.size >= 2) {
        listOf(
            Json.obj(
                "type" to Json.str("Feature"),
                "properties" to Json.obj(),
                "geometry" to Json.obj(
                    "type" to Json.str("LineString"),
                    "coordinates" to Json.arr(route.coordinates.map { pt ->
                        Json.arr(listOf(Json.num(pt.lng), Json.num(pt.lat)))
                    }),
                ),
            )
        )
    } else {
        emptyList()
    }
    return Json.stringify(Json.obj("type" to Json.str("FeatureCollection"), "features" to Json.arr(features)))
}

/** Dropdown on the second danger-zone warning. Starts on the "Select a reason…" placeholder. */
@Composable
private fun DangerZoneReasonDropdown(
    selected: DangerZoneReason?,
    onSelect: (DangerZoneReason?) -> Unit,
) {
    var expanded by remember { mutableStateOf(false) }
    Column(modifier = Modifier.fillMaxWidth()) {
        Text("Why are you saving a point here?", fontWeight = FontWeight.Bold, color = WebColors.Navy, fontSize = 15.sp)
        Box(modifier = Modifier.fillMaxWidth()) {
            OutlinedButton(
                onClick = { expanded = true },
                modifier = Modifier.fillMaxWidth().semantics { contentDescription = "Reason for saving in the danger zone" },
            ) {
                Text(
                    selected?.label ?: DangerZoneReason.PLACEHOLDER,
                    modifier = Modifier.weight(1f),
                    color = if (selected == null) WebColors.InkSoft else WebColors.Navy,
                )
                Text("▾", color = WebColors.Navy)
            }
            DropdownMenu(expanded = expanded, onDismissRequest = { expanded = false }, modifier = Modifier.fillMaxWidth(0.85f)) {
                for (reason in DangerZoneReason.entries) {
                    DropdownMenuItem(
                        text = { Text(reason.label) },
                        onClick = {
                            onSelect(reason)
                            expanded = false
                        },
                    )
                }
            }
        }
    }
}
