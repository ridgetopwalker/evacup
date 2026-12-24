/*
 * Copyright 2026 RidgetopWalker LLC
 * Licensed under the Apache License, Version 2.0.
 */
package com.ridgetopwalker.evacup.app.ui

import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.OpenInNew
import androidx.compose.material3.Icon
import androidx.compose.material3.OutlinedTextField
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
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.ridgetopwalker.evacup.app.data.AlertsSnapshot

/**
 * Official alert screen (opened from the official alert banner), matching the web app:
 * headline, status note, "EvacUp guidance" Why and Source & time rows, and the
 * "View official alert on tsunami.gov" link. The 30-day alert history that used to be
 * the Alerts tab stays available below, since the web app has no separate Alerts tab.
 */
@Composable
fun AlertDetailScreen(
    alert: HomeAlertState,
    officialHeadline: String?,
    officialBody: List<String>,
    whyParagraphs: List<String>,
    sourceLines: List<String>,
    snapshot: AlertsSnapshot,
    onRefresh: () -> Unit,
    refreshing: Boolean,
    onBack: () -> Unit,
) {
    val context = LocalContext.current
    var historyQuery by rememberSaveable { mutableStateOf("") }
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
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            val official = alert.kind == AlertKind.WARNING || alert.kind == AlertKind.ADVISORY || alert.kind == AlertKind.OTHER
            if (official) {
                PageTitle(officialHeadline?.takeIf { it.isNotBlank() } ?: alert.eventName)
                for (p in officialBody) Text(p, color = WebColors.Navy, fontSize = 17.sp, lineHeight = 24.sp)
            } else if (alert.kind == AlertKind.NONE_STALE) {
                PageTitle("We don't have enough data")
                Column(
                    Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(12.dp))
                        .background(Color(0xFFFBF3E0))
                        .padding(16.dp),
                    verticalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    Text("The alert feed is stale or unavailable. This is not an all-clear.", color = WebColors.Navy, fontWeight = FontWeight.Bold, fontSize = 17.sp)
                    Text("Last update time unknown", color = WebColors.Navy, fontWeight = FontWeight.Bold, fontSize = 17.sp)
                    Text("Follow local officials.", color = WebColors.Navy, fontWeight = FontWeight.Bold, fontSize = 17.sp)
                }
            } else {
                PageTitle("No active official alert")
                Text("A strong earthquake is your tsunami warning. Don't wait for an alert.", color = WebColors.InkSoft, fontSize = 17.sp)
            }
            Text("EvacUp guidance", color = WebColors.Navy, fontWeight = FontWeight.ExtraBold, fontSize = 16.sp)
            WebRow(RowTone.WHY, RowIcon.INFO, "Why", expandedContent = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    for (p in whyParagraphs) Text(p, color = Color.White, fontSize = 16.sp, lineHeight = 22.sp)
                }
            })
            WebRow(RowTone.SOURCE, RowIcon.INFO, "Source & time", expandedContent = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    for (p in sourceLines) Text(p, color = Color.White, fontSize = 16.sp, lineHeight = 22.sp)
                }
            })
            Spacer(Modifier.height(8.dp))
            Row(
                Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(14.dp))
                    .background(WebColors.Paper)
                    .border(2.dp, WebColors.Navy, RoundedCornerShape(14.dp))
                    .clickable(role = Role.Button) {
                        runCatching {
                            context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse("https://www.tsunami.gov/")))
                        }
                    }
                    .padding(18.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text("View official alert on tsunami.gov", color = WebColors.Navy, fontWeight = FontWeight.ExtraBold, fontSize = 20.sp, modifier = Modifier.weight(1f))
                Icon(Icons.AutoMirrored.Filled.OpenInNew, contentDescription = null, tint = WebColors.Navy)
            }

            Spacer(Modifier.height(8.dp))
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("Past alerts (30 days)", color = WebColors.Navy, fontWeight = FontWeight.ExtraBold, fontSize = 20.sp, modifier = Modifier.weight(1f))
                Box(Modifier.width(130.dp)) {
                    OutlineNavyButton(if (refreshing) "Checking…" else "Refresh", onRefresh)
                }
            }
            OutlinedTextField(
                value = historyQuery,
                onValueChange = { historyQuery = it },
                label = { Text("Search 30-day alert history") },
                singleLine = true,
                modifier = Modifier.fillMaxWidth(),
            )
            val q = historyQuery.trim().lowercase()
            val history = snapshot.history30Days.filter {
                q.isEmpty() || it.event.lowercase().contains(q) || it.headline.lowercase().contains(q) || it.description.lowercase().contains(q)
            }
            if (history.isEmpty()) {
                Text("No saved alerts in the past 30 days.", color = WebColors.InkSoft, fontSize = 16.sp)
            }
            for (rec in history) {
                Column(
                    Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(12.dp))
                        .background(WebColors.Paper)
                        .border(1.dp, WebColors.Line, RoundedCornerShape(12.dp))
                        .padding(12.dp),
                    verticalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    Text(rec.event, color = WebColors.Navy, fontWeight = FontWeight.ExtraBold, fontSize = 17.sp)
                    if (rec.headline.isNotBlank()) Text(rec.headline, color = WebColors.Navy, fontSize = 15.sp)
                    Text("Sent: " + rec.sent, color = WebColors.InkSoft, fontSize = 13.sp)
                }
            }
            Spacer(Modifier.height(16.dp))
        }
    }
}
