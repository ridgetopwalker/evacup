import SwiftUI
import EvacUpCore

struct HomeView: View {
    @Environment(AppState.self) private var app
    var body: some View {
        if app.warning && app.arrival == nil {
            Page {
                BrandHeader(light: true)
                Button { app.stack.append(.alertDetail) } label: {
                    VStack(alignment: .leading) {
                        Text("OFFICIAL TSUNAMI WARNING").kicker().foregroundStyle(W.zone)
                        goText(W.red).font(.system(size: 64, weight: .black))
                        Text("With family and friends · \(app.areaName)").font(.title3.bold())
                        Text(app.prefs.areaChosenByUser ? "Area chosen by you" : "Area from your location")
                    }.multilineTextAlignment(.leading)
                }
                Text("EvacUp guidance").kicker()
                PeopleRow()
            }.safeAreaInset(edge: .bottom) {
                GoNowBigButton { app.startAutoEvacuation() }.padding(.horizontal, 16).padding(.bottom, 12).background(W.navy)
            }.foregroundStyle(W.foam).background(W.navy)
        } else {
            Page {
                BrandHeader()
                if let arrival = app.arrival { ArrivalBlock(record: arrival) }
                else { StatusBlock() }
                OfficialAlertBanner()
                if app.selectedArea != nil { AreaRow() }
                else {
                    NavyButton(title: "Choose your area") { app.stack.append(.areaPicker) }
                        .accessibilityIdentifier("home-change-area")
            Spacer()
                }
                if app.arrival == nil { DownloadRow(id: "home-download-maps") }
                WebRow(title: "My evacuation points", icon: "mappin.circle.fill", tone: W.points, id: "home-points") {
                    app.select(.points)
                }
                if !app.warning {
                    WebRow(title: "Practice", icon: "water.waves", tone: W.source, id: "home-practice") {
                        app.stack.append(.practice)
                    }
                }
            }
        }
    }
}

struct StatusBlock: View {
    @Environment(AppState.self) private var app
    var body: some View {
        Button { app.stack.append(.alertDetail) } label: {
            VStack(alignment: .leading, spacing: 10) {
                if app.currentAlert == nil && app.stale {
                    Text("Alert status unknown").font(.system(size: 34, weight: .heavy))
                    Text("Can't check for official alerts right now. If you felt a strong earthquake, go now. Follow official instructions.")
                } else {
                    HStack(alignment: .top, spacing: 12) {
                        if app.currentAlert == nil {
                            Image(systemName: "checkmark").font(.title2.bold()).foregroundStyle(W.hill)
                                .frame(width: 40, height: 40).background(W.safe, in: Circle())
                        }
                        VStack(alignment: .leading, spacing: 8) {
                            if app.currentAlert == nil {
                                Text("No active official alert").font(.system(size: 34, weight: .heavy))
                            }
                            Text(shakingNote).font(.system(size: 18)).foregroundStyle(W.soft)
                        }
                    }
                }
            }.multilineTextAlignment(.leading)
        }
    }
}

struct ArrivalBlock: View {
    let record: ArrivalRecord
    @Environment(AppState.self) private var app
    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("You've arrived at \(record.pointName).").font(.system(size: 30, weight: .heavy))
            if record.inHazardZone { Text("This point is in the hazard zone. Go higher or farther inland if you can.").bold() }
            if app.currentAlert != nil { Text("The official alert is still active. More waves can come for hours.") }
            Text("Stay on high ground until officials say it is safe. Follow official instructions.")
            if app.currentAlert == nil {
                Button("Dismiss") { app.clearArrival() }.buttonStyle(.bordered)
            }
        }.card(record.inHazardZone ? W.alert : W.safe)
        .task(id: record) {
            // Also expire the card if Home stays open for the full six hours.
            guard let expiry = record.expiresAt else { return }
            try? await Task.sleep(for: .seconds(max(0, expiry.timeIntervalSinceNow)))
            if !Task.isCancelled && app.prefs.arrival == record && Date() >= expiry {
                app.clearArrival()
            }
        }
    }
}

struct AreaRow: View {
    @Environment(AppState.self) private var app
    private var zone: String {
        // A town centroid is not evidence of the user's hazard status.
        guard let fix = app.locationService.coarseLocation, app.selectedArea?.contains(fix) == true else { return "Zone status unknown" }
        switch app.currentZoneStatus {
        case .inside: return "Inside a tsunami hazard zone"
        case .near: return "Near a tsunami hazard zone"
        case .outside: return "Outside mapped tsunami hazard zones"
        case .unknown: return "Zone status unknown"
        }
    }
    var body: some View {
        WebRow(title: app.areaName, sub: zone + "\n" + app.areaSource, icon: "location.fill", tone: W.zone, id: "home-area-row") {
            app.select(.map)
        }
        HStack {
            if app.prefs.areaChosenByUser {
                Button("Use my location") { Task { await app.useLocation() } }
            }
            Button { app.stack.append(.areaPicker) } label: { Text("Change area").underline() }
                .accessibilityIdentifier("home-change-area")
        }.font(.headline)
    }
}
