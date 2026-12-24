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
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.ridgetopwalker.evacup.app.data.CustomEvacPoint
import com.ridgetopwalker.evacup.app.data.CustomPointsStore
import com.ridgetopwalker.evacup.app.data.DistanceUnits
import com.ridgetopwalker.evacup.app.data.LoadedAreaPack
import com.ridgetopwalker.evacup.app.data.UiPrefs
import com.ridgetopwalker.evacup.core.LngLat
import com.ridgetopwalker.evacup.core.RouteRequest
import com.ridgetopwalker.evacup.core.RouteResult
import com.ridgetopwalker.evacup.core.areas.AreaIndexEntry
import com.ridgetopwalker.evacup.core.practice.PracticeDrillLogic
import com.ridgetopwalker.evacup.core.practice.PracticeStage
import com.ridgetopwalker.evacup.core.practice.PracticeStartOption
import com.ridgetopwalker.evacup.core.router.NavOrientationMode
import com.ridgetopwalker.evacup.core.router.Router
import com.ridgetopwalker.evacup.core.router.RouterOptions
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlin.math.max
import kotlin.math.roundToInt

private val PracticeAmberBg = Color(0xFFFFF4D6)
private val PracticeAmberBorder = Color(0xFFD99B00)
private val PracticeAmberInk = Color(0xFF7A4E00)
private val PracticeCardBg = Color(0xFFF5F8FB)
private val PracticeCardBorder = Color(0xFFD5E0EA)
private val PracticeSafeBg = Color(0xFFEEF8F1)
private val PracticeSafeGreen = Color(0xFF1F7A43)

/**
 * Simplified 3-beat Practice evacuation drill (Sean, 2026-12-21):
 *   SETUP    one-tap start screen (compact Start-from dropdown, Walk/Drive pill, Start practice)
 *   WARNING  Beat 1 — crisp Practice Warning card
 *   ROUTE    Beat 2 — live Practice Route mirroring real Navigation mode (navy turn banner,
 *            Heading-Up car-perspective map with North-Up toggle, Previous / Next turn / Finish)
 *   ARRIVAL  Beat 3 — Arrived Safe summary card with Practice again & Done
 *
 * Strictly in-memory: never modifies real alert, GPS, or active navigation state.
 */
