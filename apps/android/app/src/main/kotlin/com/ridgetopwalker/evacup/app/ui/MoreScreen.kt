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
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.Map
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.ridgetopwalker.evacup.app.data.UnitsPreference

/** More tab: test notice, Distance units, Offline maps, Layers, About, Open-source licences. */
@Composable
fun MoreScreen(
    unitsPref: UnitsPreference,
    automaticUnitsLabel: String,
    onUnitsChange: (UnitsPreference) -> Unit,
    onOpenOfflineMaps: () -> Unit,
    onOpenLayers: () -> Unit,
    onOpenAbout: () -> Unit,
    onOpenLicences: () -> Unit,
) {
    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(WebColors.Foam)
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 20.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        Spacer(Modifier.height(4.dp))
        PageTitle("More")
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(14.dp))
                .background(WebColors.Paper)
                .border(1.5.dp, WebColors.Line, RoundedCornerShape(14.dp))
                .padding(16.dp),
        ) {
            Text(
                "Test build. Not for real emergency use. Follow official instructions.",
                color = WebColors.InkSoft,
                fontSize = 16.sp,
                lineHeight = 22.sp,
            )
        }
        UnitsChooser(unitsPref, automaticUnitsLabel, onUnitsChange)
        WebRow(RowTone.MAPS, RowIcon.DOWNLOAD, "Offline maps", onClick = onOpenOfflineMaps)
        WebRow(RowTone.ZONE, RowIcon.PIN, "Layers", onClick = onOpenLayers)
        WebRow(RowTone.SOURCE, RowIcon.INFO, "About", onClick = onOpenAbout)
        WebRow(RowTone.SOURCE, RowIcon.INFO, "Open-source licences", onClick = onOpenLicences)
        Spacer(Modifier.height(12.dp))
    }
}

@Composable
fun UnitsChooser(unitsPref: UnitsPreference, automaticUnitsLabel: String, onUnitsChange: (UnitsPreference) -> Unit) {
    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Text("Distance units", color = WebColors.Navy, fontWeight = FontWeight.ExtraBold, fontSize = 21.sp)
        RadioOption("Automatic · " + automaticUnitsLabel, unitsPref == UnitsPreference.AUTOMATIC) { onUnitsChange(UnitsPreference.AUTOMATIC) }
        RadioOption("Feet and miles", unitsPref == UnitsPreference.IMPERIAL) { onUnitsChange(UnitsPreference.IMPERIAL) }
        RadioOption("Metres and km", unitsPref == UnitsPreference.METRIC) { onUnitsChange(UnitsPreference.METRIC) }
    }
}

@Composable
fun RadioOption(label: String, selected: Boolean, onClick: () -> Unit) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(12.dp))
            .background(WebColors.Paper)
            .border(2.dp, WebColors.Navy, RoundedCornerShape(12.dp))
            .clickable(role = Role.RadioButton, onClick = onClick)
            .padding(horizontal = 14.dp, vertical = 14.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(
            modifier = Modifier
                .size(24.dp)
                .clip(CircleShape)
                .border(2.dp, if (selected) Color(0xFF1A73E8) else Color(0xFF5F6368), CircleShape),
            contentAlignment = Alignment.Center,
        ) {
            if (selected) {
                Box(
                    Modifier
                        .size(12.dp)
                        .clip(CircleShape)
                        .background(Color(0xFF1A73E8)),
                )
            }
        }
        Spacer(Modifier.width(14.dp))
        Text(label, color = WebColors.Navy, fontWeight = FontWeight.Bold, fontSize = 18.sp)
    }
}

/** Settings (reached from Details > Distance units): units plus Downloaded areas. */
@Composable
fun SettingsScreen(
    unitsPref: UnitsPreference,
    automaticUnitsLabel: String,
    onUnitsChange: (UnitsPreference) -> Unit,
    onOpenDownloadedAreas: () -> Unit,
    onBack: () -> Unit,
) {
    Column(
        Modifier
            .fillMaxSize()
            .background(WebColors.Foam),
    ) {
        BackHeader(onBack)
        Column(
            Modifier
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 20.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            PageTitle("Settings", color = WebColors.HillDark)
            UnitsChooser(unitsPref, automaticUnitsLabel, onUnitsChange)
            WebRow(RowTone.MAPS, RowIcon.DOWNLOAD, "Downloaded areas", onClick = onOpenDownloadedAreas)
        }
    }
}

