/*
 * Copyright 2026 RidgetopWalker LLC
 * Licensed under the Apache License, Version 2.0.
 */
package com.ridgetopwalker.evacup.app.ui

import androidx.compose.foundation.background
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
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Map
import androidx.compose.material.icons.filled.Warning
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

/** Alert state shown by the tabs shell, same five kinds as the web app. */
enum class AlertKind { NONE_FRESH, NONE_STALE, WARNING, ADVISORY, OTHER }

data class HomeAlertState(
    val kind: AlertKind,
    /** Issuer's event name, verbatim (e.g. "Tsunami Advisory"). */
    val eventName: String = "",
    /** "National Weather Service · issued time". */
    val issuerLine: String = "",
    val alertId: String? = null,
)

data class HomeArrival(
    val pointName: String,
    val inHazardZone: Boolean,
)

/**
 * Home tab, laid out like the web app: brand header, alert status, the yellow area row
 * with "Change area", then the Download maps / My evacuation points / Practice rows.
 * During an official Tsunami Warning it becomes the GO NOW takeover with the big GO NOW button.
 * After "I've arrived" it shows the arrival message instead of the status.
 */
@Composable
fun HomeScreen(
    alert: HomeAlertState,
    arrival: HomeArrival?,
    areaDisplay: String?,
    areaZoneText: String?,
    areaSourceText: String,
    areaChosenByUser: Boolean,
    mapsSavedText: String?,
    warningSubline: String,
    warningRows: List<Pair<String, String?>>,
    onOpenMap: () -> Unit,
    onChangeArea: () -> Unit,
    onUseMyLocation: () -> Unit,
    onDownloadMaps: () -> Unit,
    onOpenPoints: () -> Unit,
    onOpenPractice: () -> Unit,
    onStartDirections: () -> Unit,
    onOpenAlertDetail: () -> Unit,
) {
    val warning = alert.kind == AlertKind.WARNING
    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(if (warning && arrival == null) WebColors.Navy else WebColors.Foam)
            .verticalScroll(rememberScrollState()),
    ) {
        BrandHeader(light = warning && arrival == null)
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 20.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            if (arrival != null) {
                if (warning) {
                    OfficialAlertBanner(alert.eventName.ifBlank { "Official Tsunami Warning" }, alert.issuerLine, onOpenAlertDetail, inline = true)
                }
                ArrivalBlock(arrival, alert)
                if (areaDisplay != null) AreaRow(areaDisplay, areaZoneText, areaSourceText, areaChosenByUser, onOpenMap)
                WebRow(RowTone.POINTS, RowIcon.PIN, "My evacuation points", onClick = onOpenPoints)
                if (!warning) WebRow(RowTone.SOURCE, RowIcon.WAVES, "Practice", onClick = onOpenPractice)
            } else if (warning) {
                Text(
                    "OFFICIAL TSUNAMI WARNING",
                    color = WebColors.TestBanner,
                    fontWeight = FontWeight.ExtraBold,
                    fontSize = 15.sp,
                    letterSpacing = 1.sp,
                )
                Text(goNowText(WebColors.Now), color = WebColors.Foam, fontWeight = FontWeight.Black, fontSize = 64.sp, lineHeight = 68.sp)
                Text(warningSubline, color = WebColors.Foam, fontWeight = FontWeight.SemiBold, fontSize = 21.sp, lineHeight = 28.sp)
                if (areaDisplay != null) {
                    Text("Area from your location".takeIf { !areaChosenByUser } ?: "Area chosen by you", color = WebColors.Foam, fontSize = 15.sp)
                }
                Text("EvacUp guidance", color = WebColors.Foam.copy(alpha = 0.85f), fontWeight = FontWeight.Bold, fontSize = 14.sp)
                for ((label, sub) in warningRows) {
                    WebRow(RowTone.PEOPLE, RowIcon.PEOPLE, label, sub, trailingChevron = false)
                }
            } else {
                StatusBlock(alert)
                if (alert.kind == AlertKind.ADVISORY || alert.kind == AlertKind.OTHER) {
                    OfficialAlertBanner(alert.eventName, alert.issuerLine, onOpenAlertDetail, inline = true)
                }
                if (areaDisplay != null) {
                    AreaRow(areaDisplay, areaZoneText, areaSourceText, areaChosenByUser, onOpenMap)
                    Row(horizontalArrangement = Arrangement.spacedBy(18.dp), verticalAlignment = Alignment.CenterVertically) {
                        if (areaChosenByUser) {
                            Text(
                                "Use my location",
                                color = WebColors.Navy,
                                fontWeight = FontWeight.Bold,
                                fontSize = 17.sp,
                                modifier = Modifier
                                    .clickable(role = Role.Button, onClick = onUseMyLocation)
                                    .padding(vertical = 6.dp),
                            )
                        }
                        Text(
                            "Change area",
                            color = WebColors.Navy,
                            fontWeight = FontWeight.Bold,
                            fontSize = 17.sp,
                            textDecoration = androidx.compose.ui.text.style.TextDecoration.Underline,
                            modifier = Modifier
                                .clickable(role = Role.Button, onClick = onChangeArea)
                                .padding(vertical = 6.dp),
                        )
                    }
                } else {
                    NavyButton("Choose your area", onChangeArea)
                }
                WebRow(RowTone.MAPS, RowIcon.DOWNLOAD, "Download maps for my area", mapsSavedText, onClick = onDownloadMaps)
                WebRow(RowTone.POINTS, RowIcon.PIN, "My evacuation points", onClick = onOpenPoints)
                WebRow(RowTone.SOURCE, RowIcon.WAVES, "Practice", onClick = onOpenPractice)
            }
            Spacer(Modifier.height(12.dp))
        }
    }
}

