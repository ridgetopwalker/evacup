/*
 * Copyright 2026 RidgetopWalker LLC
 * Licensed under the Apache License, Version 2.0.
 */
package com.ridgetopwalker.evacup.core.pack

/**
 * Mirror sources are marked bad only for pack or trust integrity failures.
 * Local configuration errors such as an unpinned production root must not
 * disable a source for the rest of the session.
 */
object PackIntegrity {
    fun isMirrorIntegrityFailure(message: String?): Boolean {
        if (message.isNullOrBlank()) return false
        if (message.contains("unpinned", ignoreCase = true)) return false
        if (message.contains("fingerprint is invalid", ignoreCase = true)) return false
        if (message.contains("requires a pinned root", ignoreCase = true)) return false
        return message.contains("signature", ignoreCase = true)
            || message.contains("hash", ignoreCase = true)
            || message.contains("verification", ignoreCase = true)
            || message.contains("expired", ignoreCase = true)
            || message.contains("identity", ignoreCase = true)
            || message.contains("rollback", ignoreCase = true)
            || message.contains("scope", ignoreCase = true)
            || message.contains("revoked", ignoreCase = true)
            || message.contains("pin", ignoreCase = true)
            || message.contains("catalog", ignoreCase = true)
    }
}