/** Offline maps: Auto-download on alert switch, Download maps for my area, About. */
@Composable
fun OfflineMapsScreen(
    autoDownload: Boolean,
    onAutoDownloadChange: (Boolean) -> Unit,
    mapsSavedText: String?,
    onDownloadMaps: () -> Unit,
    onOpenAbout: () -> Unit,
    onBack: () -> Unit,
) {
    Column(
        Modifier
            .fillMaxSize()
            .background(WebColors.Foam),
    ) {
        BackHeader(onBack)
        Column(
            Modifier
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 20.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            PageTitle("Offline maps", color = WebColors.HillDark)
            WebRow(
                tone = RowTone.SETTINGS,
                icon = RowIcon.DOWNLOAD,
                label = "Auto-download on alert",
                trailingChevron = false,
                trailing = {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Switch(
                            checked = autoDownload,
                            onCheckedChange = onAutoDownloadChange,
                            colors = SwitchDefaults.colors(checkedTrackColor = Color(0xFF06403F)),
                        )
                        Icon(Icons.Default.Map, contentDescription = null, tint = Color.Transparent, modifier = Modifier.size(0.dp))
                    }
                },
                expandedContent = {
                    Text(
                        "When an official alert is detected, EvacUp downloads a tight map and route pack for your area if it is not already on this device.",
                        color = Color.White,
                        fontSize = 16.sp,
                        lineHeight = 22.sp,
                    )
                },
            )
            WebRow(RowTone.MAPS, RowIcon.DOWNLOAD, "Download maps for my area", mapsSavedText, onClick = onDownloadMaps)
            WebRow(RowTone.SOURCE, RowIcon.INFO, "About", onClick = onOpenAbout)
        }
    }
}

/** Layers: OSM base always on, Topo / hillshade switch, the must-keep layers. */
@Composable
fun LayersScreen(topoShown: Boolean, onTopoChange: (Boolean) -> Unit, onBack: () -> Unit) {
    Column(
        Modifier
            .fillMaxSize()
            .background(WebColors.Foam),
    ) {
        BackHeader(onBack)
        Column(
            Modifier
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 20.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            PageTitle("Layers", color = WebColors.HillDark)
            Spacer(Modifier.height(10.dp))
            LayerLine("OSM base (offline)", null, false) {}
            LayerLine("Topo / hillshade", topoShown, true, onTopoChange)
            LayerLine("Tsunami zones", null, false) {}
            LayerLine("Evacuation points", null, false) {}
            LayerLine("Evacuation route", null, false) {}
            Text("These map layers stay visible.", color = WebColors.InkSoft, fontSize = 16.sp)
        }
    }
}

