/*
 * Copyright 2026 RidgetopWalker LLC
 * Licensed under the Apache License, Version 2.0.
 */
package com.ridgetopwalker.evacup.app.data

import android.content.Context
import com.ridgetopwalker.evacup.core.geo.OfficialPointHazard
import com.ridgetopwalker.evacup.core.AreaGeometry
import com.ridgetopwalker.evacup.core.PackManifest
import com.ridgetopwalker.evacup.core.RoutingGraph
import com.ridgetopwalker.evacup.core.SafePoint
import com.ridgetopwalker.evacup.core.ZoneSet
import com.ridgetopwalker.evacup.core.areas.AreaIndexEntry
import com.ridgetopwalker.evacup.core.areas.AreasIndex
import com.ridgetopwalker.evacup.core.areas.AreasIndexParser
import com.ridgetopwalker.evacup.core.areas.PackSourceList
import com.ridgetopwalker.evacup.core.areas.PackUrls
import com.ridgetopwalker.evacup.core.pack.PackCrypto
import com.ridgetopwalker.evacup.core.pack.PackReader
import com.ridgetopwalker.evacup.core.pack.PackReaderOptions
import com.ridgetopwalker.evacup.core.pack.PackSignatureVerifier
import com.ridgetopwalker.evacup.core.pack.PackSource
import com.ridgetopwalker.evacup.core.pack.RollbackStore
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.bouncycastle.jce.provider.BouncyCastleProvider
import java.io.File
import java.io.FileNotFoundException
import java.net.HttpURLConnection
import java.net.URL

/**
 * Verified, in-memory snapshot of one downloaded offline evacuation area.
 * Once loaded, every map overlay, zone classification, and Dijkstra route runs
 * 100% offline with zero network calls.
 */
data class LoadedAreaPack(
    val areaId: String,
    val manifest: PackManifest,
    val zones: ZoneSet,
    val safePoints: List<SafePoint>,
    val graph: RoutingGraph,
    val tsunamiHazardUnion: AreaGeometry?,
    val packDir: File,
)

/**
 * Offline pack catalog & verified storage manager.
 *
 * Security invariants enforced on every production pack download:
 * 1. Downloads go into a staging directory first so a partial or corrupted
 *    download never overwrites a working offline pack.
 * 2. Manifest Ed25519 signature is verified against the bundled public key in
 *    trusted-pack-keys.json.
 * 3. RollbackStore (persisted in SharedPreferences) blocks downgrades to any
 *    older build timestamp for the same packId.
 * 4. Every listed file's exact byte length and whole-file SHA-256 hash are
 *    checked before atomically promoting the staged folder to live storage.
 */
