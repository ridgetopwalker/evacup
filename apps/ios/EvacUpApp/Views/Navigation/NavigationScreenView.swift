import SwiftUI
import EvacUpCore

private let guide = "Directions are a guide only. Roads, bridges and paths may be blocked or damaged. Watch where you go, and follow official instructions and road closures."

extension RouteStep {
    var symbol: String {
        switch maneuver {
        case .turnLeft: return "arrow.turn.up.left"
        case .turnRight: return "arrow.turn.up.right"
        case .uTurn: return "arrow.uturn.down"
        case .arrive: return "flag.fill"
        default: return "arrow.up"
        }
    }
}

extension ActiveNavigationSession {
    func summary(_ units: DistanceUnits) -> String {
        let minutes = max(1, Int(((snapshot?.timeRemainingSeconds ?? route.etaSeconds) / 60).rounded()))
        let distance = formatDistance(meters: snapshot?.distanceRemainingM ?? route.distanceM, units: units)
        return (mode == .walk ? "Walk" : "Drive") + " \(minutes) min · " + distance
    }
}

struct NavigationScreenView: View {
    @Environment(AppState.self) private var app
    let session: ActiveNavigationSession
    @State private var orientationMode: NavOrientationMode = .headingUp
    @State private var followCamera = true
    @State private var lastResolvedBearing: Double = 0
    // A reroute replaces the entire step array, so derive the slice on each update.
    private var remaining: ArraySlice<RouteStep> { session.route.steps.dropFirst(max(0, session.snapshot?.stepIndex ?? 0)) }
    var body: some View {
        VStack(spacing: 0) {
            maneuver
            let arrived = session.snapshot?.arrived == true
            let showRerouting = !arrived && (app.rerouteStatus == .rerouting || (session.snapshot?.offRoute == true && app.rerouteStatus == .idle))
            let showRerouteFailed = !arrived && app.rerouteStatus == .failed
            if showRerouting || showRerouteFailed {
                HStack(spacing: 10) {
                    Text(showRerouting ? "Rerouting…" : "Off route — couldn't recalculate yet.")
                        .font(.subheadline.bold())
                        .foregroundStyle(W.navy)
                    Spacer()
                    if showRerouteFailed {
                        OutlineNavyButton(title: "Reroute") {
                            if let fix = app.locationService.liveFix {
                                app.triggerReroute(from: fix, manual: true)
                            }
                        }
                        .frame(width: 112)
                        .accessibilityIdentifier("nav-reroute-button")
                    }
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 8)
                .frame(maxWidth: .infinity)
                .background(W.zone)
            }
            if let toast = app.navToast, !toast.isEmpty, !showRerouting, !showRerouteFailed {
                Text(toast)
                    .font(.subheadline.bold())
                    .foregroundStyle(W.paper)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 8)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(W.points)
            }
            HStack(spacing: 0) {
                segment(false, "Map", "map.fill", "nav-seg-map")
                segment(true, "Directions", "list.bullet", "nav-seg-directions")
            }.padding(4).background(W.pill, in: Capsule()).padding(10)
            if app.directionsList { directions }
            else {
                let currentPos = session.snapshot?.snappedPosition ?? app.origin ?? session.route.coordinates.first
                let resolvedBearing = NavCameraMath.resolveNavigationBearing(
                    gpsCourseDeg: app.locationService.liveCourseDeg,
                    speedMps: app.locationService.liveSpeedMps,
                    previousPosition: app.previousFixPosition,
                    currentPosition: currentPos,
                    routeCoordinates: session.route.coordinates,
                    fallbackBearingDeg: lastResolvedBearing
                ) ?? lastResolvedBearing
                MapTabView(
                    session: session,
                    navCamera: NavMapCameraConfig(
                        orientationMode: orientationMode,
                        follow: followCamera,
                        bearingDeg: resolvedBearing,
                        onUserPan: { followCamera = false }
                    ),
                    onToggleOrientation: {
                        orientationMode = (orientationMode == .headingUp) ? .northUp : .headingUp
                        followCamera = true
                    },
                    onRecenter: {
                        followCamera = true
                    }
                )
                .onChange(of: resolvedBearing) { _, next in
                    if next.isFinite { lastResolvedBearing = next }
                }
                .frame(maxHeight: .infinity)
            }
            if !app.directionsList && !app.guideDismissed {
                VStack(spacing: 12) {
                    Text(guide).font(.body.bold())
                    OutlineNavyButton(title: "Got it") { app.guideDismissed = true }
                        .accessibilityIdentifier("nav-got-it")
                }.card().padding(10)
            } else {
                HStack {
                    OutlineNavyButton(title: "Details") { app.stack.append(.navDetails) }
                        .accessibilityIdentifier("nav-details-button")
                    NavyButton(title: "I've arrived", fill: W.points) { app.arrive() }
                        .accessibilityIdentifier("nav-arrived-button")
                }.padding(12)
            }
        }
    }
    private var maneuver: some View {
        HStack(spacing: 18) {
            if session.snapshot?.arrived == true {
                Label("You've arrived", systemImage: "flag.fill").font(.title.bold()).foregroundStyle(W.zone)
            } else if let step = remaining.first {
                Image(systemName: step.symbol).font(.system(size: 46, weight: .heavy))
                VStack(alignment: .leading) {
                    let distance = session.snapshot?.distanceToNextManeuverM ?? step.distanceM
                    if distance > 0 {
                        Text(formatDistance(meters: distance, units: app.units)).font(.system(size: 38, weight: .black)).foregroundStyle(W.zone)
                    }
                    Text(step.instruction).font(.title2.bold())
                }
            } else { Text("To \(session.destinationName)").font(.title.bold()) }
        }.padding().frame(maxWidth: .infinity, alignment: .leading).foregroundStyle(W.paper).background(W.navy)
    }
    private func segment(_ list: Bool, _ title: String, _ icon: String, _ id: String) -> some View {
        let selected = app.directionsList == list
        return Button { app.directionsList = list } label: {
            Label(title, systemImage: icon).font(.headline).frame(maxWidth: .infinity, minHeight: 44)
                .foregroundStyle(selected ? W.paper : W.navy).background(selected ? W.navy : Color.clear, in: Capsule())
        }.accessibilityIdentifier(id).accessibilityAddTraits(selected ? .isSelected : [])
    }
    private var directions: some View {
        Page {
            HStack {
                VStack(alignment: .leading) {
                    Text("To \(session.destinationName)").font(.title3.bold())
                    Text(session.summary(app.units))
                }
                Spacer()
                OutlineNavyButton(title: "Change") { app.stack.append(.chooseDest) }
                    .frame(width: 110).accessibilityIdentifier("nav-change-dest")
            }
            Text("NEXT STEPS").kicker()
            ForEach(remaining.indices, id: \.self) { index in
                let step = session.route.steps[index]
                HStack {
                    Image(systemName: step.symbol).font(.title2.bold()).frame(width: 36)
                    Text(step.instruction).font(.headline)
                    Spacer()
                    Text(formatDistance(meters: step.distanceM, units: app.units)).bold()
                }.padding(.vertical, 10)
                Divider()
            }
        }
    }
}