@Composable
private fun LayerLine(label: String, checked: Boolean?, editable: Boolean, onChange: (Boolean) -> Unit) {
    Row(
        Modifier
            .fillMaxWidth()
            .padding(vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(label, color = WebColors.InkSoft, fontSize = 19.sp, modifier = Modifier.weight(1f))
        if (checked == null) {
            Text("Always on", color = WebColors.HillDark, fontWeight = FontWeight.Bold, fontSize = 15.sp)
        } else {
            Switch(
                checked = checked,
                onCheckedChange = if (editable) onChange else null,
                colors = SwitchDefaults.colors(checkedTrackColor = WebColors.HillDark),
            )
        }
    }
}

data class AboutSection(val heading: String, val paragraphs: List<String>)

@Composable
fun AboutScreen(sections: List<AboutSection>, onBack: () -> Unit) {
    Column(
        Modifier
            .fillMaxSize()
            .background(WebColors.Foam),
    ) {
        BackHeader(onBack)
        Column(
            Modifier
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 20.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            PageTitle("About", color = WebColors.HillDark)
            Text("Test build. Not for real emergency use. Follow official instructions.", color = WebColors.InkSoft, fontSize = 16.sp)
            for (s in sections) {
                Spacer(Modifier.height(6.dp))
                Text(s.heading, color = WebColors.Navy, fontWeight = FontWeight.ExtraBold, fontSize = 22.sp)
                for (p in s.paragraphs) {
                    Text(p, color = WebColors.Navy, fontSize = 17.sp, lineHeight = 24.sp)
                }
            }
            Spacer(Modifier.height(16.dp))
        }
    }
}

@Composable
fun LicencesScreen(notices: String, onBack: () -> Unit) {
    Column(
        Modifier
            .fillMaxSize()
            .background(WebColors.Foam),
    ) {
        BackHeader(onBack)
        Column(
            Modifier
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 20.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            PageTitle("Open-source licences", color = WebColors.HillDark)
            Text("© OpenStreetMap contributors", color = WebColors.Navy, fontSize = 16.sp)
            Text("Map style based on Protomaps", color = WebColors.Navy, fontSize = 16.sp)
            Text("Third-party notices", color = WebColors.Navy, fontWeight = FontWeight.ExtraBold, fontSize = 22.sp)
            Box(
                Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(12.dp))
                    .background(WebColors.Paper)
                    .border(1.dp, WebColors.Line, RoundedCornerShape(12.dp))
                    .padding(12.dp),
            ) {
                Text(notices, color = WebColors.Navy, fontSize = 13.sp, lineHeight = 18.sp, fontFamily = FontFamily.Monospace)
            }
            Spacer(Modifier.height(16.dp))
        }
    }
}

/** One entry of "Choose your area": a town (place) that belongs to a downloadable area pack. */
data class AreaChoice(
    val areaId: String,
    val placeId: String?,
    val display: String,
    val detail: String,
    val current: Boolean,
)

