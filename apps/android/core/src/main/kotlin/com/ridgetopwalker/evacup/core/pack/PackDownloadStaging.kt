/*
 * Copyright 2026 RidgetopWalker LLC
 * Licensed under the Apache License, Version 2.0.
 */
package com.ridgetopwalker.evacup.core.pack

import com.ridgetopwalker.evacup.core.PackManifest
import com.ridgetopwalker.evacup.core.areas.PackIdentity
import com.ridgetopwalker.evacup.core.areas.PackUrls
import java.io.File
import java.io.FileNotFoundException

/**
 * Staging download used by LocalPackStore.downloadAndVerifyArea.
 *
 * The pre-download manifest check must not attach a RollbackStore: PackReader
 * verifies every listed file whenever a store is present, and those files are
 * not in the staging directory yet. Floors are applied through minimumBuiltAt
 * and minimumSequence until the payload files have been written.
 */
object PackDownloadStaging {
    fun fileSource(dir: File): PackSource = object : PackSource {
        override fun getBytes(path: String): ByteArray {
            val file = File(dir, path)
            if (!file.exists()) throw FileNotFoundException(path)
            return file.readBytes()
        }
    }

    fun previewOptions(
        verifySignature: PackSignatureVerifier?,
        verifyHybrid: HybridPackVerifier?,
        store: RollbackStore,
        packId: String,
        areaId: String,
        lineage: String?,
    ): PackReaderOptions {
        val ids = PackRollbackFloors.ids(packId, areaId, lineage)
        return PackReaderOptions(
            minimumBuiltAt = PackRollbackFloors.latestBuiltAt(store, ids),
            minimumSequence = PackRollbackFloors.highestSequence(store, ids),
            verifySignature = verifySignature,
            verifyHybrid = verifyHybrid,
            rollbackStore = null,
            commitRollbackFloors = false,
        )
    }

    fun stagedOptions(
        verifySignature: PackSignatureVerifier?,
        verifyHybrid: HybridPackVerifier?,
        store: RollbackStore,
        packId: String,
        areaId: String,
        lineage: String?,
    ): PackReaderOptions = PackReaderOptions(
        verifySignature = verifySignature,
        verifyHybrid = verifyHybrid,
        rollbackStore = store,
        commitRollbackFloors = false,
        rollbackIds = PackRollbackFloors.ids(packId, areaId, lineage),
    )

    fun downloadAndVerifyArea(
        stageDir: File,
        packBaseUrl: String,
        areaId: String,
        lineage: String?,
        fetch: (String) -> ByteArray,
        optionsFor: (PackManifest) -> Pair<PackReaderOptions, PackReaderOptions>,
        onProgress: (Float) -> Unit = {},
    ): PackManifest {
        stageDir.mkdirs()
        val manifestBytes = fetch(PackUrls.file(packBaseUrl, "manifest.json"))
        File(stageDir, "manifest.json").writeBytes(manifestBytes)
        val preview = PackReader(fileSource(stageDir)).loadManifest()
        if (!PackIdentity.matchesRequested(preview.packId, areaId, lineage)) {
            throw IllegalStateException("Pack identity does not match the requested area")
        }
        val (previewOptions, stagedOptions) = optionsFor(preview)
        PackReader(fileSource(stageDir), previewOptions).loadManifest()
        onProgress(0.1f)

        val downloadable = preview.files.filter { PackUrls.isPreliminaryPackFile(it.path) }
        val totalFiles = downloadable.size.coerceAtLeast(1)
        downloadable.forEachIndexed { idx, fileEntry ->
            val bytes = fetch(PackUrls.file(packBaseUrl, fileEntry.path))
            val dest = File(stageDir, fileEntry.path)
            dest.parentFile?.mkdirs()
            dest.writeBytes(bytes)
            onProgress(0.1f + 0.8f * ((idx + 1).toFloat() / totalFiles.toFloat()))
        }

        val fullReader = PackReader(fileSource(stageDir), stagedOptions)
        val manifest = fullReader.loadManifest()
        if (!PackIdentity.matchesRequested(manifest.packId, areaId, lineage)) {
            throw IllegalStateException("Pack identity does not match the requested area")
        }
        val verify = fullReader.verifyAllFiles()
        if (!verify.ok) {
            val first = verify.errors.first()
            throw IllegalStateException("Pack verification failed (" + first.reason + "): " + first.path)
        }
        return manifest
    }
}
