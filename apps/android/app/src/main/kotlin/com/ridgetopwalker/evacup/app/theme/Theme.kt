/*
 * Copyright 2026 RidgetopWalker LLC
 * Licensed under the Apache License, Version 2.0.
 */
package com.ridgetopwalker.evacup.app.theme

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Typography
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.sp

/**
 * High-contrast, daylight-readable color palette for emergency use.
 *
 * Alert semantics (per Sean's UX spec):
 * - GO: amber/orange preparation & movement cue
 * - GO NOW: urgent evacuation cue with "NOW" highlighted in bold red
 * - Safe / Standby: calm coastal green & slate
 * - Practice: unmistakable blue/indigo drill header so drills never look real
 */
object EvacColors {
    val Background = Color(0xFFF7F8FA)
    val Surface = Color(0xFFFFFFFF)
    val OnSurface = Color(0xFF111827)
    val MutedText = Color(0xFF4B5563)
    val Border = Color(0xFFD1D5DB)

    val GoAmber = Color(0xFFD97706)
    val GoAmberContainer = Color(0xFFFEF3C7)
    val GoNowRed = Color(0xFFDC2626)
    val GoNowRedContainer = Color(0xFFFEE2E2)
    val SafeGreen = Color(0xFF15803D)
    val SafeGreenContainer = Color(0xFFDCFCE7)
    val PracticeBlue = Color(0xFF1D4ED8)
    val PracticeBlueContainer = Color(0xFFDBEAFE)
}

private val EvacLightColorScheme = lightColorScheme(
    primary = EvacColors.PracticeBlue,
    onPrimary = Color.White,
    secondary = EvacColors.SafeGreen,
    onSecondary = Color.White,
    error = EvacColors.GoNowRed,
    onError = Color.White,
    background = EvacColors.Background,
    onBackground = EvacColors.OnSurface,
    surface = EvacColors.Surface,
    onSurface = EvacColors.OnSurface,
    outline = EvacColors.Border,
)

private val EvacTypography = Typography(
    headlineLarge = TextStyle(fontSize = 28.sp, fontWeight = FontWeight.Bold, lineHeight = 34.sp),
    headlineMedium = TextStyle(fontSize = 22.sp, fontWeight = FontWeight.Bold, lineHeight = 28.sp),
    titleLarge = TextStyle(fontSize = 18.sp, fontWeight = FontWeight.SemiBold, lineHeight = 24.sp),
    titleMedium = TextStyle(fontSize = 16.sp, fontWeight = FontWeight.SemiBold, lineHeight = 22.sp),
    bodyLarge = TextStyle(fontSize = 16.sp, fontWeight = FontWeight.Normal, lineHeight = 22.sp),
    bodyMedium = TextStyle(fontSize = 14.sp, fontWeight = FontWeight.Normal, lineHeight = 20.sp),
    labelLarge = TextStyle(fontSize = 15.sp, fontWeight = FontWeight.SemiBold, lineHeight = 20.sp),
)

@Composable
fun EvacUpTheme(content: @Composable () -> Unit) {
    MaterialTheme(
        colorScheme = EvacLightColorScheme,
        typography = EvacTypography,
        content = content,
    )
}
