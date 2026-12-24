/*
 * Copyright 2026 RidgetopWalker LLC
 * Licensed under the Apache License, Version 2.0.
 */
package com.ridgetopwalker.evacup.app.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

/** One row of "My evacuation points". */
data class PointListItem(
    val id: String,
    val name: String,
    val detailLines: List<String>,
    val custom: Boolean,
    val inZone: Boolean,
    val hasLocation: Boolean,
    val distanceText: String,
)

/**
 * Points tab, like the web app: "My evacuation points" heading, one colour row per point
 * (green outside the hazard zone, yellow inside it), and the "+ Add a point" button that
 * opens the "Name this point" form. Tapping a row opens the Map focused on that point.
 */
@Composable
fun PointsScreen(
    points: List<PointListItem>,
    packLoaded: Boolean,
    canSaveAtCurrentLocation: Boolean,
    onOpenPoint: (String) -> Unit,
    onSaveNamedPoint: (String) -> Unit,
    onDeleteCustomPoint: (String) -> Unit,
    onRenameCustomPoint: (String, String) -> Unit,
) {
    // Id (without the "custom-" prefix) of the custom point whose Edit dialog is open, if any.
    var editingId by rememberSaveable { mutableStateOf<String?>(null) }
    var adding by rememberSaveable { mutableStateOf(false) }
    var name by rememberSaveable { mutableStateOf("") }
    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(WebColors.Foam),
    ) {
        Column(
            modifier = Modifier
                .weight(1f)
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 20.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            Spacer(Modifier.height(4.dp))
            PageTitle("My evacuation points", color = WebColors.HillDark)
            if (!packLoaded) {
                Text("Download maps for your area to see official assembly areas.", color = WebColors.InkSoft, fontSize = 16.sp)
            }
            for (p in points) {
                val lines = mutableListOf<Pair<String, Color?>>()
                for (d in p.detailLines) lines.add(d to null)
                if (p.custom) lines.add("My point · Not official" to null)
                if (p.custom && p.inZone) lines.add("⚠ Inside a tsunami hazard zone" to null)
                if (p.custom && !p.hasLocation) lines.add("No map location is saved for this point." to null)
                if (p.distanceText.isNotBlank()) lines.add(p.distanceText to null)
                WebRow(
                    tone = if (p.inZone) RowTone.ZONE else RowTone.POINTS,
                    icon = if (p.inZone) RowIcon.WARNING else RowIcon.PIN,
                    label = p.name,
                    extraLines = lines,
                    onClick = { onOpenPoint(p.id) },
                )
                // Custom points get a small Edit button (rename or remove) instead of a large Remove button.
                if (p.custom) {
                    CustomPointEditRow(p.name) { editingId = p.id.removePrefix("custom-") }
                }
            }
            if (adding) {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(16.dp))
                        .background(WebColors.Paper)
                        .padding(16.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    Text("Name this point", color = WebColors.Navy, fontWeight = FontWeight.Bold, fontSize = 17.sp)
                    OutlinedTextField(
                        value = name,
                        onValueChange = { if (it.length <= 80) name = it },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth(),
                    )
                    Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        Box(Modifier.weight(1f)) {
                            NavyButton("Save on this device", onClick = {
                                if (name.isNotBlank()) {
                                    onSaveNamedPoint(name.trim())
                                    name = ""
                                    adding = false
                                }
                            }, enabled = name.isNotBlank() && canSaveAtCurrentLocation)
                        }
                        Box(Modifier.weight(1f)) {
                            OutlineNavyButton("Cancel", onClick = { adding = false; name = "" })
                        }
                    }
                    Text(
                        if (canSaveAtCurrentLocation) {
                            "Saved only on this device. Nothing is sent to a server."
                        } else {
                            "Your current location isn't available, so this point can't be placed yet. Long-press the Map to add a point there instead."
                        },
                        color = WebColors.InkSoft,
                        fontSize = 14.sp,
                    )
                }
            }
            Spacer(Modifier.height(8.dp))
        }
        editingId?.let { id ->
            val editing = points.firstOrNull { it.custom && it.id.removePrefix("custom-") == id }
            if (editing != null) {
                EditCustomPointDialog(
                    pointName = editing.name,
                    onRename = { n -> onRenameCustomPoint(id, n) },
                    onRemove = { onDeleteCustomPoint(id) },
                    onDismiss = { editingId = null },
                )
            }
        }
        Box(Modifier.padding(horizontal = 20.dp, vertical = 10.dp)) {
            NavyButton("Add a point", onClick = { adding = true }, leading = Icons.Default.Add)
        }
    }
}
