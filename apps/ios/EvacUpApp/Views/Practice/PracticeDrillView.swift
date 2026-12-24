// Copyright 2026 RidgetopWalker LLC. Licensed under the Apache License, Version 2.0.

import SwiftUI
import EvacUpCore

private let practiceAmberBg = Color(red: 1.0, green: 0.957, blue: 0.839)
private let practiceAmberBorder = Color(red: 0.851, green: 0.608, blue: 0.0)
private let practiceAmberInk = Color(red: 0.478, green: 0.306, blue: 0.0)
private let practiceCardBg = Color(red: 0.961, green: 0.973, blue: 0.984)
private let practiceCardBorder = Color(red: 0.835, green: 0.878, blue: 0.918)
private let practiceSafeBg = Color(red: 0.933, green: 0.973, blue: 0.945)
private let practiceSafeGreen = Color(red: 0.122, green: 0.478, blue: 0.263)

struct PracticeDrillView: View {
    @Environment(AppState.self) private var app
    @State private var stage: PracticeStage = .setup
    @State private var selectedStartID = ""
    @State private var mode: TravelMode = .walk
    @State private var route: ComputedRoute?
    @State private var stepIndex = 0
    @State private var orientationMode: NavOrientationMode = .headingUp
    @State private var followCamera = true
    @State private var requestID = UUID()
    @State private var calculating = false
    @State private var error: String?

    private var areaName: String { app.selectedArea?.name ?? "your area" }

    private var startOptions: [PracticeStartOption] {
        var list: [PracticeStartOption] = []
        if let fix = app.locationService.coarseLocation, app.selectedArea?.contains(fix) == true {
            list.append(PracticeStartOption(id: "current", label: "My current location", coordinates: fix, isCurrentLocation: true))
        }
        for place in (app.selectedArea?.pickablePlaces ?? []) {
            if let coord = place.coordinates {
                list.append(PracticeStartOption(id: place.placeId, label: place.name, coordinates: coord))
            }
        }
        if list.isEmpty {
            let fallback = app.loadedPack?.graph.nodes.first?.coordinates ?? LngLat(lng: -124.05, lat: 46.35)
            list.append(PracticeStartOption(id: "fallback", label: areaName, coordinates: fallback))
        }
        return list
    }

    private var selectedStart: PracticeStartOption {
        startOptions.first(where: { $0.id == selectedStartID }) ?? startOptions[0]
    }

    private var targets: [SafePoint] { app.points.filter { !app.hazardous($0) } }

    private func destinationName(_ r: ComputedRoute?) -> String {
        guard let id = r?.targetSafePointId else { return "high ground" }
        return targets.first(where: { $0.id == id })?.displayName ?? "high ground"
    }

    var body: some View {
        VStack(spacing: 0) {
            if app.currentAlert != nil {
                compactBadge(inlineExit: false)
                headerRow
                VStack(alignment: .leading, spacing: 8) {
                    Text("OFFICIAL ALERT ACTIVE").font(.caption.weight(.black)).foregroundStyle(practiceAmberInk)
                    Text("Practice paused").font(.title2.weight(.black)).foregroundStyle(W.navy)
                    Text("Practice is not available while an official alert is active. Follow official instructions.").foregroundStyle(W.navy)
                }
                .padding(16)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(practiceAmberBg, in: RoundedRectangle(cornerRadius: 16))
                .overlay(RoundedRectangle(cornerRadius: 16).strokeBorder(practiceAmberBorder, lineWidth: 2))
                .padding(16)
                Spacer()
                NavyButton(title: "Back to Home") { app.back() }
                    .padding(16)
            } else {
                switch stage {
                case .setup: setupView
                case .warning: warningView
                case .route: routeView
                case .arrival: arrivalView
                }
            }
        }
        .background(W.paper)
        .onAppear {
            if selectedStartID.isEmpty || !startOptions.contains(where: { $0.id == selectedStartID }) {
                selectedStartID = PracticeDrillLogic.defaultStartID(options: startOptions, areaName: areaName)
            }
        }
    }

