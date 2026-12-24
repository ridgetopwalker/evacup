// Copyright 2026 RidgetopWalker LLC. Licensed under the Apache License, Version 2.0.
//
// Main entry point for the native EvacUp iPhone app.

import SwiftUI

@main
struct EvacUpApp: App {
    @State private var appState = AppState()

    var body: some Scene {
        WindowGroup {
            RootTabView()
                .environment(appState)
                .task {
                    await appState.bootstrap()
                }
        }
    }
}
