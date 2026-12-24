/*
 * Copyright 2026 RidgetopWalker LLC
 * Licensed under the Apache License, Version 2.0.
 */
package com.ridgetopwalker.evacup.app.ui

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.ExpandLess
import androidx.compose.material.icons.filled.ExpandMore
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.ridgetopwalker.evacup.app.theme.EvacColors
import kotlin.math.roundToInt

/**
 * Tall, high-contrast expandable row (collapsed by default) matching Sean's
 * preference for simple, uncluttered default views with vertically centered text.
 */
@Composable
fun ExpandableRow(
    title: String,
    summary: String? = null,
    initiallyExpanded: Boolean = false,
    content: @Composable () -> Unit,
) {
    var expanded by rememberSaveable { mutableStateOf(initiallyExpanded) }
    Card(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(12.dp),
        colors = CardDefaults.cardColors(containerColor = EvacColors.Surface),
        border = BorderStroke(1.dp, EvacColors.Border),
    ) {
        Column(modifier = Modifier.fillMaxWidth()) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(min = 60.dp)
                    .clickable { expanded = !expanded }
                    .padding(horizontal = 16.dp, vertical = 12.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = title,
                        style = MaterialTheme.typography.titleMedium,
                        color = EvacColors.OnSurface,
                    )
                    if (!summary.isNullOrBlank()) {
                        Spacer(modifier = Modifier.height(2.dp))
                        Text(
                            text = summary,
                            style = MaterialTheme.typography.bodyMedium,
                            color = EvacColors.MutedText,
                        )
                    }
                }
                Icon(
                    imageVector = if (expanded) Icons.Default.ExpandLess else Icons.Default.ExpandMore,
                    contentDescription = if (expanded) "Collapse" else "Expand",
                    tint = EvacColors.OnSurface,
                )
            }
            AnimatedVisibility(visible = expanded) {
                Column(modifier = Modifier.fillMaxWidth()) {
                    HorizontalDivider(color = EvacColors.Border)
                    Column(modifier = Modifier.padding(16.dp)) {
                        content()
                    }
                }
            }
        }
    }
}

/**
 * Two-level evacuation status banner:
 * - GO_NOW: "GO NOW" with "NOW" in bold red.
 * - GO: "GO" in high-contrast amber.
 * - Otherwise: calm standby indicator.
 */
@Composable
fun AlertLevelBanner(
    action: String,
    headline: String,
    subline: String,
) {
    val bg = when (action) {
        "GO_NOW" -> EvacColors.GoNowRedContainer
        "GO" -> EvacColors.GoAmberContainer
        else -> EvacColors.SafeGreenContainer
    }
    val borderColor = when (action) {
        "GO_NOW" -> EvacColors.GoNowRed
        "GO" -> EvacColors.GoAmber
        else -> EvacColors.SafeGreen
    }

    Card(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(14.dp),
        colors = CardDefaults.cardColors(containerColor = bg),
        border = BorderStroke(2.dp, borderColor),
    ) {
        Column(modifier = Modifier.padding(18.dp)) {
            val badgeText = buildAnnotatedString {
                when (action) {
                    "GO_NOW" -> {
                        withStyle(SpanStyle(color = EvacColors.OnSurface, fontWeight = FontWeight.ExtraBold)) {
                            append("GO ")
                        }
                        withStyle(SpanStyle(color = EvacColors.GoNowRed, fontWeight = FontWeight.ExtraBold)) {
                            append("NOW")
                        }
                    }
                    "GO" -> {
                        withStyle(SpanStyle(color = EvacColors.GoAmber, fontWeight = FontWeight.ExtraBold)) {
                            append("GO")
                        }
                    }
                    else -> {
                        withStyle(SpanStyle(color = EvacColors.SafeGreen, fontWeight = FontWeight.Bold)) {
                            append("STANDBY — NO ACTIVE ALERT")
                        }
                    }
                }
            }
            Text(text = badgeText, fontSize = 24.sp, lineHeight = 30.sp)
            Spacer(modifier = Modifier.height(6.dp))
            Text(text = headline, style = MaterialTheme.typography.titleMedium, color = EvacColors.OnSurface)
            if (subline.isNotBlank()) {
                Spacer(modifier = Modifier.height(4.dp))
                Text(text = subline, style = MaterialTheme.typography.bodyMedium, color = EvacColors.MutedText)
            }
        }
    }
}

/** Unmistakable banner shown at the top of every Practice drill screen. */
@Composable
fun PracticeDrillBanner() {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .background(EvacColors.PracticeBlue)
            .padding(horizontal = 16.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.Center,
    ) {
        Text(
            text = "PRACTICE — NOT A REAL ALERT",
            color = Color.White,
            fontWeight = FontWeight.ExtraBold,
            fontSize = 14.sp,
            letterSpacing = 0.5.sp,
        )
    }
}

fun formatDistance(meters: Double): String {
    if (!meters.isFinite() || meters < 0.0) return "—"
    val feet = meters * 3.28084
    return if (feet < 1000.0) {
        feet.roundToInt().toString() + " ft"
    } else {
        val miles = meters / 1609.344
        String.format("%.1f mi", miles)
    }
}

fun formatEta(seconds: Double): String {
    if (!seconds.isFinite() || seconds < 0.0) return "—"
    val mins = (seconds / 60.0).roundToInt().coerceAtLeast(1)
    return if (mins < 60) {
        mins.toString() + " min"
    } else {
        val hrs = mins / 60
        val rem = mins % 60
        hrs.toString() + " hr " + rem.toString() + " min"
    }
}
