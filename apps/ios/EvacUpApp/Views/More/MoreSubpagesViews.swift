import SwiftUI
import EvacUpCore

struct OfflineMapsView: View {
    @Environment(AppState.self) private var app
    var body: some View {
        @Bindable var prefs = app.prefs
        Page {
            BackHeader()
            PageTitle(text: "Offline maps")
            WebRow(title: "Auto-download on alert", icon: "arrow.down.circle", tone: W.settings,
                   toggle: $prefs.autoDownloadOnAlert)
            Text("When an official alert is detected, EvacUp downloads a map and route pack for your area if it is not already on this device.")
            DownloadRow()
            WebRow(title: "About", icon: "info.circle", tone: W.source) { app.stack.append(.about) }
        }
    }
}

struct DownloadedAreasView: View {
    @Environment(AppState.self) private var app
    var body: some View {
        Page {
            BackHeader()
            PageTitle(text: "Downloaded areas")
            if app.isDownloadingPack { ProgressView("Downloading and verifying…") }
            if app.areasIndex == nil {
                Text("Connect briefly to load the list of areas.")
                NavyButton(title: "Retry") { Task { await app.bootstrap() } }
            }
            ForEach(app.areasIndex?.areas ?? []) { area in
                let saved = app.downloadedAreaIds.contains(area.areaId)
                let active = area.areaId == app.selectedArea?.areaId
                VStack(alignment: .leading, spacing: 10) {
                    Text(area.name).font(.title3.bold())
                    Text((saved ? "Downloaded" : "Not downloaded") + " · " + ByteCountFormatter.string(fromByteCount: Int64(area.bytes), countStyle: .file))
                    if active { Text("Current area").pill() }
                    // A route needs its graph until the user stops directions.
                    if saved {
                        HStack {
                            if !active {
                                NavyButton(title: "Use") { Task { await app.choose(area, place: nil, manual: true) } }
                                    .disabled(app.showingNavigation)
                            }
                            OutlineNavyButton(title: "Remove") { Task { await app.deletePack(areaId: area.areaId) } }
                                .disabled(active && app.showingNavigation)
                        }
                    } else {
                        NavyButton(title: "Download") { Task { await app.downloadPack(for: area) } }
                    }
                }.card().disabled(app.isDownloadingPack)
            }
        }
    }
}

struct SettingsView: View {
    @Environment(AppState.self) private var app
    var body: some View {
        Page {
            BackHeader()
            PageTitle(text: "Settings")
            UnitsChooser()
            WebRow(title: "Downloaded areas", icon: "map.fill", tone: W.maps) { app.stack.append(.downloadedAreas) }
        }
    }
}

struct LayersView: View {
    @Environment(AppState.self) private var app
    var body: some View {
        @Bindable var prefs = app.prefs
        Page {
            BackHeader()
            PageTitle(text: "Layers")
            fixed("OSM base (offline)")
            Toggle("Topo / hillshade", isOn: $prefs.topoShown).font(.headline).card()
            fixed("Tsunami zones")
            fixed("Evacuation points")
            fixed("Evacuation route")
            Text("These map layers stay visible.")
        }
    }
    private func fixed(_ title: String) -> some View {
        HStack { Text(title).bold(); Spacer(); Text("Always on").foregroundStyle(W.hill) }.card()
    }
}

private struct AreaChoice: Identifiable {
    let area: AreaIndexEntry
    let place: AreaIndexPlace?
    var id: String { area.areaId + ":" + (place?.placeId ?? "") }
    var name: String { (place?.name ?? area.name) + ", " + area.stateName }
}

