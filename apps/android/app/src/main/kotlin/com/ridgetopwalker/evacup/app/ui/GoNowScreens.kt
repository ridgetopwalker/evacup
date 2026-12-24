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
import androidx.compose.material.icons.filled.ArrowUpward
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.People
import androidx.compose.material.icons.filled.Place
import androidx.compose.material.icons.filled.Warning
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CheckboxDefaults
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
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog

/** A destination the user can be sent to: an official assembly area or one of their own points. */
data class DestinationPoint(
    val id: String,
    val name: String,
    val location: com.ridgetopwalker.evacup.core.LngLat,
    val custom: Boolean,
    val inZone: Boolean,
    val detailLines: List<String> = emptyList(),
)

/**
 * GO NOW start screen (no Warning), opened by the centre GO NOW tab. Two taps: the tab opened
 * this screen; the big GO NOW button starts directions. Back returns to the previous tab.
 * During an advisory or other official notice it shows only the notice headline and Back.
 */
@Composable
fun GoNowStartScreen(
    alert: HomeAlertState,
    destination: DestinationPoint?,
    destinationChosen: Boolean,
    destinationDistanceText: String,
    onBack: () -> Unit,
    onChangeDestination: () -> Unit,
    onStartDirections: () -> Unit,
) {
    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(WebColors.Navy),
    ) {
        if (alert.kind == AlertKind.ADVISORY || alert.kind == AlertKind.OTHER) {
            BackHeader(onBack, light = true)
            Column(Modifier.padding(horizontal = 20.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Text(alert.eventName.uppercase(), color = WebColors.TestBanner, fontWeight = FontWeight.ExtraBold, fontSize = 15.sp, letterSpacing = 1.sp)
                Text(alert.issuerLine.ifBlank { alert.eventName }, color = WebColors.Foam, fontWeight = FontWeight.ExtraBold, fontSize = 30.sp, lineHeight = 36.sp)
                Text("Follow official instructions.", color = WebColors.Foam, fontSize = 20.sp)
            }
            return
        }
        BackHeader(onBack, title = "Strong earthquake?", light = true)
        val stale = alert.kind == AlertKind.NONE_STALE
        Column(
            modifier = Modifier
                .weight(1f)
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 20.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            Text(
                if (stale) "ALERT STATUS UNKNOWN" else "NO OFFICIAL ALERT",
                color = WebColors.TestBanner,
                fontWeight = FontWeight.ExtraBold,
                fontSize = 15.sp,
                letterSpacing = 1.sp,
            )
            Text(goNowText(WebColors.Now), color = WebColors.Foam, fontWeight = FontWeight.Black, fontSize = 64.sp, lineHeight = 68.sp)
            Text(
                "If the shaking was strong or lasted a long time, go to high ground or inland now. Follow official instructions.",
                color = WebColors.Foam,
                fontWeight = FontWeight.SemiBold,
                fontSize = 21.sp,
                lineHeight = 28.sp,
            )
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(14.dp))
                    .border(1.5.dp, WebColors.Foam.copy(alpha = 0.45f), RoundedCornerShape(14.dp))
                    .padding(16.dp),
            ) {
                Text(
                    if (stale) {
                        "Can't check for official alerts right now. If you felt a strong earthquake, go now. Follow official instructions."
                    } else {
                        "No official alert has been issued."
                    },
                    color = WebColors.Foam,
                    fontWeight = FontWeight.Bold,
                    fontSize = 17.sp,
                    lineHeight = 23.sp,
                )
            }
            if (destination != null) {
                DestinationBlock(destination, destinationChosen, destinationDistanceText, onChangeDestination)
            }
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(16.dp))
                    .background(WebColors.People)
                    .padding(16.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Box(
                    modifier = Modifier
                        .size(56.dp)
                        .clip(RoundedCornerShape(14.dp))
                        .background(Color.White.copy(alpha = 0.16f)),
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(Icons.Default.People, contentDescription = null, tint = Color.White, modifier = Modifier.size(30.dp))
                }
                Spacer(Modifier.width(16.dp))
                Column(Modifier.weight(1f)) {
                    Text("Grab family and friends", color = Color.White, fontWeight = FontWeight.ExtraBold, fontSize = 21.sp)
                    Text("Don't pack — leave now", color = Color.White, fontWeight = FontWeight.SemiBold, fontSize = 16.sp)
                }
            }
            Spacer(Modifier.height(8.dp))
        }
        val goSub = if (destination != null && (destination.custom || destination.inZone)) "to " + destination.name else "to high ground"
        Box(Modifier.padding(horizontal = 20.dp, vertical = 14.dp)) {
            GoNowBigButton(goSub, onStartDirections, enabled = destination != null)
        }
    }
}

private fun destinationSub(p: DestinationPoint, chosen: Boolean, distanceText: String): String {
    val base = if (p.custom) "My point · Not official" else if (chosen) "You chose this assembly area" else "Nearest assembly area"
    if (distanceText.isBlank()) return base
    val at = distanceText.lastIndexOf(' ')
    if (at < 0) return base
    return base + " · " + distanceText.substring(0, at) + " " + distanceText.substring(at + 1) + ", straight line"
}

