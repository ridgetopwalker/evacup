/*
 * Copyright 2026 RidgetopWalker LLC
 * Licensed under the Apache License, Version 2.0.
 */
package com.ridgetopwalker.evacup.app.data

import android.content.Context
import android.content.pm.PackageManager
import com.ridgetopwalker.evacup.core.geo.OfficialPointHazard
import com.ridgetopwalker.evacup.core.AreaGeometry
import com.ridgetopwalker.evacup.core.PackManifest
import com.ridgetopwalker.evacup.core.RoutingGraph
import com.ridgetopwalker.evacup.core.SafePoint
import com.ridgetopwalker.evacup.core.Validation
import com.ridgetopwalker.evacup.core.ZoneSet
import com.ridgetopwalker.evacup.core.areas.AreaIndexEntry
import com.ridgetopwalker.evacup.core.areas.AreasIndex
import com.ridgetopwalker.evacup.core.areas.AreasIndexParser
import com.ridgetopwalker.evacup.core.areas.PackIdentity
import com.ridgetopwalker.evacup.core.areas.PackSourceList
import com.ridgetopwalker.evacup.core.areas.PackUrls
import com.ridgetopwalker.evacup.core.json.Json
import com.ridgetopwalker.evacup.core.json.JsonValue
import com.ridgetopwalker.evacup.core.pack.HybridVerifier
import com.ridgetopwalker.evacup.core.pack.MlDsa65Verifier
import com.ridgetopwalker.evacup.core.pack.PackCrypto
import com.ridgetopwalker.evacup.core.pack.PackDownloadStaging
import com.ridgetopwalker.evacup.core.pack.PackIntegrity
import com.ridgetopwalker.evacup.core.pack.PackReader
import com.ridgetopwalker.evacup.core.pack.PackReaderOptions
import com.ridgetopwalker.evacup.core.pack.PackRollbackFloors
import com.ridgetopwalker.evacup.core.pack.PackSignatureVerifier
import com.ridgetopwalker.evacup.core.pack.PackSource
import com.ridgetopwalker.evacup.core.pack.RollbackStore
import com.ridgetopwalker.evacup.core.pack.TrustedAlgorithmKey
import com.ridgetopwalker.evacup.core.pack.TrustedHybridKey
import com.ridgetopwalker.evacup.core.trust.RootPin
import com.ridgetopwalker.evacup.core.trust.TrustVerifier
import com.ridgetopwalker.evacup.core.trust.V3CatalogPolicy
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
 * 2. Legacy v1/v2 manifests verify with the bundled Ed25519 public key.
 *    SchemaVersion 3 requires the publisher hybrid verifier (Ed25519 +
 *    ML-DSA-65) and a pinned root fingerprint configured independently of the
 *    pack source. An unpinned self-signed root/1.json is rejected.
 * 3. RollbackStore (persisted in SharedPreferences) blocks downgrades to any
 *    older build timestamp or v3 sequence, including a v3-to-legacy
 *    replacement. Floors advance only after signature, hash, expiry,
 *    publisher authorization, revocation, geographic scope, and trust-cache
 *    checks all pass.
 * 4. Every listed file's exact byte length and whole-file SHA-256 hash are
 *    checked before atomically promoting the staged folder to live storage.
 */