/** "Choose your area": Use my location, search, A-Z list of supported towns. */
@Composable
fun ChooseAreaScreen(
    choices: List<AreaChoice>,
    query: String,
    onQueryChange: (String) -> Unit,
    showBack: Boolean,
    onBack: () -> Unit,
    onUseMyLocation: () -> Unit,
    onPick: (AreaChoice) -> Unit,
    statusMessage: String?,
    busy: Boolean,
) {
    Column(
        Modifier
            .fillMaxSize()
            .background(WebColors.Foam),
    ) {
        if (showBack) BackHeader(onBack)
        Column(
            Modifier
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 20.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Spacer(Modifier.height(4.dp))
            PageTitle("Choose your area")
            if (!showBack) {
                Text(
                    "EvacUp shows the map and points for your area. Use your location, or choose your area from the list.",
                    color = WebColors.InkSoft, fontSize = 17.sp, lineHeight = 23.sp,
                )
            }
            NavyButton(if (busy) "Finding your area…" else "Use my location", onUseMyLocation, enabled = !busy)
            if (!statusMessage.isNullOrBlank()) {
                Text(statusMessage, color = WebColors.InkSoft, fontSize = 15.sp)
            }
            Row(
                Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(12.dp))
                    .background(WebColors.Paper)
                    .border(2.dp, WebColors.Navy, RoundedCornerShape(12.dp))
                    .padding(horizontal = 12.dp, vertical = 14.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Icon(Icons.Default.Search, contentDescription = null, tint = WebColors.InkSoft)
                Spacer(Modifier.width(8.dp))
                Box(Modifier.weight(1f)) {
                    if (query.isEmpty()) Text("Search towns or counties", color = WebColors.InkSoft, fontSize = 17.sp)
                    BasicTextField(
                        value = query,
                        onValueChange = onQueryChange,
                        singleLine = true,
                        textStyle = TextStyle(color = WebColors.Navy, fontSize = 17.sp),
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
            }
            Text("EvacUp keeps your choice on this device only.", color = WebColors.InkSoft, fontSize = 14.sp)
            val q = query.trim().lowercase()
            val shown = choices.filter { q.isEmpty() || it.display.lowercase().contains(q) || it.detail.lowercase().contains(q) }
                .sortedBy { it.display.lowercase() }
            Text(
                if (q.isEmpty()) "SUPPORTED AREAS · A–Z" else shown.size.toString() + (if (shown.size == 1) " RESULT" else " RESULTS"),
                color = WebColors.InkSoft, fontWeight = FontWeight.ExtraBold, fontSize = 14.sp, letterSpacing = 1.sp,
            )
            if (shown.isEmpty()) {
                Text("No towns or counties match.", color = WebColors.InkSoft, fontSize = 16.sp)
            }
            for (c in shown) {
                Row(
                    Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(12.dp))
                        .background(WebColors.Paper)
                        .border(if (c.current) 2.5.dp else 1.5.dp, if (c.current) WebColors.Navy else WebColors.Line, RoundedCornerShape(12.dp))
                        .clickable(role = Role.Button) { onPick(c) }
                        .padding(horizontal = 14.dp, vertical = 12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Icon(Icons.Default.Map, contentDescription = null, tint = WebColors.InkSoft, modifier = Modifier.size(26.dp))
                    Spacer(Modifier.width(12.dp))
                    Column(Modifier.weight(1f)) {
                        Text(c.display, color = WebColors.Navy, fontWeight = FontWeight.ExtraBold, fontSize = 18.sp)
                        Text(c.detail, color = WebColors.InkSoft, fontWeight = FontWeight.SemiBold, fontSize = 15.sp)
                        if (c.current) Text("Current area", color = WebColors.InkSoft, fontWeight = FontWeight.SemiBold, fontSize = 15.sp)
                    }
                    Icon(Icons.Default.CheckCircle, contentDescription = null, tint = if (c.current) WebColors.HillDark else Color.Transparent)
                }
            }
            Spacer(Modifier.height(16.dp))
        }
    }
}

data class DownloadAreaRow(
    val areaId: String,
    val name: String,
    val detail: String,
    val downloaded: Boolean,
    val active: Boolean,
    val downloading: Boolean,
    val progress: Float,
)

/** Downloaded areas: download, verify, switch and remove offline area packs. */
@Composable
fun DownloadedAreasScreen(
    rows: List<DownloadAreaRow>,
    statusMessage: String?,
    onRefreshCatalog: () -> Unit,
    onDownload: (String) -> Unit,
    onUse: (String) -> Unit,
    onDelete: (String) -> Unit,
    onBack: () -> Unit,
) {
    Column(
        Modifier
            .fillMaxSize()
            .background(WebColors.Foam),
    ) {
        BackHeader(onBack)
        Column(
            Modifier
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 20.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            PageTitle("Downloaded areas", color = WebColors.Maps)
            if (!statusMessage.isNullOrBlank()) Text(statusMessage, color = WebColors.InkSoft, fontSize = 15.sp)
            if (rows.isEmpty()) {
                Text("Connect briefly to load the list of areas.", color = WebColors.InkSoft, fontSize = 16.sp)
                OutlineNavyButton("Refresh list", onRefreshCatalog)
            }
            for (r in rows) {
                Column(
                    Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(14.dp))
                        .background(WebColors.Paper)
                        .border(1.5.dp, WebColors.Line, RoundedCornerShape(14.dp))
                        .padding(14.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Text(r.name + if (r.active) " · Current area" else "", color = WebColors.Navy, fontWeight = FontWeight.ExtraBold, fontSize = 18.sp)
                    Text(r.detail, color = WebColors.InkSoft, fontSize = 15.sp)
                    if (r.downloading) LinearProgressIndicator(progress = { r.progress }, modifier = Modifier.fillMaxWidth())
                    Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        if (r.downloaded) {
                            Box(Modifier.weight(1f)) { NavyButton(if (r.active) "Current area" else "Use this area", { onUse(r.areaId) }, enabled = !r.active) }
                            Box(Modifier.weight(1f)) { OutlineNavyButton("Remove", { onDelete(r.areaId) }) }
                        } else {
                            Box(Modifier.weight(1f)) { NavyButton(if (r.downloading) "Downloading…" else "Download maps", { onDownload(r.areaId) }, enabled = !r.downloading) }
                        }
                    }
                }
            }
            Spacer(Modifier.height(16.dp))
        }
    }
}
