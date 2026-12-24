import SwiftUI
import EvacUpCore

struct MyPointsView: View {
    @Environment(AppState.self) private var app
    @State private var adding = false
    @State private var editing: EditingCustomPoint?
    var body: some View {
        VStack(spacing: 0) {
            Page {
                PageTitle(text: "My evacuation points")
                if app.loadedPack == nil { Text("Download maps for your area to see official assembly areas.") }
                ForEach(app.points, id: \.id) { point in
                    let custom = point.kind == .custom
                    let danger = app.hazardous(point)
                    let warning = danger ? "\n⚠ Inside a tsunami hazard zone" : ""
                    let reason = DangerZoneReason.displayText(app.dangerZoneReason(for: point))
                    let subtitle = [app.source(point) + warning, reason, app.distance(point)]
                        .filter { !$0.isEmpty }.joined(separator: "\n")
                    WebRow(title: point.displayName, sub: subtitle,
                           icon: custom ? "star.fill" : "mappin.circle.fill", tone: danger ? W.zone : W.points) {
                        app.stack.append(.mapPoint(point))
                    }
                    if custom {
                        HStack {
                            Spacer()
                            SmallEditButton(pointName: point.displayName) {
                                editing = EditingCustomPoint(id: String(point.id.dropFirst("custom-".count)), name: point.displayName)
                            }
                        }
                    }
                }
            }
            NavyButton(title: "+ Add a point") { adding = true }.accessibilityIdentifier("points-add-button").padding()
        }.sheet(isPresented: $adding) { AddPointSheet(coordinate: app.locationService.coarseLocation) }
        .sheet(item: $editing) { item in EditCustomPointSheet(customId: item.id, pointName: item.name) }
    }
}

struct AddPointSheet: View {
    @Environment(AppState.self) private var app
    @Environment(\.dismiss) private var dismiss
    let coordinate: LngLat?
    var adjust: (() -> Void)?
    @State private var name = ""
    @State private var check = 0
    @State private var reason: DangerZoneReason?
    @State private var classification: DangerZoneStatus?
    var body: some View {
        Page {
            PageTitle(text: "Add a point")
            if check == 0 {
                Text("Name this point").font(.headline)
                TextField("Point name", text: $name).textFieldStyle(.roundedBorder)
                Text("Saved only on this device. Nothing is sent to a server.")
                if let adjust {
                    OutlineNavyButton(title: "Adjust location") { adjust(); dismiss() }
                }
            }
            // Never classify an unknown location or missing pack as outside the zone.
            if let coordinate, let pack = app.loadedPack, app.selectedArea?.contains(coordinate) == true {
                if check > 0, let classification {
                    Text("Confirmation \(check) of 2").font(.title2.bold())
                    Text(check == 1 ? classification.warningSummary + " GO NOW will NEVER automatically route you here. Are you sure you want to continue?" :
                            "Saving a point inside a tsunami hazard zone is unsafe during an evacuation. Save this point anyway?")
                        .card(W.alert, border: W.ochre)
                }
                if check == 2 {
                    Picker(DangerZoneReason.placeholder, selection: $reason) {
                        Text(DangerZoneReason.placeholder).tag(nil as DangerZoneReason?)
                        ForEach(DangerZoneReason.allCases, id: \.self) { option in
                            Text(option.label).tag(Optional(option))
                        }
                    }
                    .pickerStyle(.menu)
                    .accessibilityIdentifier("danger-zone-reason-picker")
                }
                NavyButton(title: ["Save on this device", "Continue Anyway", "Save Anyway"][check]) {
                    // Only scan the polygons when the user attempts to save.
                    let status = classification ?? CustomPointZoneClassifier.classify(coordinate, zones: pack.zones)
                    if status.insideHazardZone && check < 2 {
                        classification = status
                        reason = nil
                        check += 1
                        return
                    }
                    guard !status.insideHazardZone || reason != nil else { return }
                    app.customPointsStore.addPoint(areaId: pack.areaId, name: name, note: "", coordinates: coordinate,
                                                   inHazardZone: status.insideHazardZone,
                                                   dangerZoneReason: status.insideHazardZone ? reason : nil)
                    app.rebuildRouter()
                    dismiss()
                }.disabled(name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || (check == 2 && reason == nil))
            } else {
                Text("Download maps and use a location inside this area. Long-press the Map to add a point there instead.")
                NavyButton(title: "Save on this device") {}.disabled(true)
            }
            OutlineNavyButton(title: "Cancel") { resetConfirmation(); dismiss() }
        }.foregroundStyle(W.navy).buttonStyle(.plain)
            .onDisappear { resetConfirmation() }
            .onChange(of: coordinate) { resetConfirmation() }
            .onChange(of: app.loadedPack?.manifest) { resetConfirmation() }
    }

    private func resetConfirmation() {
        reason = nil
        classification = nil
        check = 0
    }
}
