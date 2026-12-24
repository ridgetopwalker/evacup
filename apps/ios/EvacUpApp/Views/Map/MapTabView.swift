import SwiftUI
import EvacUpCore

struct MapRoundButton: View {
    let icon: String
    let label: String
    let id: String
    let action: () -> Void
    var body: some View {
        Button(action: action) {
            Image(systemName: icon).font(.title2.bold()).frame(width: 48, height: 48)
                .background(W.paper, in: Circle()).overlay(Circle().strokeBorder(W.navy, lineWidth: 2))
                .shadow(color: W.shadow.opacity(0.16), radius: 3, y: 2)
        }.accessibilityLabel(label).accessibilityIdentifier(id)
    }
}

struct MapTabView: View {
    @Environment(AppState.self) private var app
    var focus: SafePoint?
    var session: ActiveNavigationSession?
    var navCamera: NavMapCameraConfig? = nil
    var onToggleOrientation: (() -> Void)? = nil
    var onRecenter: (() -> Void)? = nil
    @State private var locate = 0
    @State private var north = 0
    @State private var recenter = 0
    // Bind sheet presentation and coordinates together so a new long press
    // cannot reopen the previous point while SwiftUI updates the map.
    private struct Draft: Identifiable {
        let id = UUID()
        let coordinate: LngLat
    }
    @State private var draft: Draft?
    @State private var adjusting: LngLat?
    @State private var adjustedCenter: LngLat?
    @State private var pending: SafePoint?
    @State private var editing: EditingCustomPoint?

    private var location: LngLat {
        session?.snapshot?.snappedPosition ?? app.origin ?? app.mapCenter
    }

    private var center: LngLat {
        if session != nil { return location }
        return adjusting ?? focus?.coordinates ?? app.mapCenter
    }