class LocalPackStore(
    private val context: Context,
    private val packSources: PackSourceList = PackSourceList(),
    private val rootPin: String? = null,
) {
    companion object {
        const val DEFAULT_PACK_BASE_URL = PackSourceList.DEFAULT_PACK_BASE_URL
        private const val PREFS_ROLLBACK = "evacup_pack_rollback_v1"
        private const val PREFS_STATE = "evacup_area_state_v2"
        private const val KEY_ACTIVE_AREA_ID = "active_area_id"
        private const val KEY_ACTIVE_PLACE_ID = "active_place_id"
        const val ROOT_PIN_META = "com.ridgetopwalker.evacup.ROOT_PIN"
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
            rollbackPrefs.edit().putLong("seq:" + packId, sequence).commit()
        }
        override fun acceptFloors(packId: String, builtAt: String, sequence: Long?): Boolean {
            val candidateMs = Validation.parseTimestampMillis(builtAt) ?: return false
            val existingBuilt = getMinimumBuiltAt(packId)
            if (existingBuilt != null) {
                val existingMs = Validation.parseTimestampMillis(existingBuilt) ?: return false
                if (candidateMs < existingMs) return false
            }
            val existingSeq = getMinimumSequence(packId)
            if (existingSeq != null && (sequence == null || sequence < existingSeq)) return false
            val editor = rollbackPrefs.edit().putString(packId, builtAt)
            if (sequence != null) editor.putLong("seq:" + packId, sequence)
            return editor.commit()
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
     * Downloads an area pack into staging, verifies its signature (Ed25519 for
     * legacy packs, hybrid Ed25519 + ML-DSA-65 for schemaVersion 3), rollback
     * floor, and every file's SHA-256 hash, then promotes it to live.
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
                        var loadedTrust: LoadedTrust? = null
                        val manifest = PackDownloadStaging.downloadAndVerifyArea(
                            stageDir = stageDir,
                            packBaseUrl = baseUrl,
                            areaId = entry.areaId,
                            lineage = entry.lineage,
                            fetch = ::httpGetBytes,
                            optionsFor = { preview ->
                                if (preview.schemaVersion == 3 && loadedTrust == null) {
                                    loadedTrust = loadTrust(source, offline = false)
                                }
                                val verifyHybrid = loadedTrust?.let { hybridVerifier(it.directory) }
                                PackDownloadStaging.previewOptions(
                                    verifySignature = if (preview.schemaVersion == 3) null else verifier,
                                    verifyHybrid = verifyHybrid,
                                    store = rollbackStore,
                                    packId = preview.packId,
                                    areaId = entry.areaId,
                                    lineage = entry.lineage,
                                ) to PackDownloadStaging.stagedOptions(
                                    verifySignature = if (preview.schemaVersion == 3) null else verifier,
                                    verifyHybrid = verifyHybrid,
                                    store = rollbackStore,
                                    packId = preview.packId,
                                    areaId = entry.areaId,
                                    lineage = entry.lineage,
                                )
                            },
                            onProgress = onProgress,
                        )
                        val fullReader = PackReader(
                            fileSource(stageDir),
                            PackDownloadStaging.stagedOptions(
                                verifySignature = if (manifest.schemaVersion == 3) null else verifier,
                                verifyHybrid = loadedTrust?.let { hybridVerifier(it.directory) },
                                store = rollbackStore,
                                packId = manifest.packId,
                                areaId = entry.areaId,
                                lineage = entry.lineage,
                            ),
                        )
                        if (manifest.schemaVersion == 3 && fullReader.readFreshness() == "stale") {
                            throw IllegalStateException("Downloaded pack is expired")
                        }
                        if (manifest.schemaVersion == 3) {
                            val trustSession = loadedTrust
                                ?: throw IllegalStateException("Trust metadata is missing")
                            authorizeV3(
                                trustSession, manifest, fullReader, stageDir,
                                entry.areaId, entry.lineage, offline = false,
                            )
                            cacheTrust(trustSession)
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
                    if (!PackRollbackFloors.acceptAll(
                            rollbackStore,
                            PackRollbackFloors.ids(loaded.manifest.packId, entry.areaId, entry.lineage),
                            loaded.manifest.builtAt,
                            if (loaded.manifest.schemaVersion == 3) loaded.manifest.sequence else null,
                        )
                    ) {
                        throw IllegalStateException("Pack build timestamp is older than rollback floor")
                    }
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
            val loadedTrust = if (preview.schemaVersion == 3) loadTrust(null, offline = true) else null
            val reader = PackReader(
                fileSource(dir),
                readerOptions(preview, loadedTrust, areaId, lineage = null, commitFloors = false),
            )
            val manifest = reader.loadManifest()
            val boundPackId = File(dir, "pack-id.txt").takeIf { it.exists() }?.readText()?.trim()
            if (!PackIdentity.storedMatches(areaId, manifest.packId, boundPackId)) {
                throw IllegalStateException("Stored pack identity does not match the requested area")
            }
            if (manifest.schemaVersion == 3) {
                authorizeV3(loadedTrust!!, manifest, reader, dir, areaId, lineage = null, offline = true)
            }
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

    private fun configuredRootPin(): String? {
        rootPin?.trim()?.takeIf { it.isNotEmpty() }?.let { return it }
        return try {
            val info = context.packageManager.getApplicationInfo(context.packageName, PackageManager.GET_META_DATA)
            info.metaData?.getString(ROOT_PIN_META)?.trim()?.takeIf { it.isNotEmpty() }
        } catch (_: Exception) {
            null
        }
    }

    private fun hybridVerifier(directory: JsonValue.Obj) = HybridVerifier.create(
        directory.arr("publishers")!!.items.flatMap { publisher ->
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
        },
        BouncyCastleProvider(),
        mlDsa,
    )

    private fun readerOptions(
        manifest: PackManifest,
        loadedTrust: LoadedTrust?,
        areaId: String,
        lineage: String?,
        commitFloors: Boolean,
    ): PackReaderOptions {
        val floorIds = PackRollbackFloors.ids(manifest.packId, areaId, lineage)
        if (manifest.schemaVersion != 3) {
            return PackReaderOptions(
                verifySignature = verifier,
                rollbackStore = rollbackStore,
                commitRollbackFloors = commitFloors,
                rollbackIds = floorIds,
            )
        }
        val directory = loadedTrust?.directory
            ?: throw IllegalStateException("Trust metadata is missing")
        return PackReaderOptions(
            verifyHybrid = hybridVerifier(directory),
            rollbackStore = rollbackStore,
            commitRollbackFloors = commitFloors,
            rollbackIds = floorIds,
        )
    }

    private data class LoadedTrust(
        val root: JsonValue.Obj,
        val directory: JsonValue.Obj,
        val revocations: JsonValue.Obj,
        val catalog: JsonValue.Obj,
        val rootBytes: List<Pair<Int, ByteArray>>,
        val directoryBytes: ByteArray,
        val revocationBytes: ByteArray,
        val catalogBytes: ByteArray,
    )

    private fun authorizeV3(
        loaded: LoadedTrust,
        manifest: PackManifest,
        reader: PackReader,
        packDir: File,
        areaId: String,
        lineage: String?,
        offline: Boolean,
    ) {
        V3CatalogPolicy.authorize(
            trust, manifest, loaded.directory, loaded.revocations, loaded.root, loaded.catalog,
            File(packDir, "manifest.json").readBytes(),
            reader.loadZones(), reader.loadSafePoints(),
            java.time.Instant.now().toString(),
            areaId, lineage, offline,
            floodZones = reader.loadFloodZones(),
        )
    }

    private fun trustCacheFile(path: String): File = File(packsRoot, "trust-cache/" + path)

    private fun cachedTrustBytes(path: String): ByteArray {
        val cached = trustCacheFile(path)
        if (!cached.exists()) {
            throw IllegalStateException("Cached trust metadata is missing: " + path)
        }
        return cached.readBytes()
    }

    private fun trustBytes(source: String?, path: String, offline: Boolean): ByteArray {
        if (offline || source == null) return cachedTrustBytes(path)
        return httpGetBytes(trustUrl(source, path))
    }

    private fun fetchRootOrNull(source: String?, version: Int, offline: Boolean): ByteArray? {
        val path = "root/" + version + ".json"
        if (offline || source == null) {
            val cached = trustCacheFile(path)
            return if (cached.exists()) cached.readBytes() else null
        }
        return try {
            httpGetBytes(trustUrl(source, path))
        } catch (error: Exception) {
            if (error.message?.startsWith("HTTP 404") == true) null else throw error
        }
    }

    private fun cachedRootVersions(): List<Int> {
        val chainFile = trustCacheFile("root-chain.json")
        if (chainFile.exists()) {
            val chain = Json.parse(chainFile.readText(Charsets.UTF_8)) as JsonValue.Obj
            return chain.arr("versions")!!.items.map { (it as JsonValue.Num).asInt!! }
        }
        return RootPin.discoverVersions { version ->
            val cached = trustCacheFile("root/" + version + ".json")
            if (cached.exists()) cached.readBytes() else null
        }
    }

    private fun cacheTrust(loaded: LoadedTrust) {
        val dir = File(packsRoot, "trust-cache")
        dir.mkdirs()
        for ((version, bytes) in loaded.rootBytes) {
            val dest = File(dir, "root/" + version + ".json")
            dest.parentFile?.mkdirs()
            dest.writeBytes(bytes)
        }
        File(dir, "trust-directory.json").writeBytes(loaded.directoryBytes)
        File(dir, "revoked-keys.json").writeBytes(loaded.revocationBytes)
        File(dir, "catalog.json").writeBytes(loaded.catalogBytes)
        val version = (loaded.catalog["version"] as JsonValue.Num).asLong!!
        val next = V3CatalogPolicy.acceptVersion(storedCatalogVersion(), version)
        File(dir, "catalog-version.txt").writeText(next.toString(), Charsets.UTF_8)
        val versions = loaded.rootBytes.map { it.first }
        File(dir, "root-chain.json").writeText(
            Json.stringify(
                Json.obj(
                    "versions" to Json.arr(versions.map { Json.num(it) }),
                    "tipVersion" to Json.num(versions.last()),
                ),
            ),
            Charsets.UTF_8,
        )
    }

    private fun loadTrust(source: String?, offline: Boolean): LoadedTrust {
        val pin = RootPin.requireConfigured(configuredRootPin())
        val first = if (offline || source == null) cachedTrustBytes("root/1.json")
        else fetchRootOrNull(source, 1, offline = false)
            ?: throw IllegalStateException("Root metadata is missing")
        RootPin.assertPinned(first, pin)
        val fetchedRoots = linkedMapOf(1 to first)
        val versions = if (offline || source == null) {
            cachedRootVersions()
        } else {
            RootPin.discoverVersions { version ->
                val bytes = fetchRootOrNull(source, version, offline = false)
                if (bytes != null) fetchedRoots[version] = bytes
                bytes
            }
        }
        val rootBytes = versions.map { version ->
            val bytes = fetchedRoots[version] ?: fetchRootOrNull(source, version, offline)
                ?: throw IllegalStateException("Root metadata is missing: root/" + version + ".json")
            version to bytes
        }
        val roots = rootBytes.map { Json.parse(String(it.second, Charsets.UTF_8)) as JsonValue.Obj }
        val now = java.time.Instant.now().toString()
        val root = trust.walkRootChain(roots.first(), roots.drop(1), now, allowExpired = offline)
        val directoryBytes = trustBytes(source, "trust-directory.json", offline)
        val directory = Json.parse(String(directoryBytes, Charsets.UTF_8)) as JsonValue.Obj
        trust.verifyDirectory(directory, root, now, allowExpired = offline)
        val revocationBytes = trustBytes(source, "revoked-keys.json", offline)
        val revocations = Json.parse(String(revocationBytes, Charsets.UTF_8)) as JsonValue.Obj
        trust.verifyRevocations(revocations, root)
        val catalogBytes = trustBytes(source, "catalog.json", offline)
        val catalog = Json.parse(String(catalogBytes, Charsets.UTF_8)) as JsonValue.Obj
        trust.verifyCatalog(
            catalog, root, now,
            minimumVersion = V3CatalogPolicy.minimumVersion(offline, storedCatalogVersion()),
            allowExpired = offline,
        )
        trust.assertCatalogBindings(
            catalog,
            directoryBytes,
            (directory["version"] as JsonValue.Num).asLong!!,
            revocationBytes,
            (revocations["version"] as JsonValue.Num).asLong!!,
        )
        return LoadedTrust(
            root, directory, revocations, catalog, rootBytes,
            directoryBytes, revocationBytes, catalogBytes,
        )
    }

    private fun storedCatalogVersion(): Long? {
        val file = trustCacheFile("catalog-version.txt")
        if (!file.exists()) return null
        val raw = file.readText(Charsets.UTF_8).trim()
        if (raw.isEmpty() || !raw.matches(Regex("^[1-9]\\d*$"))) {
            throw IllegalStateException("Catalog rollback history is unreadable")
        }
        return raw.toLong()
    }

    private fun trustUrl(source: String, path: String): String {
        val origin = source.trimEnd('/').removeSuffix("/packs")
        return origin + "/trust/" + path
    }

    private fun isIntegrityFailure(error: Exception): Boolean {
        if (error is com.ridgetopwalker.evacup.core.trust.TrustException && error.code == "root-unpinned") {
            return false
        }
        return PackIntegrity.isMirrorIntegrityFailure(error.message)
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
