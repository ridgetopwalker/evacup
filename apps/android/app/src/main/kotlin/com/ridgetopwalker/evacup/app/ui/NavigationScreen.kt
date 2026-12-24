/*
 * Copyright 2026 RidgetopWalker LLC
 * Licensed under the Apache License, Version 2.0.
 */
package com.ridgetopwalker.evacup.app.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.automirrored.filled.List
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.Map
import androidx.compose.material.icons.filled.Place
import androidx.compose.material.icons.filled.TurnLeft
import androidx.compose.material.icons.filled.TurnRight
import androidx.compose.material.icons.filled.ArrowUpward
import androidx.compose.material.icons.filled.Flag
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material.icons.filled.UTurnLeft
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import com.ridgetopwalker.evacup.app.data.CustomEvacPoint
import com.ridgetopwalker.evacup.app.data.DistanceUnits
import com.ridgetopwalker.evacup.app.data.LoadedAreaPack
import com.ridgetopwalker.evacup.app.data.UiPrefs
import com.ridgetopwalker.evacup.core.LngLat
import com.ridgetopwalker.evacup.core.RouteProgress
import com.ridgetopwalker.evacup.core.RouteResult
import com.ridgetopwalker.evacup.core.RouteStep
import com.ridgetopwalker.evacup.core.router.NavCameraMath
import com.ridgetopwalker.evacup.core.router.NavOrientationMode
import com.ridgetopwalker.evacup.core.router.RerouteStatus

fun maneuverIcon(maneuver: String): ImageVector = when (maneuver) {
    "turn-left" -> Icons.Default.TurnLeft
    "turn-right" -> Icons.Default.TurnRight
    "u-turn" -> Icons.Default.UTurnLeft
    "arrive" -> Icons.Default.Flag
    else -> Icons.Default.ArrowUpward
}

private fun streetOf(step: RouteStep?): String = (step?.name ?: step?.edgeName ?: step?.ref ?: "").trim()

/** Step text as the web directions list shows it: the instruction, plus the street when core left it out. */
fun stepText(step: RouteStep): String {
    val street = streetOf(step)
    val base = step.instruction.trim()
    return if (street.isNotEmpty() && !base.contains(street, ignoreCase = true) && step.maneuver != "arrive") base + " onto " + street else base
}

/**
 * Turn-by-turn screen, laid out like the web app: navy maneuver banner (distance + instruction),
 * Map / Directions switch, the offline map with the route, the guide-only notice on first start,
 * and the bottom Details + "I've arrived" buttons.
 */
