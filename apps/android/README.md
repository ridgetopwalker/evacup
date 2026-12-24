# EvacUp Android (Native Kotlin + Jetpack Compose)

Native Android port of EvacUp by RidgetopWalker LLC (Apache-2.0).

## Modules
- `:core` — Pure Kotlin/JVM library with zero Android or third-party runtime dependencies. Implements WGS84 geometry, CAP 1.2 XML & NWS GeoJSON parsing + FNV-1a 64 content hashing + alert folding, stay-or-go rules engine (`rules.v1.json`), signed offline pack reader (Ed25519 + SHA-256 + rollback floor), T2 safety invariants, backward multi-source Dijkstra router (hazard-depth minimization + Tobler slope speed + turn hints), `RouteProgressTracker`, and v3 `AreasIndex`.
- `:app` — Jetpack Compose + MapLibre Android app (`com.ridgetopwalker.evacup`, minSdk 26, targetSdk 36) with offline-first verified pack storage, local-only rough-location area detection, area-only NWS alerts + 30-day searchable history, custom evacuation points with crosshair fine-tuning & 2-step hazard confirmation, live turn-by-turn navigation, and the 4-step Practice Evacuation Drill.

## Building & Testing (on a LaneMan lane machine or developer workstation)
```bash
./gradlew :core:test
./gradlew :app:assembleDebug
```

> Note: Per `/home/box/BOX-RULES.md`, Gradle builds are disabled on the shared bot box. Run Gradle commands on a LaneMan lane machine or Android workstation.