@Composable
fun PracticeScreen(
    area: AreaIndexEntry?,
    pack: LoadedAreaPack,
    customPoints: List<CustomEvacPoint>,
    deviceLocation: LngLat?,
    units: DistanceUnits,
    alertActive: Boolean,
    onGoHome: () -> Unit,
    onExitPractice: () -> Unit,
) {
    val areaName = area?.name ?: "your area"
    val startOptions = remember(area, pack, deviceLocation) {
        val list = mutableListOf<PracticeStartOption>()
        if (deviceLocation != null) {
            val b = pack.manifest.bounds
            val inside = b == null || (deviceLocation.lng in b.west..b.east && deviceLocation.lat in b.south..b.north)
            if (inside) {
                list.add(PracticeStartOption("current", "My current location", deviceLocation, isCurrentLocation = true))
            }
        }
        area?.pickablePlaces?.forEachIndexed { idx, place ->
            place.coordinates?.let {
                list.add(PracticeStartOption("place-$idx-${place.name}", place.name, it))
            }
        }
        if (list.isEmpty()) {
            val fallback = pack.graph.nodes.firstOrNull()?.coordinates ?: LngLat(-124.05, 46.35)
            list.add(PracticeStartOption("fallback", area?.name ?: "Area Center", fallback))
        }
        list
    }
    val defaultStartIdx = remember(startOptions, areaName) {
        PracticeDrillLogic.defaultStartIndex(startOptions, areaName)
    }

    var stage by remember { mutableStateOf(PracticeStage.SETUP) }
    var selectedStartIdx by remember(defaultStartIdx) { mutableIntStateOf(defaultStartIdx) }
    var dropdownOpen by remember { mutableStateOf(false) }
    var travelMode by remember { mutableStateOf("walk") }
    var computedRoute by remember { mutableStateOf<RouteResult.Ok?>(null) }
    var routeError by remember { mutableStateOf<String?>(null) }
    var computing by remember { mutableStateOf(false) }
    var stepIndex by remember { mutableIntStateOf(0) }
    var orientationMode by remember { mutableStateOf(NavOrientationMode.HEADING_UP) }
    var followCamera by remember { mutableStateOf(true) }
    val scope = rememberCoroutineScope()

    val startOption = startOptions.getOrElse(selectedStartIdx) { startOptions.first() }
    val allSafePoints = remember(pack, customPoints) {
        CustomPointsStore.autoRoutableSafePoints(pack.safePoints, customPoints, pack.zones)
    }

    fun destName(route: RouteResult.Ok?): String {
        val id = route?.targetSafePointId ?: return "high ground"
        return allSafePoints.firstOrNull { it.id == id }?.name ?: "high ground"
    }

    fun computePracticeRoute(mode: String) {
        if (computing) return
        computing = true
        routeError = null
        scope.launch {
            val res = withContext(Dispatchers.Default) {
                val router = Router(pack.graph, allSafePoints, RouterOptions(hazardZone = pack.tsunamiHazardUnion))
                router.route(RouteRequest(start = startOption.coordinates, mode = mode))
            }
            computing = false
            when (res) {
                is RouteResult.Ok -> {
                    computedRoute = res
                    stepIndex = 0
                    orientationMode = NavOrientationMode.HEADING_UP
                    followCamera = true
                    stage = PracticeStage.ROUTE
                }
                is RouteResult.Unreachable -> {
                    routeError = "No practice route was found from ${startOption.label}. Try another starting spot."
                }
            }
        }
    }

    fun resetToStart() {
        stage = PracticeStage.SETUP
        selectedStartIdx = defaultStartIdx
        travelMode = "walk"
        computedRoute = null
        routeError = null
        stepIndex = 0
        orientationMode = NavOrientationMode.HEADING_UP
        followCamera = true
    }

    if (alertActive) {
        Column(Modifier.fillMaxSize().background(WebColors.Paper)) {
            CompactPracticeBadge(onInlineExit = null)
            PracticeHeaderRow(onExit = onExitPractice)
            Column(Modifier.weight(1f).padding(horizontal = 16.dp, vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Column(
                    Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(16.dp))
                        .background(PracticeAmberBg)
                        .border(2.dp, PracticeAmberBorder, RoundedCornerShape(16.dp))
                        .padding(16.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Text("OFFICIAL ALERT ACTIVE", color = PracticeAmberInk, fontSize = 12.sp, fontWeight = FontWeight.Black)
                    Text("Practice paused", color = WebColors.Navy, fontSize = 24.sp, fontWeight = FontWeight.Black)
                    Text("Practice is not available while an official alert is active. Follow official instructions.", color = WebColors.Navy, fontSize = 15.sp)
                }
            }
            Box(Modifier.padding(16.dp)) { NavyButton("Back to Home", onGoHome) }
        }
        return
    }

    when (stage) {
        PracticeStage.SETUP -> {
            Column(Modifier.fillMaxSize().background(WebColors.Paper)) {
                CompactPracticeBadge(onInlineExit = null)
                PracticeHeaderRow(onExit = onExitPractice)
                Column(
                    Modifier.weight(1f).padding(horizontal = 16.dp, vertical = 6.dp),
                    verticalArrangement = Arrangement.spacedBy(14.dp),
                ) {
                    Text("Try a practice drill. Not a real alert.", color = WebColors.InkSoft, fontSize = 16.sp)

                    // Compact Start-from dropdown picker
                    Column(
                        Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(14.dp))
                            .background(PracticeCardBg)
                            .border(1.dp, PracticeCardBorder, RoundedCornerShape(14.dp))
                            .padding(14.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Text("START FROM", color = WebColors.InkSoft, fontSize = 12.sp, fontWeight = FontWeight.ExtraBold)
                        Box(Modifier.fillMaxWidth()) {
                            Row(
                                Modifier
                                    .fillMaxWidth()
                                    .clip(RoundedCornerShape(10.dp))
                                    .background(Color.White)
                                    .border(2.dp, WebColors.Navy, RoundedCornerShape(10.dp))
                                    .clickable(role = Role.DropdownList) { dropdownOpen = true }
                                    .padding(horizontal = 14.dp, vertical = 12.dp),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Text(startOption.label, color = WebColors.Navy, fontSize = 16.sp, fontWeight = FontWeight.Bold)
                                Icon(Icons.Default.KeyboardArrowDown, contentDescription = "Choose start", tint = WebColors.Navy)
                            }
                            DropdownMenu(
                                expanded = dropdownOpen,
                                onDismissRequest = { dropdownOpen = false },
                                modifier = Modifier.background(Color.White),
                            ) {
                                startOptions.forEachIndexed { idx, opt ->
                                    DropdownMenuItem(
                                        text = {
                                            Text(
                                                opt.label,
                                                color = WebColors.Navy,
                                                fontWeight = if (idx == selectedStartIdx) FontWeight.ExtraBold else FontWeight.Medium,
                                            )
                                        },
                                        onClick = {
                                            selectedStartIdx = idx
                                            dropdownOpen = false
                                        },
                                    )
                                }
                            }
                        }
                    }

                    // Clean Walk / Drive segmented pill toggle
                    Column(
                        Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(14.dp))
                            .background(PracticeCardBg)
                            .border(1.dp, PracticeCardBorder, RoundedCornerShape(14.dp))
                            .padding(14.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Text("TRAVEL MODE", color = WebColors.InkSoft, fontSize = 12.sp, fontWeight = FontWeight.ExtraBold)
                        WalkDrivePill(mode = travelMode, compact = false, onSelect = { travelMode = it })
                    }

                    routeError?.let { err ->
                        Text(err, color = Color(0xFF8A1C13), fontSize = 14.sp, fontWeight = FontWeight.Bold)
                    }
                }
                Box(Modifier.padding(horizontal = 16.dp, vertical = 14.dp)) {
                    NavyButton("Start practice", { routeError = null; stage = PracticeStage.WARNING })
                }
            }
        }

        PracticeStage.WARNING -> {
            val modeWord = if (travelMode == "drive") "Drive" else "Walk"
            Column(Modifier.fillMaxSize().background(WebColors.Paper)) {
                CompactPracticeBadge(onInlineExit = null)
                PracticeHeaderRow(onExit = onExitPractice)
                Column(
                    Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(horizontal = 16.dp, vertical = 6.dp),
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    Column(
                        Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(16.dp))
                            .background(PracticeAmberBg)
                            .border(2.dp, PracticeAmberBorder, RoundedCornerShape(16.dp))
                            .padding(16.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Text("PRACTICE WARNING", color = PracticeAmberInk, fontSize = 12.sp, fontWeight = FontWeight.Black)
                        Text("Tsunami Warning", color = WebColors.Navy, fontSize = 26.sp, fontWeight = FontWeight.Black)
                        Text("This is what a real evacuation alert looks like.", color = WebColors.InkSoft, fontSize = 15.sp)
                        Spacer(Modifier.height(2.dp))
                        Text("• Drop, Cover, and Hold On if the ground shakes.", color = WebColors.Navy, fontSize = 15.sp)
                        Text("• Move immediately to high ground or inland.", color = WebColors.Navy, fontSize = 15.sp)
                        Text("• Stay out of the hazard zone until officials give the all-clear.", color = WebColors.Navy, fontSize = 15.sp)
                        Spacer(Modifier.height(2.dp))
                        Text("Starting from ${startOption.label} · $modeWord", color = WebColors.InkSoft, fontSize = 14.sp, fontWeight = FontWeight.Bold)
                    }
                    routeError?.let { err ->
                        Text(err, color = Color(0xFF8A1C13), fontSize = 14.sp, fontWeight = FontWeight.Bold)
                    }
                }
                Box(Modifier.padding(horizontal = 16.dp, vertical = 14.dp)) {
                    NavyButton(
                        text = if (computing) "Finding route…" else "Start evacuation",
                        onClick = { computePracticeRoute(travelMode) },
                        enabled = !computing,
                    )
                }
            }
        }

        PracticeStage.ROUTE -> {
            val route = computedRoute
            if (route == null) {
                stage = PracticeStage.SETUP
                return
            }
            val totalSteps = max(1, route.steps.size)
            val safeIdx = stepIndex.coerceIn(0, totalSteps - 1)
            val step = route.steps.getOrNull(safeIdx)
            val instruction = step?.let { stepText(it) } ?: "Follow the evacuation route"
            val remDistM = route.steps.drop(safeIdx).sumOf { max(0.0, it.distanceM) }
            val ratio = if (route.distanceM > 0) (remDistM / route.distanceM).coerceIn(0.0, 1.0) else 0.0
            val etaMin = max(1, ((route.etaSeconds * ratio) / 60.0).roundToInt())
            val modeWord = if (travelMode == "drive") "Drive" else "Walk"
            val markerPos = PracticeDrillLogic.stepPositionAlongRoute(route, safeIdx)
            val bearingDeg = PracticeDrillLogic.stepBearingAlongRoute(route, safeIdx)
            val isLastStep = safeIdx >= totalSteps - 1

            Column(Modifier.fillMaxSize().background(WebColors.Paper)) {
                CompactPracticeBadge(onInlineExit = onExitPractice)

                // Navy turn banner mirroring real Navigation mode
                Column(
                    Modifier.fillMaxWidth().background(WebColors.Navy).padding(horizontal = 14.dp, vertical = 10.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                        Box(
                            Modifier
                                .size(38.dp)
                                .clip(RoundedCornerShape(10.dp))
                                .background(Color.White.copy(alpha = 0.14f)),
                            contentAlignment = Alignment.Center,
                        ) {
                            Icon(
                                imageVector = maneuverIcon(step?.maneuver ?: "straight"),
                                contentDescription = null,
                                tint = Color.White,
                                modifier = Modifier.size(24.dp),
                            )
                        }
                        Column(Modifier.weight(1f)) {
                            Text(instruction, color = Color.White, fontSize = 18.sp, fontWeight = FontWeight.ExtraBold, lineHeight = 22.sp)
                            Text(
                                "Step ${safeIdx + 1} of $totalSteps · $modeWord $etaMin min · ${UiPrefs.formatDistance(remDistM, units)} · To ${destName(route)}",
                                color = Color(0xFFCFE0F0),
                                fontSize = 13.sp,
                                fontWeight = FontWeight.SemiBold,
                            )
                        }
                    }
                    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                        Box(Modifier.width(164.dp)) {
                            WalkDrivePill(
                                mode = travelMode,
                                compact = true,
                                onSelect = { nextMode ->
                                    if (nextMode != travelMode && !computing) {
                                        travelMode = nextMode
                                        computePracticeRoute(nextMode)
                                    }
                                },
                            )
                        }
                    }
                }

                // Live offline map with Heading-Up car-perspective camera & North-Up toggle
                Box(Modifier.weight(1f).fillMaxWidth()) {
                    MapScreen(
                        loadedPack = pack,
                        customPoints = customPoints,
                        activeRoute = route,
                        onSaveCustomPoint = { _, _, _ -> },
                        chrome = MapChrome(
                            deviceLocation = markerPos,
                            fitRoute = false,
                            allowCustomPoints = false,
                            navCamera = NavMapCameraConfig(
                                orientationMode = orientationMode,
                                follow = followCamera,
                                bearingDeg = bearingDeg,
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
                }

                // Simple bottom control bar: Previous | Next turn | Finish
                Row(
                    Modifier
                        .fillMaxWidth()
                        .background(Color.White)
                        .border(1.dp, Color(0xFFD7E1EA))
                        .padding(horizontal = 12.dp, vertical = 10.dp),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Box(Modifier.weight(0.95f)) {
                        OutlineNavyButton(
                            text = "Previous",
                            onClick = {
                                if (safeIdx > 0) {
                                    stepIndex = PracticeDrillLogic.previousStep(safeIdx)
                                    followCamera = true
                                }
                            },
                        )
                    }
                    Box(Modifier.weight(1.35f)) {
                        NavyButton(
                            text = if (isLastStep) "Finish" else "Next turn",
                            onClick = {
                                val (nextStage, nextIdx) = PracticeDrillLogic.advanceStep(safeIdx, totalSteps)
                                stepIndex = nextIdx
                                stage = nextStage
                                followCamera = true
                            },
                        )
                    }
                    Box(Modifier.weight(0.85f)) {
                        OutlineNavyButton(
                            text = "Finish",
                            onClick = { stage = PracticeStage.ARRIVAL },
                        )
                    }
                }
            }
        }

        PracticeStage.ARRIVAL -> {
            val route = computedRoute
            val modeWord = if (travelMode == "drive") "Drive" else "Walk"
            val distText = route?.let { UiPrefs.formatDistance(it.distanceM, units) } ?: ""
            val mins = route?.let { max(1, (it.etaSeconds / 60.0).roundToInt()) } ?: 1
            Column(Modifier.fillMaxSize().background(WebColors.Paper)) {
                CompactPracticeBadge(onInlineExit = null)
                PracticeHeaderRow(onExit = onExitPractice)
                Column(
                    Modifier.weight(1f).padding(horizontal = 16.dp, vertical = 8.dp),
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    Column(
                        Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(16.dp))
                            .background(PracticeSafeBg)
                            .border(2.dp, PracticeSafeGreen, RoundedCornerShape(16.dp))
                            .padding(18.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Text("ARRIVED SAFE", color = PracticeSafeGreen, fontSize = 12.sp, fontWeight = FontWeight.Black)
                        Text("You reached high ground", color = WebColors.Navy, fontSize = 26.sp, fontWeight = FontWeight.Black)
                        Text(destName(route), color = PracticeSafeGreen, fontSize = 20.sp, fontWeight = FontWeight.ExtraBold)
                        Text("$modeWord · $distText · $mins min", color = WebColors.InkSoft, fontSize = 15.sp, fontWeight = FontWeight.Bold)
                        Spacer(Modifier.height(2.dp))
                        Text(
                            "In a real emergency, stay on high ground until officials give the all-clear.",
                            color = WebColors.Navy,
                            fontSize = 15.sp,
                        )
                    }
                }
                Row(
                    Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 14.dp),
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    Box(Modifier.weight(1f)) { OutlineNavyButton("Practice again", ::resetToStart) }
                    Box(Modifier.weight(1f)) { NavyButton("Done", onExitPractice) }
                }
            }
        }
    }
}

@Composable
private fun CompactPracticeBadge(onInlineExit: (() -> Unit)?) {
    Row(
        Modifier
            .fillMaxWidth()
            .background(PracticeAmberBg)
            .border(1.dp, PracticeAmberBorder)
            .padding(horizontal = 12.dp, vertical = 6.dp),
        horizontalArrangement = if (onInlineExit != null) Arrangement.SpaceBetween else Arrangement.Center,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            "PRACTICE — NOT A REAL ALERT",
            color = PracticeAmberInk,
            fontSize = 12.sp,
            fontWeight = FontWeight.Black,
            letterSpacing = 0.5.sp,
        )
        if (onInlineExit != null) {
            Box(
                Modifier
                    .clip(RoundedCornerShape(8.dp))
                    .background(Color.White)
                    .border(1.5.dp, WebColors.Navy, RoundedCornerShape(8.dp))
                    .clickable(role = Role.Button, onClick = onInlineExit)
                    .padding(horizontal = 10.dp, vertical = 3.dp),
            ) {
                Text("Exit", color = WebColors.Navy, fontSize = 13.sp, fontWeight = FontWeight.ExtraBold)
            }
        }
    }
}

@Composable
private fun PracticeHeaderRow(onExit: () -> Unit) {
    Row(
        Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 10.dp),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text("Practice", color = WebColors.Navy, fontSize = 26.sp, fontWeight = FontWeight.Black)
        Box(
            Modifier
                .clip(RoundedCornerShape(10.dp))
                .background(Color.White)
                .border(2.dp, WebColors.Navy, RoundedCornerShape(10.dp))
                .clickable(role = Role.Button, onClick = onExit)
                .padding(horizontal = 14.dp, vertical = 7.dp),
        ) {
            Text("Exit", color = WebColors.Navy, fontSize = 14.sp, fontWeight = FontWeight.ExtraBold)
        }
    }
}