@Composable
fun NavigationScreen(
    route: RouteResult.Ok,
    targetName: String,
    progress: RouteProgress?,
    pack: LoadedAreaPack?,
    customPoints: List<CustomEvacPoint>,
    deviceLocation: LngLat?,
    previousLocation: LngLat? = null,
    gpsBearingDeg: Double? = null,
    speedMps: Double? = null,
    rerouteStatus: RerouteStatus = RerouteStatus.IDLE,
    units: DistanceUnits,
    dangerZoneShown: Boolean,
    onToggleDangerZone: () -> Unit,
    mode: String,
    destinationDistanceSummary: String,
    showGuideNotice: Boolean,
    onDismissGuideNotice: () -> Unit,
    onOpenDetails: () -> Unit,
    onChangeDestination: () -> Unit,
    onArrived: () -> Unit,
    onReroute: () -> Unit,
    toast: String?,
) {
    var directionsView by rememberSaveable { mutableStateOf(false) }
    // Default to Heading-Up car perspective with auto-follow enabled on entering navigation.
    var orientationMode by rememberSaveable { mutableStateOf(NavOrientationMode.HEADING_UP) }
    var followCamera by rememberSaveable { mutableStateOf(true) }
    var lastResolvedBearing by rememberSaveable { mutableStateOf(0.0) }
    val currentPos = progress?.snappedPosition ?: deviceLocation ?: route.coordinates.firstOrNull()
    val resolvedBearing = NavCameraMath.resolveNavigationBearing(
        gpsBearingDeg = gpsBearingDeg,
        speedMps = speedMps,
        previousPosition = previousLocation,
        currentPosition = currentPos,
        routeCoordinates = route.coordinates,
        fallbackBearingDeg = lastResolvedBearing,
    ) ?: lastResolvedBearing
    if (resolvedBearing.isFinite()) lastResolvedBearing = resolvedBearing
    val arrived = progress?.arrived == true
    val stepIndex = (progress?.stepIndex ?: 0).coerceIn(0, route.steps.lastIndex.coerceAtLeast(0))
    val currentStep = route.steps.getOrNull(stepIndex)
    // The banner shows the upcoming maneuver: the step after the one in progress.
    val bannerStep = route.steps.getOrNull(if (currentStep?.maneuver == "start") stepIndex + 1 else stepIndex) ?: currentStep
    val bannerDistance = progress?.distanceToNextManeuverM ?: bannerStep?.distanceM ?: 0.0

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(WebColors.Foam),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .background(WebColors.Navy)
                .padding(horizontal = 18.dp, vertical = 14.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Icon(
                maneuverIcon(if (arrived) "arrive" else bannerStep?.maneuver ?: "continue"),
                contentDescription = null,
                tint = WebColors.Foam,
                modifier = Modifier.size(56.dp),
            )
            Spacer(Modifier.width(16.dp))
            Column {
                if (arrived) {
                    Text("You've arrived", color = WebColors.TestBanner, fontWeight = FontWeight.ExtraBold, fontSize = 26.sp)
                    Text(targetName, color = WebColors.Foam, fontWeight = FontWeight.Bold, fontSize = 22.sp)
                } else {
                    val d = UiPrefs.formatDistance(bannerDistance, units)
                    if (d.isNotEmpty()) Text(d, color = WebColors.TestBanner, fontWeight = FontWeight.ExtraBold, fontSize = 26.sp)
                    Text(bannerStep?.let { stepText(it) } ?: "Follow the route", color = WebColors.Foam, fontWeight = FontWeight.ExtraBold, fontSize = 28.sp, lineHeight = 33.sp)
                }
            }
        }
        val showRerouting = !arrived && (rerouteStatus == RerouteStatus.REROUTING || (progress?.offRoute == true && rerouteStatus == RerouteStatus.IDLE))
        val showRerouteFailed = !arrived && rerouteStatus == RerouteStatus.FAILED
        if (showRerouting || showRerouteFailed) {
            Row(
                Modifier
                    .fillMaxWidth()
                    .background(Color(0xFFFBF3E0))
                    .padding(horizontal = 16.dp, vertical = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    if (showRerouting) "Rerouting…" else "Off route — couldn't recalculate yet.",
                    color = WebColors.Navy,
                    fontWeight = FontWeight.Bold,
                    modifier = Modifier.weight(1f),
                )
                if (showRerouteFailed) {
                    Box(Modifier.width(120.dp)) { OutlineNavyButton("Reroute", onReroute) }
                }
            }
        }
        if (!toast.isNullOrBlank() && !showRerouting && !showRerouteFailed) {
            Text(
                toast,
                color = WebColors.Foam,
                fontWeight = FontWeight.Bold,
                modifier = Modifier
                    .fillMaxWidth()
                    .background(WebColors.HillDark)
                    .padding(horizontal = 16.dp, vertical = 8.dp),
            )
        }
        Box(Modifier.weight(1f)) {
            if (!directionsView) {
                MapScreen(
                    loadedPack = pack,
                    customPoints = customPoints,
                    activeRoute = route,
                    onSaveCustomPoint = { _, _, _ -> },
                    chrome = MapChrome(
                        dangerZoneShown = dangerZoneShown,
                        onToggleDangerZone = onToggleDangerZone,
                        deviceLocation = currentPos,
                        onLocate = null,
                        onCredit = null,
                        fitRoute = false,
                        allowCustomPoints = false,
                        navCamera = NavMapCameraConfig(
                            orientationMode = orientationMode,
                            follow = followCamera,
                            bearingDeg = resolvedBearing,
                            onUserPan = { followCamera = false },
                            onToggleOrientation = {
                                orientationMode = if (orientationMode == NavOrientationMode.HEADING_UP) {
                                    NavOrientationMode.NORTH_UP
                                } else {
                                    NavOrientationMode.HEADING_UP
                                }
                                followCamera = true
                            },
                            onRecenter = { followCamera = true },
                        ),
                    ),
                )
            } else {
                DirectionsList(
                    route = route,
                    targetName = targetName,
                    progress = progress,
                    units = units,
                    mode = mode,
                    onChangeDestination = onChangeDestination,
                )
            }
            // Map / Directions segmented switch, top-left over the content.
            Row(
                modifier = Modifier
                    .align(Alignment.TopStart)
                    .padding(start = 12.dp, top = 12.dp)
                    .clip(RoundedCornerShape(24.dp))
                    .background(WebColors.Paper)
                    .border(2.dp, WebColors.Navy, RoundedCornerShape(24.dp)),
            ) {
                SegmentCell("Map", Icons.Default.Map, !directionsView) { directionsView = false }
                SegmentCell("Directions", Icons.AutoMirrored.Filled.List, directionsView) { directionsView = true }
            }
        }
        if (showGuideNotice) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .background(WebColors.Foam)
                    .border(0.dp, Color.Transparent)
                    .padding(horizontal = 16.dp, vertical = 12.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(Modifier.weight(1f)) {
                    Text(
                        "Directions are a guide only. Roads, bridges and paths may be blocked or damaged. Watch where you go, and follow official instructions and road closures.",
                        color = WebColors.Navy, fontWeight = FontWeight.SemiBold, fontSize = 16.sp, lineHeight = 21.sp,
                    )
                    if (mode == "drive") {
                        Text("If you're driving, mount your phone or have a passenger use it.", color = WebColors.Navy, fontWeight = FontWeight.SemiBold, fontSize = 16.sp)
                    }
                }
                Spacer(Modifier.width(10.dp))
                Box(Modifier.width(100.dp)) { OutlineNavyButton("Got it", onDismissGuideNotice) }
            }
        } else {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .background(WebColors.Paper)
                    .padding(horizontal = 14.dp, vertical = 10.dp),
                horizontalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                Box(Modifier.weight(1f)) { OutlineNavyButton("Details", onOpenDetails) }
                Row(
                    modifier = Modifier
                        .weight(1.6f)
                        .clip(RoundedCornerShape(14.dp))
                        .background(WebColors.Points)
                        .clickable(role = Role.Button, onClick = onArrived)
                        .height(60.dp),
                    horizontalArrangement = Arrangement.Center,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Icon(Icons.Default.CheckCircle, contentDescription = null, tint = Color.White, modifier = Modifier.size(24.dp))
                    Spacer(Modifier.width(8.dp))
                    Text("I've arrived", color = Color.White, fontWeight = FontWeight.ExtraBold, fontSize = 20.sp)
                }
            }
        }
    }
    @Suppress("UNUSED_EXPRESSION") destinationDistanceSummary
}

