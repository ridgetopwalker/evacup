import SwiftUI
import EvacUpCore

struct RootTabView: View {
    @Environment(AppState.self) private var app
    private var tabsVisible: Bool {
        guard !app.showingNavigation else { return false }
        switch app.stack.last {
        case .start, .chooseDest, .areaPicker, .settings, .practice, .navDetails: return false
        default: return true
        }
    }
    var body: some View {
        VStack(spacing: 0) {
            TestBuildBanner()
            if let error = app.statusErrorMessage {
                Button { app.statusErrorMessage = nil } label: {
                    HStack { Text(error); Spacer(); Image(systemName: "xmark") }.padding(10).background(W.alert)
                }.accessibilityHint("Dismiss")
            }
            screen.frame(maxWidth: .infinity, maxHeight: .infinity)
            if tabsVisible {
                if app.warning { WarningGoNowBar() }
                else if app.tab != .home && app.stack.isEmpty { OfficialAlertBanner() }
                WebTabBar()
            }
        }.disabled(app.computingRoute).overlay {
            if app.computingRoute {
                ProgressView("Finding a route…").padding(22).background(W.paper, in: RoundedRectangle(cornerRadius: 16))
            }
        }.background(W.foam.ignoresSafeArea()).foregroundStyle(W.navy).buttonStyle(.plain)
            .preferredColorScheme(.light)
            .onChange(of: app.locationService.liveFix) { _, fix in
                if let fix { app.processLiveFix(fix) }
            }
            .onChange(of: app.prefs.autoDownloadOnAlert) { _, enabled in
                if enabled, let area = app.selectedArea, app.currentAlert != nil,
                   app.loadedPack == nil, !app.isDownloadingPack {
                    Task { await app.downloadPack(for: area) }
                }
            }
            // Keep alerts current even when the same screen remains open.
            .task {
                while !Task.isCancelled {
                    do { try await Task.sleep(for: .seconds(300)) } catch { return }
                    if !app.isRefreshingAlerts { await app.refreshAlerts() }
                }
            }
    }

    @ViewBuilder private var screen: some View {
        switch app.stack.last {
        case .start: GoNowStartView()
        case .chooseDest: ChangeDestinationView()
        case .areaPicker: ChooseAreaView()
        case .offlineMaps: OfflineMapsView()
        case .layers: LayersView()
        case .about: AboutView()
        case .licences: LicencesView()
        case .settings: SettingsView()
        case .downloadedAreas: DownloadedAreasView()
        case .alertDetail: AlertDetailView()
        case .navDetails: NavDetailsView()
        case .practice: PracticeDrillView()
        case .mapPoint(let point): MapTabView(focus: point)
        case nil:
            if let session = app.activeNavSession { NavigationScreenView(session: session) }
            else {
                switch app.tab {
                case .home: HomeView()
                case .map: MapTabView()
                case .points: MyPointsView()
                case .more: MoreView()
                }
            }
        }
    }
}

struct WebTabBar: View {
    @Environment(AppState.self) private var app
    var body: some View {
        HStack(spacing: 0) {
            cell(.home, "house.fill", "tab-home")
            cell(.map, "map.fill", "tab-map")
            Button {
                if app.warning { app.startAutoEvacuation() } else { app.stack.append(.start) }
            } label: {
                VStack(spacing: 4) {
                    Image(systemName: "arrow.up").font(.title.bold())
                    goText(W.coral).font(.system(size: 17, weight: .black)).lineLimit(1).minimumScaleFactor(0.8)
                }.frame(width: 98, height: 68).foregroundStyle(W.foam).background(W.navy, in: RoundedRectangle(cornerRadius: 16))
            }.accessibilityIdentifier("tab-gonow")
            cell(.points, "mappin.circle.fill", "tab-points")
            cell(.more, "ellipsis", "tab-more")
        }.padding(.vertical, 6).background(W.paper).overlay(alignment: .top) { Divider() }
    }
    private func cell(_ tab: MainTab, _ icon: String, _ id: String) -> some View {
        let active: MainTab
        if case .mapPoint = app.stack.last { active = .map } else { active = app.tab }
        let selected = active == tab
        return Button { app.select(tab) } label: {
            VStack(spacing: 4) {
                Image(systemName: icon).font(.title3.bold()).frame(width: 54, height: 34)
                    .background(selected ? W.pill : Color.clear, in: Capsule())
                Text(tab.rawValue.capitalized).font(.system(size: 13, weight: selected ? .heavy : .semibold))
            }.frame(maxWidth: .infinity).foregroundStyle(selected ? W.navy : W.soft)
        }.accessibilityIdentifier(id).accessibilityAddTraits(selected ? .isSelected : [])
    }
}
