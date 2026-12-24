/*
 * Copyright 2026 RidgetopWalker LLC
 * Licensed under the Apache License, Version 2.0.
 */
package com.ridgetopwalker.evacup.core.basemap

import java.io.BufferedInputStream
import java.io.File
import java.io.OutputStream
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.URLDecoder
import java.util.UUID
import java.util.concurrent.Executors

/**
 * A tiny HTTP server that listens on 127.0.0.1 only (the phone itself) and hands
 * MapLibre the offline basemap tiles, label fonts (glyphs) and icons (sprites)
 * from a verified local pack folder.
 *
 * Why: MapLibre Android 11.6.1 cannot open pmtiles:// archives, but it can load
 * ordinary http tile URLs. Serving them from loopback keeps everything offline:
 * the socket never leaves the device, and the random path token means only this
 * app's style knows where to ask.
 *
 * Served paths (under /<token>/):
 * - basemap/{z}/{x}/{y}.mvt  -> one decompressed vector tile from basemap.pmtiles
 * - glyphs/<font>/<range>.pbf
 * - sprites/light.json, sprites/light.png, sprites/light@2x.json, sprites/light@2x.png
 */
class OfflinePackTileServer(private val packDir: File) : AutoCloseable {
    private val token = UUID.randomUUID().toString().replace("-", "")
    private val server = ServerSocket()
    private val pool = Executors.newFixedThreadPool(4) { r -> Thread(r, "evacup-offline-tiles").apply { isDaemon = true } }
    private val archive: PmTilesArchive? =
        File(packDir, "basemap.pmtiles").takeIf { it.isFile }?.let { runCatching { PmTilesArchive(it) }.getOrNull() }
    @Volatile private var running = true

    init {
        server.bind(InetSocketAddress(InetAddress.getByName("127.0.0.1"), 0))
        Thread({ acceptLoop() }, "evacup-offline-tiles-accept").apply { isDaemon = true }.start()
    }

    val port: Int get() = server.localPort

    /** Base URL such as http://127.0.0.1:40123/<token> . */
    val baseUrl: String get() = "http://127.0.0.1:" + port + "/" + token

    /** True when the pack's basemap archive opened successfully. */
    val hasBasemap: Boolean get() = archive != null

    private fun acceptLoop() {
        while (running) {
            val socket = try { server.accept() } catch (e: Exception) { break }
            pool.execute { handle(socket) }
        }
    }

    private fun handle(socket: Socket) {
        socket.use { s ->
            try {
                s.soTimeout = 10_000
                val input = BufferedInputStream(s.getInputStream())
                val requestLine = readLine(input) ?: return
                // Drain headers so the client sees a clean request/response exchange.
                while (true) {
                    val h = readLine(input) ?: break
                    if (h.isEmpty()) break
                }
                val parts = requestLine.split(' ')
                val out = s.getOutputStream()
                if (parts.size < 2 || (parts[0] != "GET" && parts[0] != "HEAD")) {
                    respond(out, 405, "text/plain", ByteArray(0))
                    return
                }
                val body = resolve(parts[1])
                if (body == null) {
                    // 204 tells MapLibre "no tile here", which is normal outside the pack area.
                    respond(out, if (parts[1].contains("/basemap/")) 204 else 404, "text/plain", ByteArray(0))
                } else {
                    respond(out, 200, body.second, if (parts[0] == "HEAD") ByteArray(0) else body.first, body.first.size)
                }
            } catch (e: Exception) {
                // A client that disconnects mid-request is harmless; just drop it.
            }
        }
    }

    /** Maps a request path to bytes + content type, or null if not found. */
    fun resolve(rawPath: String): Pair<ByteArray, String>? {
        val path = rawPath.substringBefore('?')
        val prefix = "/" + token + "/"
        if (!path.startsWith(prefix)) return null
        val rel = try { URLDecoder.decode(path.removePrefix(prefix), "UTF-8") } catch (e: Exception) { return null }
        // Never allow the request to climb out of the pack folder.
        if (rel.contains("..") || rel.contains('\\') || rel.startsWith("/")) return null

        tilePattern.matchEntire(rel)?.let { m ->
            val z = m.groupValues[1].toIntOrNull() ?: return null
            val x = m.groupValues[2].toIntOrNull() ?: return null
            val y = m.groupValues[3].toIntOrNull() ?: return null
            val tile = try { archive?.getTile(z, x, y) } catch (e: Exception) { null } ?: return null
            return tile to "application/x-protobuf"
        }
        val allowed = glyphPattern.matches(rel) || spritePattern.matches(rel)
        if (!allowed) return null
        val f = File(packDir, rel)
        if (!f.isFile) return null
        val type = when {
            rel.endsWith(".png") -> "image/png"
            rel.endsWith(".json") -> "application/json"
            else -> "application/x-protobuf"
        }
        return f.readBytes() to type
    }

    private fun respond(out: OutputStream, status: Int, type: String, body: ByteArray, declaredLength: Int = body.size) {
        val reason = when (status) { 200 -> "OK"; 204 -> "No Content"; 404 -> "Not Found"; else -> "Method Not Allowed" }
        val head = "HTTP/1.1 " + status + " " + reason + "\r\n" +
            "Content-Type: " + type + "\r\n" +
            "Content-Length: " + declaredLength + "\r\n" +
            "Connection: close\r\n\r\n"
        out.write(head.toByteArray(Charsets.US_ASCII))
        out.write(body)
        out.flush()
    }

    private fun readLine(input: BufferedInputStream): String? {
        val sb = StringBuilder()
        while (true) {
            val c = input.read()
            if (c == -1) return if (sb.isEmpty()) null else sb.toString()
            if (c == '\n'.code) return sb.toString().removeSuffix("\r")
            sb.append(c.toChar())
            if (sb.length > 8192) return null
        }
    }

    override fun close() {
        running = false
        runCatching { server.close() }
        pool.shutdownNow()
        runCatching { archive?.close() }
    }

    companion object {
        private val tilePattern = Regex("basemap/(\\d{1,2})/(\\d{1,7})/(\\d{1,7})\\.mvt")
        private val glyphPattern = Regex("glyphs/[A-Za-z0-9 _-]{1,64}/\\d{1,5}-\\d{1,5}\\.pbf")
        private val spritePattern = Regex("sprites/light(@2x)?\\.(json|png)")
    }
}