@Composable
private fun SegmentCell(label: String, icon: ImageVector, selected: Boolean, onClick: () -> Unit) {
    Row(
        modifier = Modifier
            .clip(RoundedCornerShape(22.dp))
            .background(if (selected) WebColors.Navy else Color.Transparent)
            .clickable(role = Role.Tab, onClick = onClick)
            .padding(horizontal = 16.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(icon, contentDescription = null, tint = if (selected) WebColors.Foam else WebColors.Navy, modifier = Modifier.size(20.dp))
        Spacer(Modifier.width(6.dp))
        Text(label, color = if (selected) WebColors.Foam else WebColors.Navy, fontWeight = FontWeight.Bold, fontSize = 17.sp)
    }
}

@Composable
private fun DirectionsList(
    route: RouteResult.Ok,
    targetName: String,
    progress: RouteProgress?,
    units: DistanceUnits,
    mode: String,
    onChangeDestination: () -> Unit,
) {
    val current = (progress?.stepIndex ?: 0).coerceIn(0, route.steps.lastIndex.coerceAtLeast(0))
    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(WebColors.Foam)
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 16.dp),
    ) {
        Spacer(Modifier.height(68.dp))
        Row(verticalAlignment = Alignment.CenterVertically) {
            Icon(Icons.Default.Place, contentDescription = null, tint = WebColors.Navy, modifier = Modifier.size(26.dp))
            Spacer(Modifier.width(8.dp))
            Column(Modifier.weight(1f)) {
                Text("To " + targetName, color = WebColors.Navy, fontWeight = FontWeight.ExtraBold, fontSize = 20.sp)
                val mins = ((progress?.timeRemainingSeconds ?: route.etaSeconds) / 60.0).toInt().coerceAtLeast(1)
                Text(
                    (if (mode == "drive") "Drive " else "Walk ") + mins + " min · " +
                        UiPrefs.formatDistance(progress?.distanceRemainingM ?: route.distanceM, units),
                    color = WebColors.InkSoft, fontSize = 16.sp,
                )
            }
            Box(Modifier.width(110.dp)) { OutlineNavyButton("Change", onChangeDestination) }
        }
        Spacer(Modifier.height(12.dp))
        Text("NEXT STEPS", color = WebColors.InkSoft, fontWeight = FontWeight.ExtraBold, fontSize = 14.sp, letterSpacing = 1.sp)
        val upcoming = route.steps.drop(current + 1).ifEmpty { route.steps.takeLast(1) }
        for (step in upcoming) {
            Row(
                Modifier
                    .fillMaxWidth()
                    .padding(vertical = 10.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Box(
                    Modifier
                        .size(40.dp)
                        .clip(RoundedCornerShape(20.dp))
                        .background(Color(0xFFE3EAF1)),
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(maneuverIcon(step.maneuver), contentDescription = null, tint = WebColors.Navy, modifier = Modifier.size(24.dp))
                }
                Spacer(Modifier.width(12.dp))
                Text(stepText(step), color = WebColors.Navy, fontWeight = FontWeight.Bold, fontSize = 17.sp, modifier = Modifier.weight(1f))
                Text(UiPrefs.formatDistance(step.distanceM, units), color = WebColors.InkSoft, fontWeight = FontWeight.SemiBold, fontSize = 16.sp)
            }
            Box(
                Modifier
                    .fillMaxWidth()
                    .height(1.dp)
                    .background(WebColors.Line),
            )
        }
        Spacer(Modifier.height(16.dp))
    }
}

