/*
 * Copyright 2026 RidgetopWalker LLC
 * Licensed under the Apache License, Version 2.0.
 */
package com.ridgetopwalker.evacup.app.data

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.PackageManager
import android.os.Looper
import androidx.core.content.ContextCompat
import com.google.android.gms.location.LocationCallback
import com.google.android.gms.location.LocationRequest
import com.google.android.gms.location.LocationResult
import com.google.android.gms.location.LocationServices
import com.google.android.gms.location.Priority
import com.ridgetopwalker.evacup.core.GpsFix
import com.ridgetopwalker.evacup.core.LngLat
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlin.coroutines.resume

/**
 * Local-only device location provider.
 *
 * Privacy separation:
 * - getRoughLocation() requests coarse (cell-tower / Wi-Fi) location to match
 *   the user to an offline area locally against areas-index.json.
 * - liveGpsFlow() requests fine GPS updates for live turn-by-turn evacuation
 *   navigation and tsunami zone classification.
 * Neither method ever transmits coordinates over the network.
 */
/** On-device GPS fix with optional bearing (degrees clockwise from north) and speed (m/s). */
data class LiveLocationUpdate(
    val fix: GpsFix,
    val bearingDeg: Double? = null,
    val speedMps: Double? = null,
)

class DeviceLocationProvider(private val context: Context) {
    private val fusedClient = LocationServices.getFusedLocationProviderClient(context)

    fun hasCoarsePermission(): Boolean =
        ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED
            || hasFinePermission()

    fun hasFinePermission(): Boolean =
        ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED

    /** One-shot rough location for local-only area auto-detection. */
    @SuppressLint("MissingPermission")
    suspend fun getRoughLocation(): LngLat? {
        if (!hasCoarsePermission()) return null
        return suspendCancellableCoroutine { cont ->
            fusedClient.lastLocation
                .addOnSuccessListener { loc ->
                    if (cont.isActive) {
                        cont.resume(loc?.let { LngLat(it.longitude, it.latitude) })
                    }
                }
                .addOnFailureListener {
                    if (cont.isActive) cont.resume(null)
                }
        }
    }

    /** Continuous GPS stream with bearing & speed for live evacuation navigation (on-device only). */
    @SuppressLint("MissingPermission")
    fun liveLocationFlow(intervalMs: Long = 2_000L): Flow<LiveLocationUpdate> = callbackFlow {
        if (!hasFinePermission() && !hasCoarsePermission()) {
            close()
            return@callbackFlow
        }
        val priority = if (hasFinePermission()) {
            Priority.PRIORITY_HIGH_ACCURACY
        } else {
            Priority.PRIORITY_BALANCED_POWER_ACCURACY
        }
        val request = LocationRequest.Builder(priority, intervalMs)
            .setMinUpdateIntervalMillis(1_000L)
            .build()
        val callback = object : LocationCallback() {
            override fun onLocationResult(result: LocationResult) {
                val loc = result.lastLocation ?: return
                trySend(
                    LiveLocationUpdate(
                        fix = GpsFix(
                            lat = loc.latitude,
                            lon = loc.longitude,
                            accuracyM = loc.accuracy.toDouble().coerceAtLeast(0.0),
                            timestampMs = loc.time,
                        ),
                        bearingDeg = if (loc.hasBearing()) loc.bearing.toDouble() else null,
                        speedMps = if (loc.hasSpeed()) loc.speed.toDouble() else null,
                    )
                )
            }
        }
        fusedClient.requestLocationUpdates(request, callback, Looper.getMainLooper())
        awaitClose { fusedClient.removeLocationUpdates(callback) }
    }

    /** Continuous GPS fix stream (delegates to liveLocationFlow). */
    fun liveGpsFlow(intervalMs: Long = 2_000L): Flow<GpsFix> = liveLocationFlow(intervalMs).map { it.fix }
}
