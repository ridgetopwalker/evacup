# EvacUp for iPhone (Native Swift + SwiftUI)

Native iOS 17+ port of EvacUp (`com.ridgetopwalker.evacup`), licensed under the Apache License, Version 2.0.

## Architecture

- **`EvacUpCore/`** — Pure Swift package (zero embedded JS engine) implementing exact parity with `packages/core`:
  - `Geo/` — WGS84 point-in-polygon with holes, antimeridian unwrapping, haversine (6,371,008.8 m), equirectangular boundary distance, tsunami zone classification, and `PolygonIndex`.
  - `CAP/` — Strict CAP 1.2 XML parser, NWS GeoJSON parser, 64-bit FNV-1a deduplication hash, and `getActiveAlerts` lifecycle folding.
  - `Rules/` — Ordered rules engine loading `rules.v1.json` and flash-flood low-lying assessment.
  - `Pack/` — Schema v1/v2 manifest reader, canonical Ed25519 signature verification (`CryptoKit` on Apple / `swift-crypto` on Linux), SHA-256 whole-file verification, rollback floor protection, T2 safety invariants, and v3 `AreasIndex`.
  - `Router/` — Backward multi-source Dijkstra with hazard-depth minimization (`deeperM`), Tobler hiking speed, turn-by-turn steps, target-locked `reroute`, and `RouteProgressTracker` (off-route hysteresis + latched arrival).
  - `Tests/EvacUpCoreTests/` — Directly loads all 5 shared golden vector files (`fixtures/vectors/*.v1.json`, 120 cases) plus Ed25519/SHA-256/rollback/progress unit tests.
- **`EvacUpApp/`** — Native SwiftUI iPhone app (`project.yml` for XcodeGen, MapLibre Native iOS via SPM, CoreLocation reduced-accuracy local area detection, area-only NWS alert fetching + 30-day history, 2-step hazard-zone custom point confirmation, live turn-by-turn navigation, and 4-step Practice drill).

## Running Tests & Building on macOS (Mac mini)

1. **Run the 120 shared golden test vectors + unit tests:**
   ```bash
   cd apps/ios/EvacUpCore
   swift test
   ```
2. **Generate the Xcode project and build for iPhone Simulator:**
   ```bash
   cd apps/ios
   xcodegen generate
   xcodebuild -project EvacUp.xcodeproj -scheme EvacUpApp -destination 'platform=iOS Simulator,name=iPhone 16' build
   ```
