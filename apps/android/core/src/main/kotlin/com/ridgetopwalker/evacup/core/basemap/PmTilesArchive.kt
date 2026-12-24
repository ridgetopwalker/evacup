/*
 * Copyright 2026 RidgetopWalker LLC
 * Licensed under the Apache License, Version 2.0.
 */
package com.ridgetopwalker.evacup.core.basemap

import java.io.File
import java.io.RandomAccessFile
import java.util.zip.GZIPInputStream

/**
 * Minimal read-only reader for a PMTiles v3 archive (the pack's basemap.pmtiles).
 *
 * Why this exists: the offline basemap ships as one PMTiles file, but MapLibre
 * Android 11.6.1 can only read MBTiles or plain {z}/{x}/{y} URLs, not pmtiles://.
 * This reader finds one tile by zoom/x/y inside the archive so the app can hand
 * that tile to MapLibre through a loopback-only local server. Nothing here uses
 * the network.
 *
 * Format reference: https://github.com/protomaps/PMTiles/blob/main/spec/v3/spec.md
 * Only the pieces needed to read tiles are implemented: the 127-byte header,
 * gzip-compressed root and leaf directories, and tile data.
 */
class PmTilesArchive(file: File) : AutoCloseable {
    private val raf = RandomAccessFile(file, "r")

    val minZoom: Int
    val maxZoom: Int
    /** 1 = MVT (vector), 2 = PNG, 3 = JPEG, 4 = WebP, 5 = AVIF. */
    val tileType: Int
    private val tileCompression: Int
    private val internalCompression: Int
    private val leafDirsOffset: Long
    private val tileDataOffset: Long
    private val rootDir: List<Entry>

    private data class Entry(val tileId: Long, val runLength: Long, val length: Int, val offset: Long)

    init {
        val header = ByteArray(127)
        synchronized(raf) {
            raf.seek(0)
            raf.readFully(header)
        }
        require(String(header, 0, 7, Charsets.US_ASCII) == "PMTiles") { "Not a PMTiles archive" }
        require(header[7].toInt() == 3) { "Unsupported PMTiles version: " + header[7] }
        val rootOffset = le64(header, 8)
        val rootLength = le64(header, 16)
        leafDirsOffset = le64(header, 40)
        tileDataOffset = le64(header, 56)
        internalCompression = header[97].toInt()
        tileCompression = header[98].toInt()
        tileType = header[99].toInt()
        minZoom = header[100].toInt()
        maxZoom = header[101].toInt()
        rootDir = readDirectory(rootOffset, rootLength)
    }

    /**
     * Returns the decompressed bytes of tile z/x/y, or null when the archive has
     * no tile there (for example outside the pack area).
     */
    fun getTile(z: Int, x: Int, y: Int): ByteArray? {
        if (z < 0 || z > 26) return null
        val n = 1L shl z
        if (x < 0 || y < 0 || x >= n || y >= n) return null
        val tileId = zxyToTileId(z, x.toLong(), y.toLong())
        var dir = rootDir
        // Leaf directories can nest; the spec allows a small depth, so cap the walk.
        repeat(4) {
            val entry = findEntry(dir, tileId) ?: return null
            if (entry.runLength == 0L) {
                dir = readDirectory(leafDirsOffset + entry.offset, entry.length.toLong())
            } else {
                val raw = readBytes(tileDataOffset + entry.offset, entry.length)
                return if (tileCompression == 2) gunzip(raw) else raw
            }
        }
        return null
    }

    override fun close() {
        synchronized(raf) { raf.close() }
    }

    private fun readBytes(offset: Long, length: Int): ByteArray {
        val out = ByteArray(length)
        synchronized(raf) {
            raf.seek(offset)
            raf.readFully(out)
        }
        return out
    }

    private fun readDirectory(offset: Long, length: Long): List<Entry> {
        val raw = readBytes(offset, length.toInt())
        // Compression 1 = none, 2 = gzip. Other codecs are not used by EvacUp packs.
        val b = if (internalCompression == 2) gunzip(raw) else raw
        val cursor = intArrayOf(0)
        val count = readVarint(b, cursor).toInt()
        val ids = LongArray(count)
        var last = 0L
        for (i in 0 until count) {
            last += readVarint(b, cursor)
            ids[i] = last
        }
        val runs = LongArray(count) { readVarint(b, cursor) }
        val lengths = IntArray(count) { readVarint(b, cursor).toInt() }
        val offsets = LongArray(count)
        for (i in 0 until count) {
            val v = readVarint(b, cursor)
            // Offset 0 means "right after the previous entry"; otherwise stored as offset + 1.
            offsets[i] = if (v == 0L && i > 0) offsets[i - 1] + lengths[i - 1] else v - 1
        }
        return List(count) { Entry(ids[it], runs[it], lengths[it], offsets[it]) }
    }

    companion object {
        private fun gunzip(bytes: ByteArray): ByteArray =
            GZIPInputStream(bytes.inputStream()).use { it.readBytes() }

        private fun le64(b: ByteArray, off: Int): Long {
            var v = 0L
            for (i in 7 downTo 0) v = (v shl 8) or (b[off + i].toLong() and 0xff)
            return v
        }

        private fun readVarint(b: ByteArray, cursor: IntArray): Long {
            var result = 0L
            var shift = 0
            while (true) {
                val c = b[cursor[0]++].toInt() and 0xff
                result = result or ((c and 0x7f).toLong() shl shift)
                if (c and 0x80 == 0) return result
                shift += 7
            }
        }

        /** Converts z/x/y to the PMTiles Hilbert-curve tile id. */
        fun zxyToTileId(z: Int, x: Long, y: Long): Long {
            val side = 1L shl z
            var acc = (side * side - 1) / 3
            var d = 0L
            var tx = x
            var ty = y
            var s = side / 2
            while (s > 0) {
                val rx = if (tx and s > 0) 1L else 0L
                val ry = if (ty and s > 0) 1L else 0L
                d += s * s * ((3 * rx) xor ry)
                if (ry == 0L) {
                    if (rx == 1L) {
                        tx = s - 1 - tx
                        ty = s - 1 - ty
                    }
                    val tmp = tx
                    tx = ty
                    ty = tmp
                }
                s /= 2
            }
            acc += d
            return acc
        }

        /**
         * Finds the directory entry covering a tile id. Entries are sorted by id;
         * a run covers runLength consecutive ids, and a leaf pointer (runLength 0)
         * covers every id from its own id up to the next entry.
         */
        private fun findEntry(entries: List<Entry>, tileId: Long): Entry? {
            var lo = 0
            var hi = entries.size - 1
            while (lo <= hi) {
                val m = (lo + hi) ushr 1
                val e = entries[m]
                if (tileId < e.tileId) {
                    hi = m - 1
                } else if (e.runLength != 0L && tileId >= e.tileId + e.runLength) {
                    lo = m + 1
                } else if (e.runLength == 0L && tileId > e.tileId && m + 1 < entries.size && tileId >= entries[m + 1].tileId) {
                    lo = m + 1
                } else {
                    return e
                }
            }
            // A leaf pointer just before the insertion point covers this id.
            if (hi >= 0 && entries[hi].runLength == 0L) return entries[hi]
            return null
        }
    }
}
