// Copyright 2026 RidgetopWalker LLC. Licensed under the Apache License, Version 2.0.
//
// Mirror sources are marked bad only for pack or trust integrity failures.
// Local configuration errors such as an unpinned production root must not
// disable a source for the rest of the session.

import Foundation

public enum PackIntegrity {
    public static func isMirrorIntegrityFailure(_ error: Error) -> Bool {
        let text = String(describing: error)
        if text.localizedCaseInsensitiveContains("unpinned") { return false }
        if text.localizedCaseInsensitiveContains("fingerprint is invalid") { return false }
        if text.localizedCaseInsensitiveContains("requires a pinned root") { return false }
        return text.localizedCaseInsensitiveContains("signature")
            || text.localizedCaseInsensitiveContains("hash")
            || text.localizedCaseInsensitiveContains("verification")
            || text.localizedCaseInsensitiveContains("expired")
            || text.localizedCaseInsensitiveContains("identity")
            || text.localizedCaseInsensitiveContains("rollback")
            || text.localizedCaseInsensitiveContains("scope")
            || text.localizedCaseInsensitiveContains("revoked")
            || text.localizedCaseInsensitiveContains("pin")
            || text.localizedCaseInsensitiveContains("catalog")
    }
}