    private func compactBadge(inlineExit: Bool) -> some View {
        HStack {
            if !inlineExit { Spacer() }
            Text("PRACTICE — NOT A REAL ALERT")
                .font(.caption2.weight(.black))
                .tracking(0.5)
                .foregroundStyle(practiceAmberInk)
            Spacer()
            if inlineExit {
                Button("Exit") { app.back() }
                    .font(.caption.weight(.heavy))
                    .foregroundStyle(W.navy)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 4)
                    .background(Color.white, in: RoundedRectangle(cornerRadius: 8))
                    .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(W.navy, lineWidth: 1.5))
                    .accessibilityIdentifier("practice-exit")
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 6)
        .background(practiceAmberBg)
        .overlay(Rectangle().frame(height: 1.5).foregroundStyle(practiceAmberBorder), alignment: .bottom)
    }

    private var headerRow: some View {
        HStack {
            Text("Practice")
                .font(.title.weight(.black))
                .foregroundStyle(W.navy)
            Spacer()
            Button("Exit") { app.back() }
                .font(.subheadline.weight(.heavy))
                .foregroundStyle(W.navy)
                .padding(.horizontal, 14)
                .padding(.vertical, 7)
                .background(Color.white, in: RoundedRectangle(cornerRadius: 10))
                .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(W.navy, lineWidth: 2))
                .accessibilityIdentifier("practice-exit")
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 10)
    }

    private var setupView: some View {
        VStack(spacing: 0) {
            compactBadge(inlineExit: false)
            headerRow
            VStack(alignment: .leading, spacing: 14) {
                Text("Try a practice drill. Not a real alert.")
                    .font(.body)
                    .foregroundStyle(W.soft)

                VStack(alignment: .leading, spacing: 8) {
                    Text("START FROM")
                        .font(.caption.weight(.heavy))
                        .foregroundStyle(W.soft)
                    Menu {
                        ForEach(startOptions) { opt in
                            Button {
                                selectedStartID = opt.id
                            } label: {
                                if opt.id == selectedStart.id {
                                    Label(opt.label, systemImage: "checkmark")
                                } else {
                                    Text(opt.label)
                                }
                            }
                        }
                    } label: {
                        HStack {
                            Text(selectedStart.label)
                                .font(.body.weight(.bold))
                                .foregroundStyle(W.navy)
                            Spacer()
                            Image(systemName: "chevron.down")
                                .font(.subheadline.weight(.bold))
                                .foregroundStyle(W.navy)
                        }
                        .padding(.horizontal, 14)
                        .padding(.vertical, 12)
                        .background(Color.white, in: RoundedRectangle(cornerRadius: 10))
                        .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(W.navy, lineWidth: 2))
                    }
                    .accessibilityIdentifier("practice-start-picker")
                }
                .padding(14)
                .background(practiceCardBg, in: RoundedRectangle(cornerRadius: 14))
                .overlay(RoundedRectangle(cornerRadius: 14).strokeBorder(practiceCardBorder, lineWidth: 1))

                VStack(alignment: .leading, spacing: 8) {
                    Text("TRAVEL MODE")
                        .font(.caption.weight(.heavy))
                        .foregroundStyle(W.soft)
                    walkDrivePill(compact: false) { next in mode = next }
                }
                .padding(14)
                .background(practiceCardBg, in: RoundedRectangle(cornerRadius: 14))
                .overlay(RoundedRectangle(cornerRadius: 14).strokeBorder(practiceCardBorder, lineWidth: 1))

                if let error {
                    Text(error).font(.subheadline.weight(.bold)).foregroundStyle(W.alert)
                }
                Spacer()
            }
            .padding(.horizontal, 16)
            .padding(.top, 4)

            NavyButton(title: "Start practice") {
                error = nil
                stage = .warning
            }
            .accessibilityIdentifier("practice-start-button")
            .padding(16)
        }
    }

    private var warningView: some View {
        let modeWord = mode == .drive ? "Drive" : "Walk"
        return VStack(spacing: 0) {
            compactBadge(inlineExit: false)
            headerRow
            ScrollView {
                VStack(alignment: .leading, spacing: 10) {
                    Text("PRACTICE WARNING")
                        .font(.caption.weight(.black))
                        .foregroundStyle(practiceAmberInk)
                    Text("Tsunami Warning")
                        .font(.title.weight(.black))
                        .foregroundStyle(W.navy)
                    Text("This is what a real evacuation alert looks like.")
                        .font(.subheadline)
                        .foregroundStyle(W.soft)
                    VStack(alignment: .leading, spacing: 6) {
                        Text("• Drop, Cover, and Hold On if the ground shakes.")
                        Text("• Move immediately to high ground or inland.")
                        Text("• Stay out of the hazard zone until officials give the all-clear.")
                    }
                    .font(.subheadline)
                    .foregroundStyle(W.navy)
                    .padding(.vertical, 2)
                    Text("Starting from \(selectedStart.label) · \(modeWord)")
                        .font(.footnote.weight(.bold))
                        .foregroundStyle(W.soft)
                }
                .padding(16)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(practiceAmberBg, in: RoundedRectangle(cornerRadius: 16))
                .overlay(RoundedRectangle(cornerRadius: 16).strokeBorder(practiceAmberBorder, lineWidth: 2))
                .padding(.horizontal, 16)
                .padding(.top, 4)

                if let error {
                    Text(error).font(.subheadline.weight(.bold)).foregroundStyle(W.alert).padding(.horizontal, 16)
                }
            }
            NavyButton(title: calculating ? "Finding route…" : "Start evacuation") {
                computePracticeRoute(newMode: mode)
            }
            .disabled(calculating)
            .accessibilityIdentifier("practice-evacuate-button")
            .padding(16)
        }
    }

    @ViewBuilder
    private var routeView: some View {
        if let route {
            let totalSteps = max(1, route.steps.count)
            let safeIdx = max(0, min(stepIndex, totalSteps - 1))
            let step = route.steps.indices.contains(safeIdx) ? route.steps[safeIdx] : nil
            let instruction = step?.instruction ?? "Follow the evacuation route"
            let remDistM = route.steps.dropFirst(safeIdx).reduce(0.0) { $0 + max(0, $1.distanceM) }
            let ratio = route.distanceM > 0 ? min(1, remDistM / route.distanceM) : 0
            let etaMin = max(1, Int(((route.etaSeconds * ratio) / 60).rounded()))
            let modeWord = mode == .drive ? "Drive" : "Walk"
            let markerPos = PracticeDrillLogic.stepPositionAlongRoute(route: route, stepIndex: safeIdx)
            let bearing = PracticeDrillLogic.stepBearingAlongRoute(route: route, stepIndex: safeIdx)
            let isLast = safeIdx >= totalSteps - 1

            VStack(spacing: 0) {
                compactBadge(inlineExit: true)

                // Navy turn banner mirroring real Navigation mode
                VStack(alignment: .leading, spacing: 8) {
                    HStack(spacing: 12) {
                        Image(systemName: step?.symbol ?? "arrow.up")
                            .font(.title3.weight(.bold))
                            .foregroundStyle(.white)
                            .frame(width: 38, height: 38)
                            .background(Color.white.opacity(0.14), in: RoundedRectangle(cornerRadius: 10))
                        VStack(alignment: .leading, spacing: 2) {
                            Text(instruction)
                                .font(.headline.weight(.heavy))
                                .foregroundStyle(.white)
                                .lineLimit(2)
                            Text("Step \(safeIdx + 1) of \(totalSteps) · \(modeWord) \(etaMin) min · \(formatDistance(meters: remDistM, units: app.units)) · To \(destinationName(route))")
                                .font(.caption.weight(.semibold))
                                .foregroundStyle(Color(red: 0.812, green: 0.878, blue: 0.941))
                        }
                        Spacer(minLength: 0)
                    }
                    walkDrivePill(compact: true) { next in
                        if next != mode && !calculating {
                            mode = next
                            computePracticeRoute(newMode: next)
                        }
                    }
                    .frame(width: 164)
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 10)
                .background(W.navy)

                // Full-bleed live offline map with Heading-Up car-perspective camera & North-Up toggle
                ZStack(alignment: .bottomTrailing) {
                    MapLibreMapView(
                        center: markerPos,
                        dangerZoneShown: false,
                        zoomLevel: 16.5,
                        zones: app.loadedPack?.zones,
                        officialPoints: app.loadedPack?.safePoints ?? [],
                        customPoints: app.mapCustomPoints,
                        routeCoordinates: route.coordinates,
                        practiceMarker: markerPos,
                        packDirectoryURL: app.loadedPack?.directoryURL,
                        navCamera: NavMapCameraConfig(
                            orientationMode: orientationMode,
                            follow: followCamera,
                            bearingDeg: bearing,
                            onUserPan: { followCamera = false }
                        )
                    )
                    VStack(alignment: .trailing, spacing: 8) {
                        if !followCamera {
                            Button("Re-center") { followCamera = true }
                                .font(.caption.weight(.heavy))
                                .foregroundStyle(W.navy)
                                .padding(.horizontal, 14)
                                .padding(.vertical, 9)
                                .background(Color.white.opacity(0.96), in: Capsule())
                                .overlay(Capsule().strokeBorder(W.navy, lineWidth: 2))
                                .accessibilityIdentifier("practice-recenter")
                        }
                        Button(orientationMode == .headingUp ? "Heading up" : "North up") {
                            orientationMode = orientationMode == .headingUp ? .northUp : .headingUp
                            followCamera = true
                        }
                        .font(.caption.weight(.heavy))
                        .foregroundStyle(W.navy)
                        .padding(.horizontal, 14)
                        .padding(.vertical, 9)
                        .background(Color.white.opacity(0.96), in: Capsule())
                        .overlay(Capsule().strokeBorder(W.navy, lineWidth: 2))
                        .accessibilityIdentifier("practice-orientation-toggle")
                    }
                    .padding(12)
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)

                // Bottom step control bar: Previous | Next turn | Finish
                HStack(spacing: 8) {
                    Button {
                        if safeIdx > 0 {
                            stepIndex = PracticeDrillLogic.previousStep(stepIndex: safeIdx)
                            followCamera = true
                        }
                    } label: {
                        Text("Previous")
                            .font(.subheadline.weight(.heavy))
                            .foregroundStyle(W.navy)
                            .frame(maxWidth: .infinity)
                            .frame(height: 50)
                            .background(Color.white, in: RoundedRectangle(cornerRadius: 12))
                            .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(W.navy, lineWidth: 2))
                    }
                    .disabled(safeIdx == 0)
                    .opacity(safeIdx == 0 ? 0.45 : 1)
                    .frame(width: 96)
                    .accessibilityIdentifier("practice-prev-button")

                    Button {
                        let next = PracticeDrillLogic.advanceStep(stepIndex: safeIdx, totalSteps: totalSteps)
                        stepIndex = next.1
                        stage = next.0
                        followCamera = true
                    } label: {
                        Text(isLast ? "Finish" : "Next turn")
                            .font(.headline.weight(.heavy))
                            .foregroundStyle(Color.white)
                            .frame(maxWidth: .infinity)
                            .frame(height: 50)
                            .background(W.navy, in: RoundedRectangle(cornerRadius: 12))
                    }
                    .frame(maxWidth: .infinity)
                    .accessibilityIdentifier("practice-next-button")

                    Button {
                        stage = .arrival
                    } label: {
                        Text("Finish")
                            .font(.subheadline.weight(.heavy))
                            .foregroundStyle(W.navy)
                            .frame(maxWidth: .infinity)
                            .frame(height: 50)
                            .background(Color.white, in: RoundedRectangle(cornerRadius: 12))
                            .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(W.navy, lineWidth: 2))
                    }
                    .frame(width: 82)
                    .accessibilityIdentifier("practice-finish-button")
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 10)
                .background(Color.white)
                .overlay(Rectangle().frame(height: 1).foregroundStyle(Color(red: 0.843, green: 0.882, blue: 0.918)), alignment: .top)
            }
        } else {
            setupView
        }
    }

    private var arrivalView: some View {
        let modeWord = mode == .drive ? "Drive" : "Walk"
        let distText = route.map { formatDistance(meters: $0.distanceM, units: app.units) } ?? ""
        let mins = route.map { max(1, Int(($0.etaSeconds / 60).rounded())) } ?? 1
        return VStack(spacing: 0) {
            compactBadge(inlineExit: false)
            headerRow
            VStack(alignment: .leading, spacing: 8) {
                Text("ARRIVED SAFE")
                    .font(.caption.weight(.black))
                    .foregroundStyle(practiceSafeGreen)
                Text("You reached high ground")
                    .font(.title.weight(.black))
                    .foregroundStyle(W.navy)
                Text(destinationName(route))
                    .font(.title3.weight(.heavy))
                    .foregroundStyle(practiceSafeGreen)
                Text("\(modeWord) · \(distText) · \(mins) min")
                    .font(.subheadline.weight(.bold))
                    .foregroundStyle(W.soft)
                Text("In a real emergency, stay on high ground until officials give the all-clear.")
                    .font(.subheadline)
                    .foregroundStyle(W.navy)
                    .padding(.top, 4)
            }
            .padding(18)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(practiceSafeBg, in: RoundedRectangle(cornerRadius: 16))
            .overlay(RoundedRectangle(cornerRadius: 16).strokeBorder(practiceSafeGreen, lineWidth: 2))
            .padding(.horizontal, 16)
            .padding(.top, 6)

            Spacer()

            HStack(spacing: 10) {
                OutlineNavyButton(title: "Practice again") {
                    route = nil
                    stepIndex = 0
                    mode = .walk
                    orientationMode = .headingUp
                    followCamera = true
                    error = nil
                    selectedStartID = PracticeDrillLogic.defaultStartID(options: startOptions, areaName: areaName)
                    stage = .setup
                }
                .accessibilityIdentifier("practice-again-button")

                NavyButton(title: "Done") { app.back() }
                    .accessibilityIdentifier("practice-done-button")
            }
            .padding(16)
        }
    }

    private func walkDrivePill(compact: Bool, onSelect: @escaping (TravelMode) -> Void) -> some View {
        HStack(spacing: 4) {
            ForEach([TravelMode.walk, TravelMode.drive], id: \.self) { option in
                let selected = mode == option
                let label = option == .walk ? "Walk" : "Drive"
                Button {
                    onSelect(option)
                } label: {
                    Text(label)
                        .font(compact ? .caption.weight(.heavy) : .subheadline.weight(.heavy))
                        .foregroundStyle(selected ? (compact ? W.navy : Color.white) : (compact ? Color(red: 0.859, green: 0.910, blue: 0.961) : W.navy))
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, compact ? 6 : 10)
                        .background(selected ? (compact ? Color.white : W.navy) : Color.clear, in: Capsule())
                }
                .buttonStyle(.plain)
            }
        }
        .padding(compact ? 3 : 4)
        .background(compact ? Color.white.opacity(0.16) : Color(red: 0.890, green: 0.922, blue: 0.953), in: Capsule())
    }

    private func computePracticeRoute(newMode: TravelMode) {
        guard let pack = app.loadedPack else {
            error = "Download an area pack before running Practice."
            return
        }
        let startCoord = selectedStart.coordinates
        let safePoints = targets
        let id = UUID()
        requestID = id
        calculating = true
        error = nil
        Task.detached(priority: .userInitiated) {
            let hazard = pack.zones.zones.first { $0.hazard == .tsunami && $0.outsideHazard != true }?.geometry
            let result: RouteResult
            if let router = try? EvacuationRouter(graph: pack.graph, safePoints: safePoints, options: RouterOptions(hazardZone: hazard)) {
                result = router.route(RouteRequest(start: startCoord, mode: newMode))
            } else {
                result = .unreachable(snapDistanceM: nil)
            }
            await MainActor.run {
                guard requestID == id else { return }
                calculating = false
                switch result {
                case .ok(let computed):
                    route = computed
                    stepIndex = 0
                    orientationMode = .headingUp
                    followCamera = true
                    stage = .route
                case .unreachable:
                    error = "No practice route was found from \(selectedStart.label). Try another starting spot."
                }
            }
        }
    }
}
