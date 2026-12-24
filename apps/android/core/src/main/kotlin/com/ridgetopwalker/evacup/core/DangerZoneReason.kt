/*
 * Copyright 2026 RidgetopWalker LLC
 * Licensed under the Apache License, Version 2.0.
 */
package com.ridgetopwalker.evacup.core

/**
 * Why the user is saving a custom evacuation point inside the tsunami danger zone.
 *
 * Sean (Dec 21, 2026 6:22 AM PT): on the second warning when placing a custom point in the danger
 * zone, the final confirm button stays disabled until the user picks one of these three reasons
 * from a dropdown. [storageValue] is what gets written with the saved point; points saved before
 * this existed simply have no reason.
 */
enum class DangerZoneReason(val storageValue: String, val label: String) {
    EVACUATION_STRUCTURE("evacuation-structure", "Evacuation Structure"),
    EVACUATION_BERMS("evacuation-berms", "Evacuation Berms"),
    MAP_INCORRECT("map-incorrect", "Map Is Incorrect");

    companion object {
        /** Dropdown placeholder shown before the user picks a reason. */
        const val PLACEHOLDER: String = "Select a reason…"

        fun fromStorage(value: String?): DangerZoneReason? = entries.firstOrNull { it.storageValue == value }

        /** The final "Save Anyway" button on the second warning works only once a reason is picked. */
        fun finalSaveEnabled(reason: DangerZoneReason?): Boolean = reason != null
    }
}