struct NavDetailsView: View {
    @Environment(AppState.self) private var app
    @State private var stopping = false
    var body: some View {
        Page {
            BackHeader(title: "Details", id: "details-back")
            if let session = app.activeNavSession {
                Text("DESTINATION").kicker()
                Text("To \(session.destinationName)").font(.title.bold())
                Text(session.summary(app.units)).font(.headline)
            }
            OutlineNavyButton(title: "Change destination") { app.stack.append(.chooseDest) }
                .accessibilityIdentifier("details-change-dest")
            Divider()
            ExpandableRow(title: "If you drive") {
                Text("Walk or run if you can. Roads may be jammed or damaged after a strong earthquake.")
                Text("If you're driving, mount your phone or have a passenger use it.")
            }
            link("Layers", .layers, "details-layers")
            link("Distance units", .settings, "details-units")
            Text(guide)
            OutlineNavyButton(title: "Stop directions") { stopping = true }.accessibilityIdentifier("details-stop-button")
        }.disabled(stopping).overlay {
            if stopping { StopDirectionsDialog { stopping = false } }
        }
    }
    private func link(_ label: String, _ screen: Screen, _ id: String) -> some View {
        Button { app.stack.append(screen) } label: {
            HStack { Text(label); Spacer(); Image(systemName: "chevron.right") }.font(.title3.bold()).card()
        }.accessibilityIdentifier(id)
    }
}

struct StopDirectionsDialog: View {
    @Environment(AppState.self) private var app
    let keep: () -> Void
    var body: some View {
        ModalCard {
            Text("Stop directions?").font(.title2.bold())
            Text(app.currentAlert == nil ? "You'll stop getting directions. Your map and points stay on this device." :
                    "An official alert is still active. You'll stop getting directions. Follow official instructions.")
            NavyButton(title: "Keep directions", action: keep).accessibilityIdentifier("stop-dialog-keep")
            OutlineNavyButton(title: "Stop") { app.endNavigation() }.accessibilityIdentifier("stop-dialog-stop")
        }
    }
}
