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
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

private val EditDangerRed = Color(0xFF8A1C13)

/**
 * Small outlined "Edit" pill shown on a saved custom point's info (the Map point card and the
 * Points list). Sean (Dec 21, 2026) asked for a small Edit button instead of long-pressing the
 * point info to edit it. The pill itself is small, but its touch area is at least 48dp so it is
 * still easy to tap. Official pack points never show it, because they cannot be changed.
 */
@Composable
fun SmallEditButton(pointName: String, onClick: () -> Unit, modifier: Modifier = Modifier) {
    Box(
        modifier = modifier
            .heightIn(min = 48.dp)
            .widthIn(min = 48.dp)
            .clip(RoundedCornerShape(12.dp))
            .clickable(role = Role.Button, onClick = onClick)
            .semantics { contentDescription = "Edit " + pointName }
            .padding(4.dp),
        contentAlignment = Alignment.Center,
    ) {
        Box(
            modifier = Modifier
                .clip(RoundedCornerShape(10.dp))
                .background(WebColors.Paper)
                .border(1.5.dp, WebColors.Navy, RoundedCornerShape(10.dp))
                .padding(horizontal = 12.dp, vertical = 5.dp),
        ) {
            Text("Edit", color = WebColors.Navy, fontWeight = FontWeight.Bold, fontSize = 14.sp)
        }
    }
}

/**
 * Edit dialog for one saved custom point: rename it, or remove it from this device.
 * Only the name can change here; the saved location and its hazard-zone status stay as they were.
 */
@Composable
fun EditCustomPointDialog(
    pointName: String,
    onRename: (String) -> Unit,
    onRemove: () -> Unit,
    onDismiss: () -> Unit,
) {
    var name by remember(pointName) { mutableStateOf(pointName) }
    var confirmingRemove by remember { mutableStateOf(false) }
    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = WebColors.Paper,
        title = { Text(if (confirmingRemove) "Remove this point?" else "Edit point", color = WebColors.Navy, fontWeight = FontWeight.ExtraBold) },
        text = {
            if (confirmingRemove) {
                Text("Remove \"" + pointName + "\" from this device?", color = WebColors.Navy, fontSize = 16.sp)
            } else {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    OutlinedTextField(
                        value = name,
                        onValueChange = { if (it.length <= 80) name = it },
                        label = { Text("Point name") },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth(),
                    )
                    TextButton(onClick = { confirmingRemove = true }) {
                        Text("Remove point", color = EditDangerRed, fontWeight = FontWeight.Bold)
                    }
                }
            }
        },
        confirmButton = {
            if (confirmingRemove) {
                TextButton(onClick = { onRemove(); onDismiss() }) {
                    Text("Yes, remove", color = EditDangerRed, fontWeight = FontWeight.ExtraBold)
                }
            } else {
                TextButton(
                    enabled = name.isNotBlank(),
                    onClick = { onRename(name.trim()); onDismiss() },
                ) {
                    Text("Save name", color = WebColors.Navy, fontWeight = FontWeight.ExtraBold)
                }
            }
        },
        dismissButton = {
            TextButton(onClick = { if (confirmingRemove) confirmingRemove = false else onDismiss() }) {
                Text(if (confirmingRemove) "Back" else "Cancel", color = WebColors.Navy, fontWeight = FontWeight.Bold)
            }
        },
    )
}

/** A right-aligned row holding the small Edit button under a custom point's row in the Points list. */
@Composable
fun CustomPointEditRow(pointName: String, onEdit: () -> Unit) {
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
        SmallEditButton(pointName, onEdit)
    }
}