@Composable
private fun WalkDrivePill(mode: String, compact: Boolean, onSelect: (String) -> Unit) {
    val bg = if (compact) Color.White.copy(alpha = 0.16f) else Color(0xFFE3EBF3)
    val pad = if (compact) 3.dp else 4.dp
    val vPad = if (compact) 6.dp else 10.dp
    Row(
        Modifier.fillMaxWidth().clip(RoundedCornerShape(999.dp)).background(bg).padding(pad),
        horizontalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        listOf("walk" to "Walk", "drive" to "Drive").forEach { (id, label) ->
            val selected = mode == id
            val pillBg = when {
                selected && compact -> Color.White
                selected -> WebColors.Navy
                else -> Color.Transparent
            }
            val textColor = when {
                selected && compact -> WebColors.Navy
                selected -> Color.White
                compact -> Color(0xFFDBE8F5)
                else -> WebColors.Navy
            }
            Box(
                Modifier
                    .weight(1f)
                    .clip(RoundedCornerShape(999.dp))
                    .background(pillBg)
                    .clickable(role = Role.Button) { onSelect(id) }
                    .padding(vertical = vPad),
                contentAlignment = Alignment.Center,
            ) {
                Text(label, color = textColor, fontSize = if (compact) 13.sp else 15.sp, fontWeight = FontWeight.ExtraBold)
            }
        }
    }
}
