import SwiftUI
import EvacUpCore

struct GoNowStartView: View {
    @Environment(AppState.self) private var app
    @State private var pending: SafePoint?
    var body: some View {
        let target = app.target
        VStack(spacing: 0) {
            ScrollView {
                VStack(alignment: .leading, spacing: 8) {
                    BackHeader(title: "Strong earthquake?", light: true, id: "gonow-back")
                    Text(app.currentAlert?.info.first?.event.uppercased() ?? (app.stale ? "ALERT STATUS UNKNOWN" : "NO OFFICIAL ALERT"))
                        .kicker().foregroundStyle(W.zone)
                    goText(W.red).font(.system(size: 56, weight: .black))
                    Text("If the shaking was strong or lasted a long time, go to high ground or inland now. Follow official instructions.")
                        .font(.title3.bold())
                    Text(app.currentAlert?.info.first?.headline ?? (app.currentAlert != nil ? "Follow official instructions." :
                        (app.stale ? "Can't check for official alerts right now. If you felt a strong earthquake, go now. Follow official instructions." :
                            "No official alert has been issued."))).font(.subheadline).card(W.navy)
                    VStack(alignment: .leading, spacing: 4) {
                        HStack(spacing: 12) {
                            VStack(alignment: .leading, spacing: 4) {
                                Text("GOING TO").kicker()
                                if let point = target {
                                    Text(point.displayName).font(.title2.bold())
                                } else { Text("Choose a destination or download maps for your area.") }
                            }.frame(maxWidth: .infinity, alignment: .leading)
                            Button { app.stack.append(.chooseDest) } label: {
                                Text("Change").font(.headline).fixedSize().padding(12).overlay(RoundedRectangle(cornerRadius: 12).stroke(lineWidth: 2))
                            }.accessibilityIdentifier("gonow-change-dest")
                        }
                        if let point = target {
                            let kind = point.kind == .custom ? "My point · Not official" :
                                (point.id == app.nearest?.id ? "Nearest assembly area" : "Assembly area")
                            let distance = app.distance(point)
                            Text(distance.isEmpty ? kind : kind + " · " + distance + ", straight line").font(.subheadline)
                            if !app.hasLocalFix { Text("Starting from \(app.areaName). Your location is unavailable in this area.").font(.subheadline) }
                            if app.hazardous(point) { Text("In the hazard zone").pill(W.zone) }
                        }
                    }.card(W.navy)
                    PeopleRow()
                }.padding(.horizontal, 16).padding(.vertical, 8)
            }
            GoNowBigButton {
                if let target { pending = target }
                else { app.go(to: nil) }
            }.padding(.horizontal, 16).padding(.vertical, 8)
        }.foregroundStyle(W.foam).background(W.navy)
            .destinationChecks($pending) { app.go(to: $0) }
            .onChange(of: app.alertID) { pending = nil }
    }
}

struct ChangeDestinationView: View {
    @Environment(AppState.self) private var app
    @State private var pending: SafePoint?
    var body: some View {
        let points = app.points
        let nearest = app.nearest?.id
        let current = app.destination?.id ?? nearest
        Page {
            BackHeader(title: "Change destination")
            Text("Nearest first. Distances are straight line, not walking distance.")
            if points.isEmpty { Text("No evacuation points are available. Download maps for your area first.") }
            ForEach(points, id: \.id) { point in
                Button { pending = point } label: {
                    VStack(alignment: .leading, spacing: 8) {
                        Text(point.displayName).font(.title3.bold())
                        Text(app.distance(point))
                        if point.kind == .custom { Text("My point · Not official") }
                        if point.id == current { Text("Current destination").pill() }
                        if point.id == nearest && point.kind != .custom { Text("Nearest assembly area").pill(W.safe) }
                        if app.hazardous(point) { Text("In the hazard zone").pill(W.zone) }
                    }.card(border: point.id == current ? W.navy : W.line)
                }
            }
        }.destinationChecks($pending) { point in
            if app.showingNavigation { app.go(to: point) }
            else { app.destination = point; app.back() }
        }
    }
}

extension View {
    func destinationChecks(_ pending: Binding<SafePoint?>, accept: @escaping (SafePoint) -> Void) -> some View {
        modifier(DestinationChecks(pending: pending, accept: accept))
    }
}

private struct DestinationChecks: ViewModifier {
    @Environment(AppState.self) private var app
    @Binding var pending: SafePoint?
    let accept: (SafePoint) -> Void
    func body(content: Content) -> some View {
        content.disabled(pending != nil).overlay {
            if let point = pending {
                let hazard = app.hazardous(point)
                let confirm = { pending = nil; accept(point) }
                let cancel = { pending = nil }
                if hazard {
                    HazardConfirmDialog(name: point.displayName, cancel: cancel, confirm: confirm)
                } else if point.kind == .custom || point.id != app.nearest?.id {
                    RiskCheckDialog(point: point, cancel: cancel, confirm: confirm)
                } else { Color.clear.onAppear(perform: confirm) }
            }
        }
    }
}

struct ModalCard<Content: View>: View {
    @ViewBuilder let content: () -> Content
    var body: some View {
        ZStack {
            W.shadow.opacity(0.55).ignoresSafeArea()
            ViewThatFits(in: .vertical) {
                VStack(alignment: .leading, spacing: 14) { content() }.card()
                ScrollView { VStack(alignment: .leading, spacing: 14) { content() }.card() }
            }.padding(20).foregroundStyle(W.navy).accessibilityAddTraits(.isModal)
        }
    }
}

struct HazardConfirmDialog: View {
    let name: String
    let cancel: () -> Void
    let confirm: () -> Void
    var body: some View {
        ModalCard {
            Text("Go to a point in the hazard zone?").font(.title2.bold())
            Text("On this app's map, \(name) is in the tsunami hazard zone. The map and data may be outdated. Pick a point outside the zone if you can. Follow official instructions.")
            OutlineNavyButton(title: "Pick another", action: cancel)
            NavyButton(title: "Go there anyway", action: confirm)
        }
    }
}

struct RiskCheckDialog: View {
    let point: SafePoint
    let cancel: () -> Void
    let confirm: () -> Void
    @State private var step = 1
    private var count: Int { point.kind == .custom ? 2 : 1 }
    var body: some View {
        let name = point.displayName
        ModalCard {
            Text("Check \(step) of \(count)").kicker()
            if step == 2 {
                Text("Do you know this area?").font(.title2.bold())
                Text("Only choose \(name) if you know the area or have current local information, such as from officials. EvacUp's map and data may be outdated. Follow official instructions.")
            } else if point.kind == .custom {
                Text("\(name) is a point you added").font(.title2.bold())
                Text("EvacUp didn't make this point and can't tell you if it's a good place to go. The map and data may be outdated. Follow official instructions.")
            } else {
                Text("\(name) isn't the nearest assembly area").font(.title2.bold())
                Text("It may take longer to reach. The map and data may be outdated. Follow official instructions.")
            }
            OutlineNavyButton(title: "Pick another", action: cancel)
            NavyButton(title: step == 2 ? "I know the area" : (step == count ? "Go there" : "Continue")) {
                if step == count { confirm() } else { step += 1 }
            }
        }
    }
}
