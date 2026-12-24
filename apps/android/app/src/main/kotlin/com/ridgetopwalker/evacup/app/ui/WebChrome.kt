/*
 * Copyright 2026 RidgetopWalker LLC
 * Licensed under the Apache License, Version 2.0.
 */
package com.ridgetopwalker.evacup.app.ui

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.filled.ArrowUpward
import androidx.compose.material.icons.filled.Download
import androidx.compose.material.icons.filled.Home
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material.icons.filled.Info
import androidx.compose.material.icons.filled.LocationOn
import androidx.compose.material.icons.filled.Map
import androidx.compose.material.icons.filled.MoreHoriz
import androidx.compose.material.icons.filled.Place
import androidx.compose.material.icons.filled.Warning
import androidx.compose.material.icons.filled.Waves
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.ridgetopwalker.evacup.R

/** Colours copied from the web app stylesheet so both platforms read the same. */
object WebColors {
    val Foam = Color(0xFFF5F4F2)
    val Paper = Color(0xFFFFFFFF)
    val Navy = Color(0xFF0B2C4B)
    val NavyShadow = Color(0xFF06182B)
    val InkSoft = Color(0xFF3A5570)
    val Line = Color(0xFFC9D4DC)
    val Brand = Color(0xFF0B9AC6)
    val TestBanner = Color(0xFFF5C518)
    val Zone = Color(0xFFF5C518)
    val Maps = Color(0xFF0A5E78)
    val Points = Color(0xFF2F6B3C)
    val Source = Color(0xFF3A5568)
    val People = Color(0xFF8A3D5C)
    val Why = Color(0xFF4E3D8F)
    val Settings = Color(0xFF0A5F62)
    val Now = Color(0xFFFF5A4E)
    val NowOnTab = Color(0xFFFF8A73)
    val NowOnLight = Color(0xFFC1121F)
    val SafeGreenBg = Color(0xFFE5F0E4)
    val HillDark = Color(0xFF2C5034)
    val TabActivePill = Color(0xFFDCE8F2)
}

enum class RowTone { ZONE, MAPS, POINTS, SOURCE, PEOPLE, WHY, SETTINGS }

fun RowTone.background(): Color = when (this) {
    RowTone.ZONE -> WebColors.Zone
    RowTone.MAPS -> WebColors.Maps
    RowTone.POINTS -> WebColors.Points
    RowTone.SOURCE -> WebColors.Source
    RowTone.PEOPLE -> WebColors.People
    RowTone.WHY -> WebColors.Why
    RowTone.SETTINGS -> WebColors.Settings
}

enum class RowIcon { PIN, DOWNLOAD, WAVES, INFO, WARNING, PEOPLE }

fun rowIconVector(icon: RowIcon): ImageVector = when (icon) {
    RowIcon.PIN -> Icons.Default.Place
    RowIcon.DOWNLOAD -> Icons.Default.Download
    RowIcon.WAVES -> Icons.Default.Waves
    RowIcon.INFO -> Icons.Default.Info
    RowIcon.WARNING -> Icons.Default.Warning
    RowIcon.PEOPLE -> Icons.Default.Place
}

/** Yellow test-build strip at the top of every screen, same text as the web app. */
@Composable
fun TestBuildBanner() {
    Box(
        modifier = Modifier
            .fillMaxWidth()
            .background(WebColors.TestBanner)
            .statusBarsPadding()
            .padding(horizontal = 16.dp, vertical = 8.dp),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            text = "Test build. Not for real emergency use. Follow official instructions.",
            color = WebColors.Navy,
            fontWeight = FontWeight.Bold,
            fontSize = 14.sp,
            lineHeight = 18.sp,
            textAlign = TextAlign.Center,
        )
    }
}

/** EvacUp logo + wordmark header used on Home. */
@Composable
fun BrandHeader(light: Boolean = false) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 20.dp, vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Image(
            painter = painterResource(R.drawable.ic_evacup_logo),
            contentDescription = null,
            modifier = Modifier
                .size(44.dp)
                .clip(RoundedCornerShape(10.dp)),
        )
        Spacer(Modifier.width(10.dp))
        Text(
            text = "EvacUp",
            color = if (light) WebColors.Foam else WebColors.Navy,
            fontWeight = FontWeight.ExtraBold,
            fontSize = 26.sp,
        )
    }
}