@Composable
private fun DestinationBlock(p: DestinationPoint, chosen: Boolean, distanceText: String, onChange: () -> Unit) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(14.dp))
            .border(2.dp, WebColors.Foam.copy(alpha = 0.8f), RoundedCornerShape(14.dp))
            .padding(16.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f)) {
            Text("GOING TO", color = WebColors.Foam.copy(alpha = 0.85f), fontWeight = FontWeight.ExtraBold, fontSize = 14.sp, letterSpacing = 1.sp)
            Text(p.name, color = WebColors.Foam, fontWeight = FontWeight.ExtraBold, fontSize = 22.sp, lineHeight = 27.sp)
            Text(destinationSub(p, chosen, distanceText), color = WebColors.Foam, fontSize = 16.sp, lineHeight = 21.sp)
            if (p.custom) {
                Text("If this point isn't higher or farther inland, pick another.", color = WebColors.Foam, fontSize = 15.sp)
            }
            if (p.inZone) HazardTag()
        }
        Spacer(Modifier.width(10.dp))
        Box(
            modifier = Modifier
                .clip(RoundedCornerShape(12.dp))
                .border(2.dp, WebColors.Foam, RoundedCornerShape(12.dp))
                .clickable(role = Role.Button, onClick = onChange)
                .padding(horizontal = 18.dp, vertical = 12.dp),
        ) {
            Text("Change", color = WebColors.Foam, fontWeight = FontWeight.ExtraBold, fontSize = 18.sp)
        }
    }
}

@Composable
fun HazardTag() {
    Row(
        modifier = Modifier
            .padding(top = 6.dp)
            .clip(RoundedCornerShape(12.dp))
            .border(1.5.dp, WebColors.Navy, RoundedCornerShape(12.dp))
            .background(WebColors.Paper)
            .padding(horizontal = 8.dp, vertical = 3.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(Icons.Default.Warning, contentDescription = null, tint = WebColors.NowOnLight, modifier = Modifier.size(16.dp))
        Spacer(Modifier.width(4.dp))
        Text("In the hazard zone", color = WebColors.Navy, fontWeight = FontWeight.Bold, fontSize = 13.sp)
    }
}

data class ChooserRow(
    val point: DestinationPoint,
    val distanceText: String,
    val current: Boolean,
    val nearest: Boolean,
)

/** "Change destination": nearest first, straight-line distances, tags for current / nearest / hazard / own points. */
@Composable
fun ChangeDestinationScreen(rows: List<ChooserRow>, onBack: () -> Unit, onPick: (DestinationPoint) -> Unit) {
    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(WebColors.Foam),
    ) {
        BackHeader(onBack, title = "Change destination")
        Column(
            modifier = Modifier
                .fillMaxSize()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 20.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Text(
                "Nearest first. Distances are straight line, not walking distance.",
                color = WebColors.InkSoft,
                fontWeight = FontWeight.SemiBold,
                fontSize = 17.sp,
                lineHeight = 23.sp,
            )
            if (rows.isEmpty()) {
                Text("No evacuation points are available. Download maps for your area first.", color = WebColors.InkSoft, fontSize = 16.sp)
            }
            for (row in rows) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(14.dp))
                        .background(WebColors.Paper)
                        .border(if (row.current) 2.5.dp else 1.5.dp, if (row.current) WebColors.Navy else WebColors.Line, RoundedCornerShape(14.dp))
                        .clickable(role = Role.Button) { onPick(row.point) }
                        .padding(14.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Box(
                        modifier = Modifier
                            .size(48.dp)
                            .clip(RoundedCornerShape(12.dp))
                            .background(if (row.point.inZone) Color(0xFFFBF3E0) else WebColors.SafeGreenBg),
                        contentAlignment = Alignment.Center,
                    ) {
                        Icon(
                            if (row.point.inZone) Icons.Default.Warning else Icons.Default.Place,
                            contentDescription = null,
                            tint = if (row.point.inZone) Color(0xFF7A4E00) else WebColors.HillDark,
                            modifier = Modifier.size(26.dp),
                        )
                    }
                    Spacer(Modifier.width(14.dp))
                    Column(Modifier.weight(1f)) {
                        Text(row.point.name, color = WebColors.Navy, fontWeight = FontWeight.ExtraBold, fontSize = 20.sp, lineHeight = 25.sp)
                        if (row.distanceText.isNotBlank()) {
                            Text(row.distanceText, color = WebColors.InkSoft, fontWeight = FontWeight.SemiBold, fontSize = 16.sp)
                        }
                        Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                            if (row.current) PillTag("Current destination")
                            if (row.nearest && !row.point.custom) PillTag("Nearest assembly area")
                            if (row.point.custom) PillTag("My point · Not official")
                        }
                        if (row.point.inZone) HazardTag()
                    }
                }
            }
            Spacer(Modifier.height(16.dp))
        }
    }
}

