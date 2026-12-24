/*
 * Copyright 2026 RidgetopWalker LLC
 * Licensed under the Apache License, Version 2.0.
 */
package com.ridgetopwalker.evacup.app.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.ridgetopwalker.evacup.app.data.AlertsSnapshot
import com.ridgetopwalker.evacup.app.theme.EvacColors
import com.ridgetopwalker.evacup.core.areas.AreaIndexEntry

/**
 * Official NWS Alerts screen with active bulletins and searchable 30-day local
 * history. Alert fetches name ONLY the selected area's state code — raw GPS
 * coordinates are never transmitted.
 */
@Composable
fun AlertsScreen(
    activeArea: AreaIndexEntry?,
    snapshot: AlertsSnapshot,
    refreshing: Boolean,
    onRefresh: () -> Unit,
) {
    var query by remember { mutableStateOf("") }
    val filteredHistory = remember(snapshot.history30Days, query) {
        val q = query.trim().lowercase()
        if (q.isEmpty()) snapshot.history30Days
        else snapshot.history30Days.filter {
            it.event.lowercase().contains(q)
                || it.headline.lowercase().contains(q)
                || it.description.lowercase().contains(q)
                || it.areaDesc.lowercase().contains(q)
        }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            Text("Official Alerts", style = MaterialTheme.typography.headlineMedium)
            Button(onClick = onRefresh, enabled = activeArea != null && !refreshing) {
                Text(if (refreshing) "Checking..." else "Refresh")
            }
        }

        Text(
            text = if (activeArea != null) {
                "Area-only NWS feed for " + activeArea.name + " (" + activeArea.alerts.nwsAreas.joinToString(", ") + "). No GPS coordinates are sent."
            } else {
                "Select an evacuation area in More to check official alerts."
            },
            style = MaterialTheme.typography.bodyMedium,
            color = EvacColors.MutedText,
        )

        if (snapshot.activeAlerts.isEmpty()) {
            Card(
                modifier = Modifier.fillMaxWidth(),
                shape = RoundedCornerShape(12.dp),
                colors = CardDefaults.cardColors(containerColor = EvacColors.SafeGreenContainer),
                border = BorderStroke(1.dp, EvacColors.SafeGreen),
            ) {
                Text(
                    text = "No active official tsunami or coastal alerts for this area.",
                    modifier = Modifier.padding(16.dp),
                    style = MaterialTheme.typography.titleMedium,
                    color = EvacColors.SafeGreen,
                )
            }
        } else {
            for (alert in snapshot.activeAlerts) {
                val info = alert.info.firstOrNull() ?: continue
                Card(
                    modifier = Modifier.fillMaxWidth(),
                    shape = RoundedCornerShape(12.dp),
                    colors = CardDefaults.cardColors(containerColor = EvacColors.GoNowRedContainer),
                    border = BorderStroke(2.dp, EvacColors.GoNowRed),
                ) {
                    Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        Text(info.event, fontWeight = FontWeight.Bold, color = EvacColors.GoNowRed, style = MaterialTheme.typography.titleLarge)
                        info.headline?.let { Text(it, style = MaterialTheme.typography.titleMedium) }
                        info.instruction?.let { Text(it, style = MaterialTheme.typography.bodyMedium) }
                        Text("Sent: " + alert.sent, style = MaterialTheme.typography.bodyMedium, color = EvacColors.MutedText)
                    }
                }
            }
        }

        Text("30-Day Local History (" + filteredHistory.size + ")", style = MaterialTheme.typography.titleLarge)
        OutlinedTextField(
            value = query,
            onValueChange = { query = it },
            label = { Text("Search 30-day alert history") },
            singleLine = true,
            modifier = Modifier.fillMaxWidth(),
        )

        if (filteredHistory.isEmpty()) {
            Text(
                text = "No saved alerts in the past 30 days.",
                style = MaterialTheme.typography.bodyMedium,
                color = EvacColors.MutedText,
            )
        } else {
            for (rec in filteredHistory) {
                ExpandableRow(title = rec.event, summary = rec.sent + " • " + rec.severity) {
                    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        if (rec.headline.isNotBlank()) Text(rec.headline, fontWeight = FontWeight.SemiBold)
                        if (rec.description.isNotBlank()) Text(rec.description, style = MaterialTheme.typography.bodyMedium)
                        if (rec.instruction.isNotBlank()) Text("Instruction: " + rec.instruction, style = MaterialTheme.typography.bodyMedium)
                    }
                }
            }
        }
    }
}