/** "< Back" plus optional page title, used on pushed screens. */
@Composable
fun BackHeader(onBack: () -> Unit, title: String? = null, light: Boolean = false) {
    val color = if (light) WebColors.Foam else WebColors.Navy
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 12.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Row(
            modifier = Modifier
                .clip(RoundedCornerShape(8.dp))
                .clickable(role = Role.Button, onClick = onBack)
                .padding(horizontal = 6.dp, vertical = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back", tint = color, modifier = Modifier.size(24.dp))
            Spacer(Modifier.width(6.dp))
            Text("Back", color = color, fontWeight = FontWeight.Bold, fontSize = 19.sp)
        }
        if (title != null) {
            Spacer(Modifier.width(10.dp))
            Text(title, color = color, fontWeight = FontWeight.ExtraBold, fontSize = 24.sp)
        }
    }
}

@Composable
fun PageTitle(text: String, color: Color = WebColors.Navy, modifier: Modifier = Modifier) {
    Text(
        text = text,
        color = color,
        fontWeight = FontWeight.ExtraBold,
        fontSize = 32.sp,
        lineHeight = 38.sp,
        modifier = modifier,
    )
}

/**
 * Tall colour-coded row from the web app (link row with a chevron, or an expandable
 * accordion row when [expandedContent] is given).
 */
@Composable
fun WebRow(
    tone: RowTone,
    icon: RowIcon,
    label: String,
    sublabel: String? = null,
    onClick: (() -> Unit)? = null,
    trailingChevron: Boolean = true,
    extraLines: List<Pair<String, Color?>> = emptyList(),
    trailing: (@Composable () -> Unit)? = null,
    expandedContent: (@Composable () -> Unit)? = null,
) {
    val bg = tone.background()
    val fg = if (tone == RowTone.ZONE) WebColors.Navy else Color.White
    val subFg = if (tone == RowTone.ZONE) WebColors.Navy else Color.White.copy(alpha = 0.95f)
    val expanded = rememberSaveable { mutableStateOf(false) }
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(16.dp))
            .background(bg),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .heightIn(min = 112.dp)
                .clickable(role = Role.Button) {
                    if (expandedContent != null) expanded.value = !expanded.value else onClick?.invoke()
                }
                .padding(horizontal = 16.dp, vertical = 14.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Box(
                modifier = Modifier
                    .size(60.dp)
                    .clip(RoundedCornerShape(14.dp))
                    .background(Color.White.copy(alpha = if (tone == RowTone.ZONE) 0.35f else 0.16f)),
                contentAlignment = Alignment.Center,
            ) {
                Icon(rowIconVector(icon), contentDescription = null, tint = fg, modifier = Modifier.size(30.dp))
            }
            Spacer(Modifier.width(16.dp))
            Column(modifier = Modifier.weight(1f)) {
                Text(label, color = fg, fontWeight = FontWeight.ExtraBold, fontSize = 22.sp, lineHeight = 27.sp)
                if (!sublabel.isNullOrBlank()) {
                    Text(sublabel, color = subFg, fontWeight = FontWeight.SemiBold, fontSize = 16.sp, lineHeight = 21.sp)
                }
                for ((line, color) in extraLines) {
                    Text(line, color = color ?: subFg, fontWeight = FontWeight.SemiBold, fontSize = 16.sp, lineHeight = 21.sp)
                }
            }
            if (trailing != null) {
                trailing()
            } else if (trailingChevron) {
                Icon(
                    if (expandedContent != null && expanded.value) Icons.Default.KeyboardArrowDown else Icons.AutoMirrored.Filled.KeyboardArrowRight,
                    contentDescription = null,
                    tint = fg,
                    modifier = Modifier.size(30.dp),
                )
            }
        }
        if (expandedContent != null && expanded.value) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(start = 16.dp, end = 16.dp, bottom = 16.dp),
            ) { expandedContent() }
        }
    }
}

/** "GO NOW" with NOW in the red tone, used on buttons and headings. */
fun goNowText(nowColor: Color) = buildAnnotatedString {
    append("GO ")
    withStyle(SpanStyle(color = nowColor)) { append("NOW") }
}