struct ChooseAreaView: View {
    @Environment(AppState.self) private var app
    @State private var query = ""
    private var choices: [AreaChoice] {
        var rows: [AreaChoice] = []
        for area in app.areasIndex?.areas ?? [] {
            if area.pickablePlaces.isEmpty { rows.append(AreaChoice(area: area, place: nil)) }
            else { rows += area.pickablePlaces.map { AreaChoice(area: area, place: $0) } }
        }
        return rows.filter { query.isEmpty || ($0.name + " " + $0.area.name + " " + $0.area.region).localizedCaseInsensitiveContains(query) }
            .sorted { $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending }
    }
    var body: some View {
        Page {
            BackHeader()
            PageTitle(text: "Choose your area", color: W.navy)
            Text("EvacUp shows the map and points for your area. Use your location, or choose your area from the list.")
            NavyButton(title: "Use my location") { Task { await app.useLocation() } }
            TextField("Search towns or counties", text: $query).card(border: W.navy)
            Text("EvacUp keeps your choice on this device only.").font(.subheadline)
            Text("SUPPORTED AREAS · A–Z").kicker()
            if app.isDownloadingPack { ProgressView("Downloading and verifying…") }
            if choices.isEmpty { Text("No towns or counties match.") }
            LazyVStack(spacing: 12) {
                ForEach(choices) { choice in
                    Button {
                        Task { await app.choose(choice.area, place: choice.place, manual: true) }
                    } label: {
                        VStack(alignment: .leading) {
                            Text(choice.name).font(.title3.bold())
                            if choice.place != nil { Text("Part of \(choice.area.name) map") }
                            if choice.area.areaId == app.selectedArea?.areaId && choice.place?.placeId == app.place?.placeId {
                                Text("Current area").pill()
                            }
                        }.card()
                    }.disabled(app.isDownloadingPack)
                }
            }
        }
    }
}

struct AboutView: View {
    @Environment(AppState.self) private var app
    var body: some View {
        Page {
            BackHeader()
            PageTitle(text: "About")
            Text(testNote).card()
            Text("Tsunami hazard data").font(.title2.bold())
            if app.oregon {
                Text("Oregon Department of Geology and Mineral Industries (DOGAMI) tsunami evacuation data.")
            } else {
                Text("Washington Department of Natural Resources (DNR), Washington Geological Survey (WGS) Digital Data Series 22. Washington DNR did not make EvacUp and does not endorse it.")
                Link("https://geo.wa.gov/", destination: URL(string: "https://geo.wa.gov/")!)
            }
            ForEach(app.loadedPack?.manifest.sources ?? [], id: \.id) { source in
                Text(source.dataset).font(.headline)
                Text(source.attribution)
                if let disclaimer = source.disclaimer { Text(disclaimer) }
                if let link = source.licenseUrl, let url = URL(string: link) { Link(link, destination: url) }
            }
            ForEach(app.loadedPack?.manifest.attribution ?? [], id: \.id) { entry in
                Text(entry.attribution)
                if let note = entry.disclaimer { Text(note) }
            }
            Text("Map and routing data").font(.title2.bold())
            MapCredits()
        }
    }
}

private struct MapCredits: View {
    var body: some View {
        Text("Routing data © OpenStreetMap contributors, available under the Open Database License (ODbL) 1.0.")
        Link("OpenStreetMap copyright", destination: URL(string: "https://www.openstreetmap.org/copyright")!)
        Link("ODbL 1.0", destination: URL(string: "https://opendatacommons.org/licenses/odbl/1-0/")!)
        Text("Map style based on Protomaps")
    }
}

struct LicencesView: View {
    var body: some View {
        Page {
            BackHeader()
            PageTitle(text: "Open-source licences")
            Text("Third-party notices").font(.title2.bold())
            Text("EvacUp © 2026 RidgetopWalker LLC. Licensed under the Apache License, Version 2.0. Distributed without warranty.")
            Link("Apache License 2.0", destination: URL(string: "https://www.apache.org/licenses/LICENSE-2.0")!)
            Text("MapLibre Native iOS · BSD 2-Clause")
            Link("MapLibre Native licence", destination: URL(string: "https://github.com/maplibre/maplibre-native/blob/main/LICENSE.md")!)
            MapCredits()
            Text("Swift packages").font(.headline)
            Text("EvacUpCore · Apache 2.0. Swift Crypto and Swift ASN.1 are used by the Linux build and distributed under Apache 2.0 with the Swift Runtime Library Exception.")
        }
    }
}