/** Details screen from navigation: destination, Change destination, If you drive, Layers, Distance units, Stop directions. */
@Composable
fun NavDetailsScreen(
    targetName: String,
    summary: String,
    hazardLine: String?,
    driveEstimate: String?,
    onChangeDestination: () -> Unit,
    onOpenLayers: () -> Unit,
    onOpenUnits: () -> Unit,
    onStopDirections: () -> Unit,
    onBack: () -> Unit,
) {
    Column(
        Modifier
            .fillMaxSize()
            .background(WebColors.Foam),
    ) {
        BackHeader(onBack, title = "Details")
        Column(
            Modifier
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 20.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            Text("DESTINATION", color = WebColors.InkSoft, fontWeight = FontWeight.ExtraBold, fontSize = 14.sp, letterSpacing = 1.sp)
            Text("To " + targetName, color = WebColors.Navy, fontWeight = FontWeight.ExtraBold, fontSize = 24.sp)
            Text(summary, color = WebColors.InkSoft, fontSize = 17.sp)
            if (!hazardLine.isNullOrBlank()) Text(hazardLine, color = WebColors.NowOnLight, fontWeight = FontWeight.Bold, fontSize = 16.sp)
            OutlineNavyButton("Change destination", onChangeDestination, Modifier.fillMaxWidth())
            Box(
                Modifier
                    .fillMaxWidth()
                    .height(1.dp)
                    .background(WebColors.Line),
            )
            // Same disclosure as the web Details screen: shows the driving estimate, never switches the route to driving.
            if (driveEstimate != null) {
                var driveOpen by rememberSaveable { mutableStateOf(false) }
                Row(
                    Modifier
                        .fillMaxWidth()
                        .clickable(role = Role.Button) { driveOpen = !driveOpen }
                        .padding(vertical = 12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text("If you drive", color = WebColors.Navy, fontWeight = FontWeight.ExtraBold, fontSize = 20.sp, modifier = Modifier.weight(1f))
                    Icon(
                        if (driveOpen) Icons.Default.KeyboardArrowDown else Icons.AutoMirrored.Filled.KeyboardArrowRight,
                        contentDescription = null, tint = WebColors.Navy, modifier = Modifier.size(28.dp),
                    )
                }
                if (driveOpen) {
                    Text(driveEstimate, color = WebColors.InkSoft, fontSize = 16.sp, lineHeight = 22.sp)
                    Text(
                        "If you're driving, mount your phone or have a passenger use it.",
                        color = WebColors.InkSoft, fontSize = 16.sp, lineHeight = 22.sp,
                    )
                }
            }
            DetailsLink("Layers", onOpenLayers)
            DetailsLink("Distance units", onOpenUnits)
            Text(
                "Directions are a guide only. Roads, bridges and paths may be blocked or damaged. Watch where you go, and follow official instructions and road closures.",
                color = WebColors.InkSoft, fontSize = 15.sp, lineHeight = 20.sp,
            )
            OutlineNavyButton("Stop directions", onStopDirections, Modifier.fillMaxWidth())
            Spacer(Modifier.height(16.dp))
        }
    }
}

@Composable
private fun DetailsLink(label: String, onClick: () -> Unit) {
    Row(
        Modifier
            .fillMaxWidth()
            .clickable(role = Role.Button, onClick = onClick)
            .padding(vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(label, color = WebColors.Navy, fontWeight = FontWeight.ExtraBold, fontSize = 20.sp, modifier = Modifier.weight(1f))
        Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, contentDescription = null, tint = WebColors.Navy, modifier = Modifier.size(28.dp))
    }
}

@Composable
fun StopDirectionsDialog(alertActive: Boolean, onKeep: () -> Unit, onStop: () -> Unit) {
    Dialog(onDismissRequest = onKeep) {
        Column(
            Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(18.dp))
                .background(WebColors.Paper)
                .padding(20.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Text("Stop directions?", color = WebColors.Navy, fontWeight = FontWeight.ExtraBold, fontSize = 22.sp)
            Text(
                if (alertActive) {
                    "An official alert is still active. You'll stop getting directions. Follow official instructions."
                } else {
                    "You'll stop getting directions. Your map and points stay on this device."
                },
                color = WebColors.Navy, fontSize = 16.sp, lineHeight = 22.sp,
            )
            // Web stop dialog: Keep directions is the filled navy button, Stop is the outline button; both full width.
            NavyButton("Keep directions", onKeep)
            OutlineNavyButton("Stop", onStop, Modifier.fillMaxWidth())
        }
    }
}
