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
import com.ridgetopwalker.evacup.core.json.Json
import com.ridgetopwalker.evacup.core.json.JsonValue
import com.ridgetopwalker.evacup.core.pack.HybridVerifier
import com.ridgetopwalker.evacup.core.pack.MlDsa65Verifier
import com.ridgetopwalker.evacup.core.pack.PackCrypto
import com.ridgetopwalker.evacup.core.pack.PackReader
import com.ridgetopwalker.evacup.core.pack.PackReaderOptions
import com.ridgetopwalker.evacup.core.pack.PackSignatureVerifier
import com.ridgetopwalker.evacup.core.pack.PackSource
import com.ridgetopwalker.evacup.core.pack.RollbackStore
import com.ridgetopwalker.evacup.core.pack.TrustedAlgorithmKey
import com.ridgetopwalker.evacup.core.pack.TrustedHybridKey
import com.ridgetopwalker.evacup.core.trust.TrustVerifier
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
        override fun getMinimumSequence(packId: String): Long? =
            if (rollbackPrefs.contains("seq:" + packId)) rollbackPrefs.getLong("seq:" + packId, 0L) else null
        override fun setMinimumSequence(packId: String, sequence: Long) {
            rollbackPrefs.edit().putLong("seq:" + packId, sequence).apply()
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

    private val mlDsa = MlDsa65Verifier { publicKey, payload, signature ->
        try {
            val params = org.bouncycastle.pqc.crypto.mldsa.MLDSAPublicKeyParameters(
                org.bouncycastle.pqc.crypto.mldsa.MLDSAParameters.ml_dsa_65, publicKey,
            )
            val signer = org.bouncycastle.pqc.crypto.mldsa.MLDSASigner()
            signer.init(false, params)
            signer.update(payload, 0, payload.size)
            signer.verifySignature(signature)
        } catch (_: Exception) {
            false
        }
    }

    private val trust = TrustVerifier(BouncyCastleProvider(), mlDsa)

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
            var lastError: Exception? = null
            for (source in packSources.sources()) {
                try {
                    val bytes = httpGetBytes(PackUrls.catalog(source))
                    val text = String(bytes, Charsets.UTF_8)
                    val parsed = AreasIndexParser.parse(text)
                    packsRoot.mkdirs()
                    catalogCacheFile.writeText(text, Charsets.UTF_8)
                    return@runCatching parsed
                } catch (error: Exception) {
                    lastError = error
                    if (isIntegrityFailure(error)) packSources.markBad(source)
                }
            }
            throw lastError ?: IllegalStateException("No pack source succeeded")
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
                var verified = false
                for (source in packSources.sources()) {
                    try {
                        val baseUrl = PackUrls.packBase(source, entry)
                        val manifestBytes = httpGetBytes(PackUrls.file(baseUrl, "manifest.json"))
                        File(stageDir, "manifest.json").writeBytes(manifestBytes)
                        val preview = PackReader(fileSource(stageDir)).loadManifest()
                        if (!matchesArea(preview, entry)) {
                            throw IllegalStateException("Pack identity does not match the requested area")
                        }
                        val options = readerOptions(source, preview)
                        PackReader(fileSource(stageDir), options.copy(rollbackStore = null)).loadManifest()
                        onProgress(0.1f)

                        val totalFiles = preview.files.size.coerceAtLeast(1)
                        preview.files.forEachIndexed { idx, fileEntry ->
                            val bytes = httpGetBytes(PackUrls.file(baseUrl, fileEntry.path))
                            val dest = File(stageDir, fileEntry.path)
                            dest.parentFile?.mkdirs()
                            dest.writeBytes(bytes)
                            onProgress(0.1f + 0.8f * ((idx + 1).toFloat() / totalFiles.toFloat()))
                        }

                        val fullReader = PackReader(fileSource(stageDir), options)
                        val manifest = fullReader.loadManifest()
                        val verify = fullReader.verifyAllFiles()
                        if (!verify.ok) {
                            val first = verify.errors.first()
                            throw IllegalStateException("Pack verification failed (" + first.reason + "): " + first.path)
                        }
                        if (manifest.schemaVersion == 3 && fullReader.readFreshness() == "stale") {
                            throw IllegalStateException("Downloaded pack is expired")
                        }
                        if (manifest.schemaVersion == 3) {
                            authorizeV3(source, manifest, fullReader)
                            cacheTrust(source)
                        }
                        File(stageDir, "pack-id.txt").writeText(manifest.packId)
                        verified = true
                        lastError = null
                        break
                    } catch (error: Exception) {
                        lastError = error
                        if (isIntegrityFailure(error)) packSources.markBad(source)
                        stageDir.deleteRecursively()
                        stageDir.mkdirs()
                    }
                }
                if (!verified) {
                    throw lastError ?: IllegalStateException("No pack source succeeded")
                }

                liveRoot.mkdirs()
                val targetDir = File(liveRoot, entry.areaId)
                val backupDir = File(liveRoot, entry.areaId + ".old")
                backupDir.deleteRecursively()
                if (targetDir.exists() && !targetDir.renameTo(backupDir)) {
                    throw IllegalStateException("Failed to set aside the previous verified pack")
                }
                if (!stageDir.renameTo(targetDir)) {
                    if (backupDir.exists()) backupDir.renameTo(targetDir)
                    throw IllegalStateException("Failed to promote verified pack to live storage")
                }
                try {
                    val loaded = loadVerifiedArea(entry.areaId).getOrThrow()
                    backupDir.deleteRecursively()
                    onProgress(1.0f)
                    loaded
                } catch (error: Exception) {
                    targetDir.deleteRecursively()
                    if (backupDir.exists()) backupDir.renameTo(targetDir)
                    throw error
                }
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
            val preview = PackReader(fileSource(dir)).loadManifest()
            val reader = PackReader(fileSource(dir), readerOptions(null, preview).copy(rollbackStore = rollbackStore))
            val manifest = reader.loadManifest()
            val boundPackId = File(dir, "pack-id.txt").takeIf { it.exists() }?.readText()?.trim()
            if (boundPackId != null && manifest.packId != boundPackId) {
                throw IllegalStateException("Stored pack identity does not match the requested area")
            }
            if (boundPackId == null && manifest.packId != areaId) {
                throw IllegalStateException("Stored pack identity does not match the requested area")
            }
            if (manifest.schemaVersion == 3) authorizeV3(null, manifest, reader)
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

    private fun matchesArea(manifest: PackManifest, entry: AreaIndexEntry): Boolean =
        manifest.packId == entry.areaId || (entry.lineage != null && manifest.packId == entry.lineage)

    private fun readerOptions(source: String?, manifest: PackManifest): PackReaderOptions {
        if (manifest.schemaVersion != 3) {
            return PackReaderOptions(verifySignature = verifier, rollbackStore = rollbackStore)
        }
        val directory = loadDirectory(source)
        val keys = directory.arr("publishers")!!.items.flatMap { publisher ->
            (publisher as JsonValue.Obj).arr("keys")!!.items.map { key ->
                val record = key as JsonValue.Obj
                TrustedHybridKey(
                    record.str("keyId")!!,
                    record.arr("keys")!!.items.map {
                        val alg = it as JsonValue.Obj
                        TrustedAlgorithmKey(alg.str("alg")!!, alg.str("publicKey")!!)
                    },
                )
            }
        }
        return PackReaderOptions(
            verifyHybrid = HybridVerifier.create(keys, BouncyCastleProvider(), mlDsa),
            rollbackStore = rollbackStore,
        )
    }

    private fun authorizeV3(source: String?, manifest: PackManifest, reader: PackReader) {
        val root = loadRoot(source)
        val directory = loadDirectory(source)
        val revocations = Json.parse(String(trustBytes(source, "revoked-keys.json"), Charsets.UTF_8)) as JsonValue.Obj
        trust.verifyRevocations(revocations, root)
        trust.authorizePack(
            manifest, directory, revocations, root, reader.loadZones(), reader.loadSafePoints(),
            java.time.Instant.now().toString(),
        )
    }

    private fun trustBytes(source: String?, path: String): ByteArray {
        if (source != null) {
            try {
                return httpGetBytes(trustUrl(source, path))
            } catch (error: Exception) {
                val cached = File(packsRoot, "trust-cache/" + path)
                if (cached.exists()) return cached.readBytes()
                throw error
            }
        }
        val cached = File(packsRoot, "trust-cache/" + path)
        if (cached.exists()) return cached.readBytes()
        return httpGetBytes(trustUrl(packSources.sources().first(), path))
    }

    private fun cacheTrust(source: String) {
        val dir = File(packsRoot, "trust-cache")
        dir.mkdirs()
        val paths = mutableListOf("root/1.json", "trust-directory.json", "revoked-keys.json")
        for (version in 2 until 20) {
            try {
                httpGetBytes(trustUrl(source, "root/" + version + ".json"))
                paths.add("root/" + version + ".json")
            } catch (error: Exception) {
                if (error.message?.startsWith("HTTP 404") == true) break
                throw error
            }
        }
        for (path in paths) {
            val dest = File(dir, path)
            dest.parentFile?.mkdirs()
            dest.writeBytes(httpGetBytes(trustUrl(source, path)))
        }
    }

    private fun loadRoot(source: String?): JsonValue.Obj {
        val roots = mutableListOf<JsonValue.Obj>()
        roots.add(Json.parse(String(trustBytes(source, "root/1.json"), Charsets.UTF_8)) as JsonValue.Obj)
        for (version in 2 until 20) {
            try {
                roots.add(Json.parse(String(trustBytes(source, "root/" + version + ".json"), Charsets.UTF_8)) as JsonValue.Obj)
            } catch (error: Exception) {
                if (error.message?.startsWith("HTTP 404") == true) break
                throw error
            }
        }
        return trust.walkRootChain(roots.first(), roots.drop(1), java.time.Instant.now().toString())
    }

    private fun loadDirectory(source: String?): JsonValue.Obj {
        val root = loadRoot(source)
        val directory = Json.parse(String(trustBytes(source, "trust-directory.json"), Charsets.UTF_8)) as JsonValue.Obj
        trust.verifyDirectory(directory, root, java.time.Instant.now().toString())
        return directory
    }

    private fun trustUrl(source: String, path: String): String {
        val origin = source.trimEnd('/').removeSuffix("/packs")
        return origin + "/trust/" + path
    }

    private fun isIntegrityFailure(error: Exception): Boolean {
        val message = error.message ?: return false
        return message.contains("signature", ignoreCase = true)
            || message.contains("hash", ignoreCase = true)
            || message.contains("verification", ignoreCase = true)
            || message.contains("expired", ignoreCase = true)
            || message.contains("identity", ignoreCase = true)
            || message.contains("rollback", ignoreCase = true)
            || message.contains("scope", ignoreCase = true)
            || message.contains("revoked", ignoreCase = true)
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