    var body: some View {
        ZStack {
            MapLibreMapView(center: center, dangerZoneShown: app.prefs.dangerZoneShown,
                            locateRequest: locate, locateTarget: location, northRequest: north, recenterRequest: recenter, zoomLevel: focus == nil ? 13.5 : 16,
                            zones: app.loadedPack?.zones, officialPoints: app.loadedPack?.safePoints ?? [],
                            customPoints: app.mapCustomPoints, routeCoordinates: session?.route.coordinates,
                            packDirectoryURL: app.loadedPack?.directoryURL,
                            onLongPress: session == nil ? addPoint : nil,
                            onPointTap: session == nil && focus == nil && adjusting == nil ? focusPoint : nil,
                            onCenterChanged: { position in
                                if adjusting != nil { adjustedCenter = position }
                            },
                            navCamera: navCamera)
            if adjusting != nil {
                Image(systemName: "plus.circle.fill").font(.largeTitle).foregroundStyle(W.navy, W.zone)
                    .allowsHitTesting(false)
            }
            VStack(alignment: .leading, spacing: 8) {
                HStack(alignment: .top) {
                    if session == nil { chip }
                    Spacer()
                    MapRoundButton(icon: app.prefs.dangerZoneShown ? "eye.slash" : "eye",
                                   label: app.prefs.dangerZoneShown ? "Hide hazard zones" : "Show hazard zones",
                                   id: "map-eye-button") { app.prefs.dangerZoneShown.toggle() }
                }
                if app.prefs.dangerZoneShown && session == nil {
                    VStack(alignment: .leading) {
                        Label { Text("Modeled flooding area") } icon: { Rectangle().fill(.orange).frame(width: 16, height: 12) }
                        Label { Text("Evacuation points") } icon: { Circle().fill(W.points).frame(width: 14, height: 14) }
                    }.font(.caption.bold()).padding(10).background(W.paper, in: RoundedRectangle(cornerRadius: 12))
                }
                Spacer(minLength: 0)
                HStack(alignment: .bottom) {
                    if session == nil {
                        Button("© OpenStreetMap contributors") { app.stack.append(.about) }
                            .font(.caption.bold()).padding(6).background(W.paper, in: Capsule()).accessibilityIdentifier("map-credit")
                    }
                    Spacer()
                    if let navCam = navCamera {
                        VStack(alignment: .trailing, spacing: 10) {
                            if !navCam.follow {
                                Button {
                                    onRecenter?()
                                } label: {
                                    Label("Re-center", systemImage: "location.fill")
                                        .font(.subheadline.bold())
                                        .foregroundStyle(W.navy)
                                        .padding(.horizontal, 14)
                                        .padding(.vertical, 10)
                                        .background(W.paper, in: Capsule())
                                        .overlay(Capsule().strokeBorder(W.navy, lineWidth: 2))
                                        .shadow(color: W.shadow.opacity(0.16), radius: 3, y: 2)
                                }
                                .accessibilityIdentifier("nav-recenter-button")
                            }
                            let isHeadingUp = navCam.orientationMode == .headingUp
                            Button {
                                onToggleOrientation?()
                            } label: {
                                Label(
                                    isHeadingUp ? "Heading up" : "North up",
                                    systemImage: isHeadingUp ? "location.north.line.fill" : "safari"
                                )
                                .font(.subheadline.bold())
                                .foregroundStyle(isHeadingUp ? W.paper : W.navy)
                                .padding(.horizontal, 14)
                                .padding(.vertical, 10)
                                .background(isHeadingUp ? W.navy : W.paper, in: Capsule())
                                .overlay(Capsule().strokeBorder(W.navy, lineWidth: 2))
                                .shadow(color: W.shadow.opacity(0.16), radius: 3, y: 2)
                            }
                            .accessibilityLabel(isHeadingUp ? "Heading up" : "North up")
                            .accessibilityIdentifier("nav-orientation-toggle")
                        }
                    } else {
                        VStack(spacing: 10) {
                            MapRoundButton(icon: "location.fill", label: "Show my location", id: "map-locate-button") {
                                app.locationService.requestCoarseLocationForAreaDetection()
                                locate += 1
                            }
                            MapRoundButton(icon: "location.north.fill", label: "Compass", id: "map-compass-button") { north += 1 }
                        }
                    }
                }
                if let adjusting {
                    VStack(spacing: 8) {
                        Text("Pan map to fine-tune evacuation point").font(.headline)
                        NavyButton(title: "Set as evacuation point") {
                            let point = adjustedCenter ?? adjusting
                            self.adjusting = nil
                            draft = Draft(coordinate: point)
                        }
                        Button("Cancel") { self.adjusting = nil }
                    }.card()
                } else if let focus {
                    // Show the current saved copy, so a rename from the Edit sheet appears at once
                    // (the navigation stack keeps the point as it was when it was opened).
                    let shown = app.points.first(where: { $0.id == focus.id }) ?? focus
                    VStack(alignment: .leading, spacing: 8) {
                        HStack(alignment: .center, spacing: 8) {
                            Text(shown.displayName).font(.title2.bold())
                            // Small Edit button on a custom point's info card, so editing never needs a long press.
                            if shown.kind == .custom {
                                Spacer(minLength: 0)
                                SmallEditButton(pointName: shown.displayName) {
                                    editing = EditingCustomPoint(id: String(shown.id.dropFirst("custom-".count)), name: shown.displayName)
                                }
                            }
                        }
                        Text(app.source(shown)).font(.subheadline)
                        if let reason = app.dangerZoneReason(for: shown) {
                            Text(DangerZoneReason.displayText(reason)).font(.subheadline)
                        }
                        Text(app.distance(shown)).bold()
                        if app.hazardous(shown) { Text("In the hazard zone").pill(W.zone) }
                        NavyButton(title: "Go here") { pending = shown }
                    }.card()
                }
            }.padding(12)
        }.onChange(of: app.custom.map(\.id)) {
            // A custom point removed from its Edit sheet must not leave its info card on screen.
            if let focus, focus.kind == .custom, !app.points.contains(where: { $0.id == focus.id }) { app.back() }
        }.sheet(item: $editing) { item in
            EditCustomPointSheet(customId: item.id, pointName: item.name)
        }.sheet(item: $draft) { item in
            AddPointSheet(coordinate: item.coordinate, adjust: {
                adjustedCenter = item.coordinate
                adjusting = item.coordinate
                // Always recentre on the pressed spot: the crosshair is at screen centre, and the
                // user may have panned since the map last moved to its requested center.
                recenter += 1
            })
        }
            .destinationChecks($pending) { point in
                if app.warning { app.go(to: point) }
                else { app.destination = point; app.stack.append(.start) }
            }
    }
    private func focusPoint(_ point: SafePoint) {
        app.stack.append(.mapPoint(point))
    }
    private func addPoint(_ coordinate: LngLat) {
        adjusting = nil
        draft = Draft(coordinate: coordinate)
    }
    private var chip: some View {
        Button {
            if focus != nil { app.back() } else { app.stack.append(.areaPicker) }
        } label: {
            HStack {
                if focus != nil { Label("Back", systemImage: "arrow.left").bold() }
                else {
                    VStack(alignment: .leading) {
                        Text(app.areaName).font(.headline)
                        Text(app.areaSource).font(.caption.bold())
                    }
                    Image(systemName: "chevron.down")
                }
            }.padding(.horizontal, 18).padding(.vertical, 10).background(W.paper, in: Capsule())
                .overlay(Capsule().strokeBorder(W.navy, lineWidth: 2))
        }.accessibilityIdentifier("map-area-chip")
    }
}