/** Big white GO NOW button with the up arrow and a sub line ("to high ground"). */
@Composable
fun GoNowBigButton(sub: String, onClick: () -> Unit, modifier: Modifier = Modifier, enabled: Boolean = true) {
    Column(
        modifier = modifier
            .fillMaxWidth()
            .shadow(0.dp)
            .clip(RoundedCornerShape(18.dp))
            .background(if (enabled) WebColors.Foam else WebColors.Foam.copy(alpha = 0.6f))
            .border(0.dp, Color.Transparent, RoundedCornerShape(18.dp))
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick)
            .semantics { contentDescription = "GO NOW " + sub }
            .padding(vertical = 26.dp, horizontal = 16.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Icon(Icons.Default.ArrowUpward, contentDescription = null, tint = WebColors.Navy, modifier = Modifier.size(36.dp))
            Spacer(Modifier.width(10.dp))
            Text(goNowText(WebColors.NowOnLight), color = WebColors.Navy, fontWeight = FontWeight.Black, fontSize = 40.sp)
        }
        Text(sub, color = WebColors.HillDark, fontWeight = FontWeight.Bold, fontSize = 18.sp)
    }
}

/** Navy primary button (web .btn.primary). */
@Composable
fun NavyButton(text: String, onClick: () -> Unit, modifier: Modifier = Modifier, enabled: Boolean = true, leading: ImageVector? = null) {
    Row(
        modifier = modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(14.dp))
            .background(if (enabled) WebColors.Navy else WebColors.Navy.copy(alpha = 0.45f))
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick)
            .heightIn(min = 64.dp)
            .padding(horizontal = 16.dp, vertical = 12.dp),
        horizontalArrangement = Arrangement.Center,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (leading != null) {
            Icon(leading, contentDescription = null, tint = WebColors.Foam, modifier = Modifier.size(24.dp))
            Spacer(Modifier.width(8.dp))
        }
        Text(text, color = WebColors.Foam, fontWeight = FontWeight.ExtraBold, fontSize = 20.sp, textAlign = TextAlign.Center)
    }
}

/** Outlined navy button (web .btn ghost). */
@Composable
fun OutlineNavyButton(text: String, onClick: () -> Unit, modifier: Modifier = Modifier, enabled: Boolean = true) {
    Box(
        modifier = modifier
            .clip(RoundedCornerShape(14.dp))
            .background(WebColors.Paper)
            .border(2.dp, WebColors.Navy, RoundedCornerShape(14.dp))
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick)
            .heightIn(min = 60.dp)
            .padding(horizontal = 16.dp, vertical = 12.dp),
        contentAlignment = Alignment.Center,
    ) {
        Text(text, color = WebColors.Navy, fontWeight = FontWeight.ExtraBold, fontSize = 20.sp, textAlign = TextAlign.Center)
    }
}

enum class WebTab(val label: String) { HOME("Home"), MAP("Map"), POINTS("Points"), MORE("More") }

/**
 * Five-item tab bar matching the web app: Home, Map, GO NOW (centre), Points, More.
 * The centre GO NOW tab is never "active". With no Warning it opens the GO NOW start
 * screen; during an official Tsunami Warning it starts directions at once.
 */
@Composable
fun WebTabBar(active: WebTab?, warning: Boolean, onTab: (WebTab) -> Unit, onGoNow: () -> Unit) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .background(WebColors.Paper)
            .padding(horizontal = 6.dp, vertical = 6.dp),
        verticalAlignment = Alignment.Bottom,
    ) {
        TabCell(WebTab.HOME, Icons.Default.Home, active == WebTab.HOME, Modifier.weight(1f), onTab)
        TabCell(WebTab.MAP, Icons.Default.Map, active == WebTab.MAP, Modifier.weight(1f), onTab)
        Column(
            modifier = Modifier
                .weight(1.15f)
                .padding(horizontal = 3.dp)
                .clip(RoundedCornerShape(topStart = 14.dp, topEnd = 14.dp, bottomStart = 6.dp, bottomEnd = 6.dp))
                .background(WebColors.Navy)
                .clickable(role = Role.Button, onClick = onGoNow)
                .semantics {
                    contentDescription = if (warning) {
                        "GO NOW. Official Tsunami Warning. Go to high ground."
                    } else {
                        "GO NOW. Opens the GO NOW screen."
                    }
                }
                .padding(vertical = 8.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Icon(Icons.Default.ArrowUpward, contentDescription = null, tint = WebColors.Foam, modifier = Modifier.size(30.dp))
            Text(goNowText(WebColors.NowOnTab), color = WebColors.Foam, fontWeight = FontWeight.Black, fontSize = 14.sp)
        }
        TabCell(WebTab.POINTS, Icons.Default.LocationOn, active == WebTab.POINTS, Modifier.weight(1f), onTab)
        TabCell(WebTab.MORE, Icons.Default.MoreHoriz, active == WebTab.MORE, Modifier.weight(1f), onTab)
    }
}