@Composable
private fun StatusBlock(alert: HomeAlertState) {
    when (alert.kind) {
        AlertKind.NONE_STALE -> Column {
            Text("Alert status unknown", color = WebColors.Navy, fontWeight = FontWeight.ExtraBold, fontSize = 34.sp, lineHeight = 40.sp)
            Text(
                "Can't check for official alerts right now. If you felt a strong earthquake, go now. Follow official instructions.",
                color = WebColors.InkSoft,
                fontSize = 18.sp,
                lineHeight = 25.sp,
            )
        }
        AlertKind.ADVISORY, AlertKind.OTHER -> Text(
            "A strong earthquake is your tsunami warning. Don't wait for an alert.",
            color = WebColors.InkSoft,
            fontSize = 18.sp,
            lineHeight = 25.sp,
        )
        else -> Row(verticalAlignment = Alignment.Top) {
            Box(
                modifier = Modifier
                    .padding(top = 4.dp)
                    .size(40.dp)
                    .clip(CircleShape)
                    .background(WebColors.SafeGreenBg),
                contentAlignment = Alignment.Center,
            ) {
                Icon(Icons.Default.Check, contentDescription = null, tint = WebColors.HillDark, modifier = Modifier.size(26.dp))
            }
            Spacer(Modifier.width(12.dp))
            Column {
                Text("No active official alert", color = WebColors.Navy, fontWeight = FontWeight.ExtraBold, fontSize = 34.sp, lineHeight = 40.sp)
                Text(
                    "A strong earthquake is your tsunami warning. Don't wait for an alert.",
                    color = WebColors.InkSoft,
                    fontSize = 18.sp,
                    lineHeight = 25.sp,
                )
            }
        }
    }
}

@Composable
private fun ArrivalBlock(arrival: HomeArrival, alert: HomeAlertState) {
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        when (alert.kind) {
            AlertKind.NONE_FRESH -> Text(
                "You've arrived at " + arrival.pointName + ". Follow official instructions.",
                color = WebColors.Navy, fontWeight = FontWeight.ExtraBold, fontSize = 30.sp, lineHeight = 36.sp,
            )
            AlertKind.NONE_STALE -> {
                Text("You've arrived at " + arrival.pointName + ".", color = WebColors.Navy, fontWeight = FontWeight.ExtraBold, fontSize = 30.sp, lineHeight = 36.sp)
                Text(
                    "Can't check for official alerts right now. Stay where you are until officials say it's over.",
                    color = WebColors.InkSoft, fontSize = 18.sp, lineHeight = 25.sp,
                )
            }
            else -> {
                Text(
                    if (alert.kind == AlertKind.WARNING) "OFFICIAL TSUNAMI WARNING" else alert.eventName.uppercase(),
                    color = WebColors.Navy, fontWeight = FontWeight.ExtraBold, fontSize = 15.sp,
                )
                Text("You've arrived at " + arrival.pointName + ".", color = WebColors.Navy, fontWeight = FontWeight.ExtraBold, fontSize = 30.sp, lineHeight = 36.sp)
                Text(
                    "The official alert is still active. Stay where you are until officials say it's over. More waves can come for hours. Follow official instructions.",
                    color = WebColors.InkSoft, fontSize = 18.sp, lineHeight = 25.sp,
                )
            }
        }
        if (arrival.inHazardZone) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Icon(Icons.Default.Warning, contentDescription = null, tint = WebColors.NowOnLight, modifier = Modifier.size(22.dp))
                Spacer(Modifier.width(8.dp))
                Text("This point is in the hazard zone. Go higher or farther inland if you can.", color = WebColors.Navy, fontWeight = FontWeight.SemiBold, fontSize = 16.sp)
            }
        }
    }
}

/** Yellow area row on Home: town name, zone and source line, opens the Map. */
@Composable
fun AreaRow(areaDisplay: String, zoneText: String?, sourceText: String, chosenByUser: Boolean, onClick: () -> Unit) {
    val zone = if (!chosenByUser && !zoneText.isNullOrBlank()) zoneText + " · " else ""
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(16.dp))
            .background(WebColors.Zone)
            .clickable(role = Role.Button, onClick = onClick)
            .padding(horizontal = 16.dp, vertical = 14.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(
            modifier = Modifier
                .size(52.dp)
                .clip(RoundedCornerShape(12.dp))
                .background(Color.White.copy(alpha = 0.35f)),
            contentAlignment = Alignment.Center,
        ) {
            Icon(Icons.Default.Map, contentDescription = null, tint = WebColors.Navy, modifier = Modifier.size(28.dp))
        }
        Spacer(Modifier.width(14.dp))
        Column(Modifier.weight(1f)) {
            Text(areaDisplay, color = WebColors.Navy, fontWeight = FontWeight.ExtraBold, fontSize = 20.sp, lineHeight = 25.sp)
            Text(zone + sourceText, color = WebColors.Navy, fontWeight = FontWeight.SemiBold, fontSize = 16.sp, lineHeight = 21.sp)
        }
        Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, contentDescription = null, tint = WebColors.Navy, modifier = Modifier.size(30.dp))
    }
}