@Composable
private fun PillTag(text: String) {
    Box(
        modifier = Modifier
            .padding(top = 6.dp)
            .clip(RoundedCornerShape(12.dp))
            .border(1.5.dp, WebColors.Navy, RoundedCornerShape(12.dp))
            .padding(horizontal = 8.dp, vertical = 3.dp),
    ) {
        Text(text, color = WebColors.Navy, fontWeight = FontWeight.Bold, fontSize = 13.sp)
    }
}

enum class RiskCase { HAZARD, CUSTOM, FARTHER }

data class RiskStep(val title: String, val body: String, val next: String, val checkbox: String? = null)

/** Step checks before going to a point that is not the recommended nearest (same rules and wording as web). */
fun riskSteps(c: RiskCase, name: String): List<RiskStep> {
    val c2 = RiskStep(
        "Do you know this area?",
        "Only choose " + name + " if you know the area or have current local information, such as from officials. EvacUp's map and data may be outdated. Follow official instructions.",
        "I know the area",
    )
    return when (c) {
        RiskCase.HAZARD -> listOf(
            RiskStep(
                name + " is in the hazard zone on EvacUp's map",
                "EvacUp's tsunami map shows " + name + " inside the hazard zone. The map and data may be outdated, so the choice is yours. Follow official instructions.",
                "Continue",
            ),
            c2,
            RiskStep(
                "Confirm " + name,
                "EvacUp's map shows it in the hazard zone. The map and data may be outdated. Follow official instructions.",
                "Go there",
                "I understand " + name + " is in the hazard zone on EvacUp's map, and I choose to go there.",
            ),
        )
        RiskCase.CUSTOM -> listOf(
            RiskStep(
                name + " is a point you added",
                "EvacUp didn't make this point and can't tell you if it's a good place to go. The map and data may be outdated. Follow official instructions.",
                "Continue",
            ),
            c2,
        )
        RiskCase.FARTHER -> listOf(
            RiskStep(
                name + " isn't the nearest assembly area",
                "It may take longer to reach. The map and data may be outdated. Follow official instructions.",
                "Go there",
            ),
        )
    }
}

/** One step of the risk check. "Pick another" cancels; the forward button moves on or confirms. */
@Composable
fun RiskCheckDialog(steps: List<RiskStep>, stepIndex: Int, onPickAnother: () -> Unit, onNext: () -> Unit) {
    val step = steps[stepIndex]
    var ticked by rememberSaveable(stepIndex) { mutableStateOf(false) }
    var hint by rememberSaveable(stepIndex) { mutableStateOf(false) }
    Dialog(onDismissRequest = onPickAnother) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(18.dp))
                .background(WebColors.Paper)
                .padding(20.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            if (steps.size > 1) {
                Text("Check " + (stepIndex + 1) + " of " + steps.size, color = WebColors.InkSoft, fontWeight = FontWeight.Bold, fontSize = 14.sp)
            }
            Text(step.title, color = WebColors.Navy, fontWeight = FontWeight.ExtraBold, fontSize = 22.sp, lineHeight = 28.sp)
            Text(step.body, color = WebColors.Navy, fontSize = 16.sp, lineHeight = 22.sp)
            if (step.checkbox != null) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Checkbox(
                        checked = ticked,
                        onCheckedChange = { ticked = it; if (it) hint = false },
                        colors = CheckboxDefaults.colors(checkedColor = WebColors.Navy),
                    )
                    Text(step.checkbox, color = WebColors.Navy, fontSize = 15.sp, lineHeight = 20.sp)
                }
                if (hint) Text("Tick the box first", color = WebColors.NowOnLight, fontWeight = FontWeight.Bold, fontSize = 14.sp)
            }
            OutlineNavyButton("Pick another", onPickAnother)
            NavyButton(step.next, onClick = {
                if (step.checkbox != null && !ticked) hint = true else onNext()
            })
        }
    }
}

/** During an official tsunami alert, choosing a point in the hazard zone asks once. */
@Composable
fun HazardConfirmDialog(pointName: String, onPickAnother: () -> Unit, onGoAnyway: () -> Unit) {
    Dialog(onDismissRequest = onPickAnother) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(18.dp))
                .background(WebColors.Paper)
                .padding(20.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Text("Go to a point in the hazard zone?", color = WebColors.Navy, fontWeight = FontWeight.ExtraBold, fontSize = 22.sp)
            Text(
                "On this app's map, " + pointName + " is in the tsunami hazard zone. The map and data may be outdated. Pick a point outside the zone if you can. Follow official instructions.",
                color = WebColors.Navy, fontSize = 16.sp, lineHeight = 22.sp,
            )
            OutlineNavyButton("Pick another", onPickAnother)
            NavyButton("Go there anyway", onGoAnyway)
        }
    }
}

@Suppress("unused")
private val keepIcons = listOf(Icons.Default.ArrowUpward, Icons.Default.Check)