@Composable
private fun TabCell(tab: WebTab, icon: ImageVector, selected: Boolean, modifier: Modifier, onTab: (WebTab) -> Unit) {
    Column(
        modifier = modifier
            .clip(RoundedCornerShape(12.dp))
            .clickable(role = Role.Tab) { onTab(tab) }
            .padding(vertical = 4.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Box(
            modifier = Modifier
                .clip(RoundedCornerShape(16.dp))
                .background(if (selected) WebColors.TabActivePill else Color.Transparent)
                .padding(horizontal = 18.dp, vertical = 4.dp),
        ) {
            Icon(icon, contentDescription = null, tint = if (selected) WebColors.Navy else WebColors.InkSoft, modifier = Modifier.size(26.dp))
        }
        Text(
            tab.label,
            color = if (selected) WebColors.Navy else WebColors.InkSoft,
            fontWeight = if (selected) FontWeight.ExtraBold else FontWeight.SemiBold,
            fontSize = 13.sp,
        )
    }
}

/** Warning bar above the tab bar, shown only during an official Tsunami Warning. One tap starts directions. */
@Composable
fun WarningGoNowBar(onClick: () -> Unit) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .background(WebColors.Paper)
            .padding(horizontal = 12.dp, vertical = 6.dp)
            .clip(RoundedCornerShape(14.dp))
            .background(WebColors.Navy)
            .clickable(role = Role.Button, onClick = onClick)
            .semantics { contentDescription = "GO NOW. Official Tsunami Warning. Go to high ground." }
            .padding(horizontal = 16.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(Icons.Default.ArrowUpward, contentDescription = null, tint = WebColors.Foam, modifier = Modifier.size(30.dp))
        Spacer(Modifier.width(12.dp))
        Column(Modifier.weight(1f)) {
            Text(goNowText(WebColors.NowOnTab), color = WebColors.Foam, fontWeight = FontWeight.Black, fontSize = 22.sp)
            Text("Official Tsunami Warning · go to high ground", color = WebColors.Foam, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
        }
        Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, contentDescription = null, tint = WebColors.Foam, modifier = Modifier.size(28.dp))
    }
}

/** Official alert banner (Advisory / Watch / other official messages). Opens the official alert screen. */
@Composable
fun OfficialAlertBanner(eventName: String, issuerLine: String, onClick: () -> Unit, inline: Boolean = false) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .then(if (inline) Modifier else Modifier.padding(horizontal = 12.dp, vertical = 6.dp))
            .clip(RoundedCornerShape(14.dp))
            .background(Color(0xFFFBF3E0))
            .border(2.dp, Color(0xFF7A4E00), RoundedCornerShape(14.dp))
            .clickable(role = Role.Button, onClick = onClick)
            .semantics { contentDescription = "Official alert: " + eventName + ". " + issuerLine }
            .padding(horizontal = 14.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(Icons.Default.Warning, contentDescription = null, tint = Color(0xFF7A4E00), modifier = Modifier.size(24.dp))
        Spacer(Modifier.width(10.dp))
        Column(Modifier.weight(1f)) {
            Text(eventName, color = WebColors.Navy, fontWeight = FontWeight.ExtraBold, fontSize = 17.sp)
            if (issuerLine.isNotBlank()) Text(issuerLine, color = WebColors.InkSoft, fontSize = 14.sp)
        }
        Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, contentDescription = null, tint = WebColors.Navy, modifier = Modifier.size(26.dp))
    }
}

/** Small round map button (eye, locate, compass). */
@Composable
fun MapRoundButton(contentDescription: String, onClick: () -> Unit, content: @Composable () -> Unit) {
    Box(
        modifier = Modifier
            .size(48.dp)
            .shadow(3.dp, CircleShape)
            .clip(CircleShape)
            .background(WebColors.Paper)
            .border(2.dp, WebColors.Navy, CircleShape)
            .clickable(role = Role.Button, onClick = onClick)
            .semantics { this.contentDescription = contentDescription },
        contentAlignment = Alignment.Center,
    ) { content() }
}

@Composable
fun PracticeBanner() {
    Box(
        modifier = Modifier
            .fillMaxWidth()
            .background(WebColors.TestBanner)
            .padding(vertical = 8.dp),
        contentAlignment = Alignment.Center,
    ) {
        Text("PRACTICE — NOT A REAL ALERT", color = WebColors.Navy, fontWeight = FontWeight.Black, fontSize = 15.sp)
    }
}