class LocalPackStore(
    private val context: Context,
    private val packSources: PackSourceList = PackSourceList(),
) {
    companion object {
        const val DEFAULT_PACK_BASE_URL = PackSourceList.DEFAULT_PACK_BASE_URL
        private const val PREFS_ROLLBACK = "evacup_pack_rollback_v1"
        private const val PREFS_STATE = "evacup_area_state_v2"
        private const val KEY_ACTIVE_AREA_ID = "active_area_id"
        private const val KEY_ACTIVE_PLACE_ID = "active_place_id"
    }

    private val packsRoot = File(context.filesDir, "packs")
    private val liveRoot = File(packsRoot, "live")
    private val stagingRoot = File(packsRoot, "staging")
    private val catalogCacheFile = File(packsRoot, "areas-index.json")

    private val rollbackPrefs = context.getSharedPreferences(PREFS_ROLLBACK, Context.MODE_PRIVATE)
    private val statePrefs = context.getSharedPreferences(PREFS_STATE, Context.MODE_PRIVATE)

    private val rollbackStore = object : RollbackStore {
        override fun getMinimumBuiltAt(packId: String): String? = rollbackPrefs.getString(packId, null)
        override fun setMinimumBuiltAt(packId: String, builtAt: String) {
            rollbackPrefs.edit().putString(packId, builtAt).apply()
        }
    }

    private val verifier: PackSignatureVerifier by lazy {
        val keys = PackCrypto.loadBundledTrustedPackKeys()
        // Verify Ed25519 with the bundled BouncyCastle on every Android version. On Android 16
        // (API 36) the platform provider fails Ed25519 verification with "To generate a key pair in
        // Android Keystore, use KeyPairGenerator initialized with ...KeyGenParameterSpec", which
        // blocked every pack download. The provider instance is passed directly because Android's
        // own stripped "BC" provider has no Ed25519.
        PackCrypto.createEd25519Verifier(keys, BouncyCastleProvider())
    }

    fun getActiveAreaId(): String? = statePrefs.getString(KEY_ACTIVE_AREA_ID, null)
    fun getActivePlaceId(): String? = statePrefs.getString(KEY_ACTIVE_PLACE_ID, null)

    /** Stores only areaId and placeId (never raw GPS coordinates). */
    fun saveActiveAreaChoice(areaId: String, placeId: String?) {
        statePrefs.edit()
            .putString(KEY_ACTIVE_AREA_ID, areaId)
            .putString(KEY_ACTIVE_PLACE_ID, placeId)
            .apply()
    }

    fun listDownloadedAreaIds(): List<String> =
        liveRoot.listFiles()?.filter { it.isDirectory && File(it, "manifest.json").exists() }
            ?.map { it.name }?.sorted() ?: emptyList()

    fun deleteDownloadedArea(areaId: String) {
        File(liveRoot, areaId).deleteRecursively()
        if (getActiveAreaId() == areaId) {
            statePrefs.edit().remove(KEY_ACTIVE_AREA_ID).remove(KEY_ACTIVE_PLACE_ID).apply()
        }
    }

    /** Loads the cached v3 areas-index.json if present, or refreshes it over HTTPS when online. */
    suspend fun loadAreasIndex(forceRefresh: Boolean = false): Result<AreasIndex> = withContext(Dispatchers.IO) {
        runCatching {
            if (!forceRefresh && catalogCacheFile.exists()) {
                return@runCatching AreasIndexParser.parse(catalogCacheFile.readText(Charsets.UTF_8))
            }
            val bytes = httpGetBytesFromSources { source -> PackUrls.catalog(source) }
            val text = String(bytes, Charsets.UTF_8)
            val parsed = AreasIndexParser.parse(text)
            packsRoot.mkdirs()
            catalogCacheFile.writeText(text, Charsets.UTF_8)
            parsed
        }.recoverCatching {
            if (catalogCacheFile.exists()) {
                AreasIndexParser.parse(catalogCacheFile.readText(Charsets.UTF_8))
            } else {
                throw it
            }
        }
    }

    /**
     * Downloads an area pack into staging, verifies its Ed25519 signature,
     * rollback floor, and every file's SHA-256 hash, then promotes it to live.
     */
    suspend fun downloadAndVerifyArea(
        entry: AreaIndexEntry,
        onProgress: (Float) -> Unit = {},
    ): Result<LoadedAreaPack> = withContext(Dispatchers.IO) {
        runCatching {
            val stageDir = File(stagingRoot, entry.areaId + "-" + System.currentTimeMillis())
            stageDir.mkdirs()
            try {
                var lastError: Exception? = null
                var manifest: PackManifest? = null
                for (source in packSources.sources()) {
                    try {
                        val baseUrl = PackUrls.packBase(source, entry)
                        val manifestBytes = httpGetBytes(PackUrls.file(baseUrl, "manifest.json"))
                        File(stageDir, "manifest.json").writeBytes(manifestBytes)

                        // Pre-parse manifest & verify signature BEFORE downloading large map/graph files.
                        val preReader = PackReader(
                            fileSource(stageDir),
                            PackReaderOptions(verifySignature = verifier),
                        )
                        manifest = preReader.loadManifest()
                        onProgress(0.1f)

                        val totalFiles = manifest.files.size.coerceAtLeast(1)
                        manifest.files.forEachIndexed { idx, fileEntry ->
                            val bytes = httpGetBytes(PackUrls.file(baseUrl, fileEntry.path))
                            val dest = File(stageDir, fileEntry.path)
                            dest.parentFile?.mkdirs()
                            dest.writeBytes(bytes)
                            onProgress(0.1f + 0.8f * ((idx + 1).toFloat() / totalFiles.toFloat()))
                        }

                        // Full cryptographic verification + rollback floor persistence.
                        val fullReader = PackReader(
                            fileSource(stageDir),
                            PackReaderOptions(verifySignature = verifier, rollbackStore = rollbackStore),
                        )
                        val verify = fullReader.verifyAllFiles()
                        if (!verify.ok) {
                            val first = verify.errors.first()
                            throw IllegalStateException("Pack verification failed (" + first.reason + "): " + first.path)
                        }
                        lastError = null
                        break
                    } catch (error: Exception) {
                        lastError = error
                        packSources.markBad(source)
                        stageDir.deleteRecursively()
                        stageDir.mkdirs()
                    }
                }
                if (manifest == null) {
                    throw lastError ?: IllegalStateException("No pack source succeeded")
                }

                liveRoot.mkdirs()
                val targetDir = File(liveRoot, entry.areaId)
                val backupDir = File(liveRoot, entry.areaId + ".old")
                backupDir.deleteRecursively()
                if (targetDir.exists()) targetDir.renameTo(backupDir)
                if (!stageDir.renameTo(targetDir)) {
                    if (backupDir.exists()) backupDir.renameTo(targetDir)
                    throw IllegalStateException("Failed to promote verified pack to live storage")
                }
                backupDir.deleteRecursively()
                onProgress(1.0f)

                loadVerifiedArea(entry.areaId).getOrThrow()
            } finally {
                if (stageDir.exists()) stageDir.deleteRecursively()
            }
        }
    }

    /** Re-verifies and loads a downloaded offline pack from internal storage. */
    suspend fun loadVerifiedArea(areaId: String): Result<LoadedAreaPack> = withContext(Dispatchers.IO) {
        runCatching {
            val dir = File(liveRoot, areaId)
            if (!dir.exists()) throw FileNotFoundException("Area pack not downloaded: " + areaId)
            val reader = PackReader(
                fileSource(dir),
                PackReaderOptions(verifySignature = verifier, rollbackStore = rollbackStore),
            )
            val manifest = reader.loadManifest()
            val zones = reader.loadZones()
            val safePoints = reader.loadSafePoints()
            val graph = reader.loadGraph()

            val tsunamiPolys = zones.zones
                .filter { it.hazard == "tsunami" && it.outsideHazard != true }
                .flatMap { z ->
                    when (val g = z.geometry) {
                        is AreaGeometry.Polygon -> listOf(g.coordinates)
                        is AreaGeometry.MultiPolygon -> g.coordinates
                    }
                }
            val hazardUnion = if (tsunamiPolys.isEmpty()) null else AreaGeometry.MultiPolygon(tsunamiPolys)

            LoadedAreaPack(
                areaId = areaId,
                manifest = manifest,
                zones = zones,
                // Sean (Dec 21, 2026): official points inside the tsunami danger zone are not added
                // automatically; official points on the safe-zone border are kept. Filtering once
                // here means the Map, Points list, destination chooser, GO NOW and Practice all use
                // the same set. The signed pack file on disk is left unchanged.
                safePoints = OfficialPointHazard.autoAddedOfficialPoints(safePoints, zones),
                graph = graph,
                tsunamiHazardUnion = hazardUnion,
                packDir = dir,
            )
        }
    }

    private fun fileSource(dir: File): PackSource = object : PackSource {
        override fun getBytes(path: String): ByteArray {
            val f = File(dir, path)
            if (!f.exists()) throw FileNotFoundException(path)
            return f.readBytes()
        }
    }

    private fun httpGetBytesFromSources(urlFor: (String) -> String): ByteArray {
        var lastError: Exception? = null
        for (source in packSources.sources()) {
            try {
                return httpGetBytes(urlFor(source))
            } catch (error: Exception) {
                lastError = error
                packSources.markBad(source)
            }
        }
        throw lastError ?: IllegalStateException("No pack source succeeded")
    }

    private fun httpGetBytes(urlStr: String): ByteArray {
        val conn = (URL(urlStr).openConnection() as HttpURLConnection).apply {
            requestMethod = "GET"
            instanceFollowRedirects = false
            connectTimeout = 15_000
            readTimeout = 30_000
            setRequestProperty("User-Agent", "EvacUp-Android/0.1 (RidgetopWalker LLC)")
        }
        try {
            if (conn.responseCode !in 200..299) {
                throw IllegalStateException("HTTP " + conn.responseCode + " fetching " + urlStr)
            }
            return conn.inputStream.use { it.readBytes() }
        } finally {
            conn.disconnect()
        }
    }
}
