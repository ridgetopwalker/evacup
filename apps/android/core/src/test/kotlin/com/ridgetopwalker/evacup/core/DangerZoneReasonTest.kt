/*
 * Copyright 2026 RidgetopWalker LLC
 * Licensed under the Apache License, Version 2.0.
 */
package com.ridgetopwalker.evacup.core

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

/** Sean (Dec 21, 2026): the second danger-zone warning needs a reason before the final save. */
class DangerZoneReasonTest {
    @Test
    fun offersExactlyTheThreeReasonsSeanNamed() {
        assertEquals(listOf("Evacuation Structure", "Evacuation Berms", "Map Is Incorrect"), DangerZoneReason.entries.map { it.label })
        assertEquals("Select a reason…", DangerZoneReason.PLACEHOLDER)
    }

    @Test
    fun finalSaveIsDisabledUntilAReasonIsPicked() {
        assertFalse(DangerZoneReason.finalSaveEnabled(null))
        for (r in DangerZoneReason.entries) assertTrue(DangerZoneReason.finalSaveEnabled(r))
    }

    @Test
    fun storedReasonsRoundTripAndUnknownOrMissingValuesLoadAsNone() {
        for (r in DangerZoneReason.entries) assertEquals(r, DangerZoneReason.fromStorage(r.storageValue))
        assertNull(DangerZoneReason.fromStorage(null))
        assertNull(DangerZoneReason.fromStorage("something-else"))
    }
}
