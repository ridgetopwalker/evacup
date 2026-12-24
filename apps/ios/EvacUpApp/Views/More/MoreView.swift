import SwiftUI
import EvacUpCore

struct MoreView: View {
    @Environment(AppState.self) private var app
    var body: some View {
        Page {
            PageTitle(text: "More", color: W.navy)
            Text(testNote).card()
            UnitsChooser()
            WebRow(title: "Offline maps", icon: "map.fill", tone: W.maps, id: "more-offline-maps") { app.stack.append(.offlineMaps) }
            WebRow(title: "Layers", icon: "square.3.layers.3d", tone: W.zone, id: "more-layers") { app.stack.append(.layers) }
            WebRow(title: "About", icon: "info.circle", tone: W.source, id: "more-about") { app.stack.append(.about) }
            WebRow(title: "Open-source licences", icon: "doc.text", tone: W.source, id: "more-licences") { app.stack.append(.licences) }
        }
    }
}

struct UnitsChooser: View {
    @Environment(AppState.self) private var app
    private func label(_ pref: UnitsPreference) -> String {
        // Resolve Automatic independently of any manual override.
        let units = resolveUnits(preference: pref, regionCode: Locale.current.region?.identifier)
        return (pref == .automatic ? "Automatic · " : "") + (units == .imperial ? "Feet and miles" : "Metres and km")
    }
    var body: some View {
        Text("Distance units").font(.title3.bold())
        ForEach(UnitsPreference.allCases, id: \.rawValue) { option in
            RadioOption(title: label(option), selected: app.prefs.unitsPreference == option) { app.prefs.unitsPreference = option }
        }
    }
}

struct DownloadRow: View {
    @Environment(AppState.self) private var app
    var id = "download-maps"
    private var subtitle: String {
        guard let area = app.selectedArea, app.loadedPack != nil else { return "" }
        return "Maps saved for offline use · " + String(format: "%.1f MB", Double(area.bytes) / 1048576)
    }
    var body: some View {
        WebRow(title: "Download maps for my area", sub: subtitle, icon: "arrow.down.circle.fill", tone: W.maps, id: id) {
            app.stack.append(.downloadedAreas)
        }
    }
}
