// Copyright 2026 RidgetopWalker LLC. Licensed under the Apache License, Version 2.0.
//
// SwiftUI wrapper around MapLibre Native iOS (MLNMapView).
//
// The style controls overlay order. Point annotations provide tappable callouts.

import SwiftUI
import CoreLocation
import MapLibre
import EvacUpCore

struct NavMapCameraConfig {
    let orientationMode: NavOrientationMode
    let follow: Bool
    let bearingDeg: Double
    let onUserPan: () -> Void
}

struct MapLibreMapView: UIViewRepresentable {
    let center: LngLat
    let dangerZoneShown: Bool
    let locateRequest: Int
    let locateTarget: LngLat?
    let northRequest: Int
    /// Bumped to force the camera back onto the center value, even when it equals the last value
    /// the map was asked to show. Used when custom-point adjusting starts (see MapTabView).
    let recenterRequest: Int
    let zoomLevel: Double
    let zones: ZoneSet?
    let officialPoints: [SafePoint]
    let customPoints: [CustomEvacPoint]
    let routeCoordinates: [LngLat]?
    let practiceMarker: LngLat?
    let packDirectoryURL: URL?
    let onLongPress: ((LngLat) -> Void)?
    let onPointTap: ((SafePoint) -> Void)?
    let onCenterChanged: ((LngLat) -> Void)?
    let navCamera: NavMapCameraConfig?

    init(
        center: LngLat,
        dangerZoneShown: Bool = false,
        locateRequest: Int = 0,
        locateTarget: LngLat? = nil,
        northRequest: Int = 0,
        recenterRequest: Int = 0,
        zoomLevel: Double = 13.5,
        zones: ZoneSet? = nil,
        officialPoints: [SafePoint] = [],
        customPoints: [CustomEvacPoint] = [],
        routeCoordinates: [LngLat]? = nil,
        practiceMarker: LngLat? = nil,
        packDirectoryURL: URL? = nil,
        basemapPMTilesURL: URL? = nil,
        onLongPress: ((LngLat) -> Void)? = nil,
        onPointTap: ((SafePoint) -> Void)? = nil,
        onCenterChanged: ((LngLat) -> Void)? = nil,
        navCamera: NavMapCameraConfig? = nil
    ) {
        self.center = center
        self.dangerZoneShown = dangerZoneShown
        self.locateRequest = locateRequest
        self.locateTarget = locateTarget
        self.northRequest = northRequest
        self.recenterRequest = recenterRequest
        self.zoomLevel = zoomLevel
        self.zones = zones
        self.officialPoints = officialPoints
        self.customPoints = customPoints
        self.routeCoordinates = routeCoordinates
        self.practiceMarker = practiceMarker
        self.packDirectoryURL = packDirectoryURL ?? basemapPMTilesURL?.deletingLastPathComponent()
        self.onLongPress = onLongPress
        self.onPointTap = onPointTap
        self.onCenterChanged = onCenterChanged
        self.navCamera = navCamera
    }

    func makeCoordinator() -> Coordinator {
        Coordinator(onLongPress: onLongPress, onCenterChanged: onCenterChanged)
    }

    func makeUIView(context: Context) -> MLNMapView {
        let styleURL = context.coordinator.prepareStyle(for: self)
        let mapView = MLNMapView(frame: .zero, styleURL: styleURL)
        mapView.logoView.isHidden = true
        mapView.attributionButton.isHidden = true
        mapView.delegate = context.coordinator
        mapView.compassView.isHidden = true
        context.coordinator.lastCenter = center
        mapView.showsUserLocation = true
        mapView.setCenter(
            CLLocationCoordinate2D(latitude: center.lat, longitude: center.lng),
            zoomLevel: zoomLevel,
            animated: false
        )

        if onLongPress != nil {
            let press = UILongPressGestureRecognizer(
                target: context.coordinator,
                action: #selector(Coordinator.handleLongPress(_:))
            )
            press.minimumPressDuration = 0.55
            mapView.addGestureRecognizer(press)
        }
        return mapView
    }

    func updateUIView(_ mapView: MLNMapView, context: Context) {
        context.coordinator.onLongPress = onLongPress
        context.coordinator.onCenterChanged = onCenterChanged

        let coordinator = context.coordinator
        coordinator.onPointTap = onPointTap
        coordinator.onUserPan = navCamera?.onUserPan
        if let navCam = navCamera {
            coordinator.wasNavigating = true
            let heightPt = Double(mapView.bounds.height > 0 ? mapView.bounds.height : 560)
            let topPad = CGFloat(NavCameraMath.carTopPaddingPt(mapHeightPt: heightPt, mode: navCam.orientationMode))
            if mapView.contentInset.top != topPad {
                mapView.setContentInset(UIEdgeInsets(top: topPad, left: 0, bottom: 0, right: 0), animated: true)
            }
            if navCam.follow {
                let targetCoord = CLLocationCoordinate2D(latitude: center.lat, longitude: center.lng)
                let cam = if navCam.orientationMode == .headingUp {
                    MLNMapCamera(
                        lookingAtCenter: targetCoord,
                        acrossDistance: NavCameraMath.headingUpAcrossDistanceM,
                        pitch: CGFloat(NavCameraMath.headingUpPitchDeg),
                        heading: NavCameraMath.normalizeBearing(navCam.bearingDeg)
                    )
                } else {
                    MLNMapCamera(
                        lookingAtCenter: targetCoord,
                        acrossDistance: NavCameraMath.northUpAcrossDistanceM,
                        pitch: 0,
                        heading: 0
                    )
                }
                coordinator.lastCenter = center
                mapView.setCamera(cam, withDuration: 0.35, animationTimingFunction: nil)
            }
        } else {
            if coordinator.wasNavigating {
                coordinator.wasNavigating = false
                mapView.setContentInset(.zero, animated: true)
                let flat = MLNMapCamera(
                    lookingAtCenter: mapView.centerCoordinate,
                    acrossDistance: NavCameraMath.northUpAcrossDistanceM,
                    pitch: 0,
                    heading: 0
                )
                mapView.setCamera(flat, withDuration: 0.25, animationTimingFunction: nil)
            }
            // Only move the camera for a new fix or an explicit request. Other UI
            // changes (including visibility) must leave the user's pan and zoom alone.
            let locating = coordinator.locateRequest != locateRequest
            if coordinator.lastCenter != center || locating {
                let target = locating ? (locateTarget ?? center) : center
                coordinator.lastCenter = center
                coordinator.locateRequest = locateRequest
                mapView.setCenter(CLLocationCoordinate2D(latitude: target.lat, longitude: target.lng),
                                  zoomLevel: mapView.zoomLevel, animated: true)
            }
            // Custom-point adjusting: the crosshair sits at the middle of the map, so the map must
            // be centred on the pressed spot. The center value alone is not enough, because
            // lastCenter only remembers the last requested centre, not where the user has since panned.
            if coordinator.recenterRequest != recenterRequest {
                coordinator.recenterRequest = recenterRequest
                coordinator.lastCenter = center
                mapView.setCenter(CLLocationCoordinate2D(latitude: center.lat, longitude: center.lng),
                                  zoomLevel: mapView.zoomLevel, animated: true)
            }
            if coordinator.northRequest != northRequest {
                coordinator.northRequest = northRequest
                mapView.setDirection(0, animated: true)
            }
        }
        if coordinator.needsReload(for: self) {
            mapView.styleURL = coordinator.prepareStyle(for: self)
        } else {
            coordinator.updateOverlays(self, style: mapView.style)
        }
        guard coordinator.pointsChanged(in: self) else { return }
        coordinator.pointLookup.removeAll()
        if let existing = mapView.annotations {
            mapView.removeAnnotations(existing)
        }

        // Official evacuation points.
        for pt in officialPoints {
            let ann = MLNPointAnnotation()
            ann.coordinate = CLLocationCoordinate2D(latitude: pt.coordinates.lat, longitude: pt.coordinates.lng)
            coordinator.pointLookup[ObjectIdentifier(ann)] = pt
            ann.title = pt.displayName
            ann.subtitle = "Official Evacuation Point"
            mapView.addAnnotation(ann)
        }

        // Custom evacuation points.
        for pt in customPoints {
            let ann = MLNPointAnnotation()
            ann.coordinate = CLLocationCoordinate2D(latitude: pt.coordinates.lat, longitude: pt.coordinates.lng)
            coordinator.pointLookup[ObjectIdentifier(ann)] = pt.asSafePoint()
            ann.title = pt.name
            ann.subtitle = pt.inHazardZone ? "Custom Point (Inside Hazard Zone)" : "Custom Safe Point"
            mapView.addAnnotation(ann)
        }

        // Practice drill moving marker (in-memory only, never fakes device GPS).
        if let marker = practiceMarker {
            let ann = MLNPointAnnotation()
            ann.coordinate = CLLocationCoordinate2D(latitude: marker.lat, longitude: marker.lng)
            ann.title = "Practice Position"
            ann.subtitle = "PRACTICE — NOT A REAL ALERT"
            mapView.addAnnotation(ann)
        }
    }

    final class Coordinator: NSObject, MLNMapViewDelegate {
        // Names and coordinates can coincide, so map each annotation to its own point.
        var pointLookup: [ObjectIdentifier: SafePoint] = [:]
        var onPointTap: ((SafePoint) -> Void)?
        func mapView(_ mapView: MLNMapView, didSelect annotation: MLNAnnotation) {
            if let point = pointLookup[ObjectIdentifier(annotation as AnyObject)] { onPointTap?(point) }
        }

        var onLongPress: ((LngLat) -> Void)?
        var onCenterChanged: ((LngLat) -> Void)?
        var onUserPan: (() -> Void)?
        var wasNavigating = false

        init(onLongPress: ((LngLat) -> Void)?, onCenterChanged: ((LngLat) -> Void)?) {
            self.onLongPress = onLongPress
            self.onCenterChanged = onCenterChanged
        }

        @objc func handleLongPress(_ recognizer: UILongPressGestureRecognizer) {
            guard recognizer.state == .began,
                  let mapView = recognizer.view as? MLNMapView else { return }
            let point = recognizer.location(in: mapView)
            let coord = mapView.convert(point, toCoordinateFrom: mapView)
            onLongPress?(LngLat(lng: coord.longitude, lat: coord.latitude))
        }

        func mapView(_ mapView: MLNMapView, regionWillChangeWith reason: MLNCameraChangeReason, animated: Bool) {
            if reason.contains(.gesturePan) || reason.contains(.gesturePinch) || reason.contains(.gestureRotate) {
                onUserPan?()
            }
        }

        func mapView(_ mapView: MLNMapView, regionDidChangeAnimated animated: Bool) {
            let c = mapView.centerCoordinate
            onCenterChanged?(LngLat(lng: c.longitude, lat: c.latitude))
        }

        var lastCenter: LngLat?
        var locateRequest = 0
        var recenterRequest = 0
        var northRequest = 0
        private var dangerZoneShown = false
        private var styleFile: URL?
        private var packDirectoryURL: URL?
        private var hasArchive = false
        private var overlays: [String: Data] = [:]
        private var lastZones: ZoneSet?
        private var lastRoute: [LngLat]?
        private var lastOfficial: [SafePoint] = []
        private var lastCustom: [CustomEvacPoint] = []
        private var lastMarker: LngLat?
        private var installed = Set<String>()

        deinit {
            if let styleFile { try? FileManager.default.removeItem(at: styleFile) }
        }

        private func archiveExists(in directory: URL?) -> Bool {
            guard let directory, directory.isFileURL else { return false }
            return FileManager.default.fileExists(atPath: directory.appendingPathComponent("basemap.pmtiles").path)
        }

        func needsReload(for view: MapLibreMapView) -> Bool {
            packDirectoryURL != view.packDirectoryURL || hasArchive != archiveExists(in: view.packDirectoryURL)
        }

        func prepareStyle(for view: MapLibreMapView) -> URL {
            let file = FileManager.default.temporaryDirectory
                .appendingPathComponent("evacup-offline-style-\(UUID().uuidString).json")
            let directory = view.packDirectoryURL
            do {
                let json = try OfflineMapStyle.buildForMap(packDirectoryURL: directory)
                try Data(json.utf8).write(to: file, options: .atomic)
            } catch {
                print("EvacUp offline style failed: \(error)")
                if let styleFile { return styleFile }
                // Never pass nil to MapLibre, which would select its default online style.
                do {
                    let fallback = try OfflineMapStyle.buildForMap(packDirectoryURL: nil)
                    try Data(fallback.utf8).write(to: file)
                } catch {
                    print("EvacUp fallback write failed: \(error)")
                }
            }
            if let styleFile { try? FileManager.default.removeItem(at: styleFile) }
            styleFile = file
            packDirectoryURL = directory
            hasArchive = archiveExists(in: directory)
            installed.removeAll()
            overlays["evacup-evac-routes"] = PackOverlayGeoJSON.officialRoutesGeoJSON(from: directory)
            updateOverlays(view, style: nil)
            print("EvacUp loading \(file.lastPathComponent), PMTiles present: \(hasArchive)")
            return file
        }

        func pointsChanged(in view: MapLibreMapView) -> Bool {
            defer {
                lastOfficial = view.officialPoints
                lastCustom = view.customPoints
                lastMarker = view.practiceMarker
            }
            return lastOfficial != view.officialPoints || lastCustom != view.customPoints ||
                lastMarker != view.practiceMarker
        }

        // Keep the latest shapes while a style loads. A moving marker should not
        // require re-reading routes or encoding all the hazard polygons.
        func updateOverlays(_ view: MapLibreMapView, style: MLNStyle?) {
            dangerZoneShown = view.dangerZoneShown
            if lastZones != view.zones || overlays["evacup-zones"] == nil {
                lastZones = view.zones
                overlays["evacup-zones"] = PackOverlayGeoJSON.zonesGeoJSON(from: view.zones)
                installed.remove("evacup-zones")
            }
            if lastRoute != view.routeCoordinates || overlays["evacup-route"] == nil {
                lastRoute = view.routeCoordinates
                overlays["evacup-route"] = PackOverlayGeoJSON.activeRouteGeoJSON(coordinates: view.routeCoordinates)
                installed.remove("evacup-route")
            }
            if lastOfficial != view.officialPoints || lastCustom != view.customPoints || overlays["evacup-points"] == nil {
                overlays["evacup-points"] = PackOverlayGeoJSON.pointsGeoJSON(
                    officialPoints: view.officialPoints,
                    extraPoints: view.customPoints.map { ($0.name, $0.coordinates, $0.inHazardZone) }
                )
                installed.remove("evacup-points")
            }
            if let style { applyOverlays(to: style) }
        }

        private func applyOverlays(to style: MLNStyle) {
            // Apply again after async style loading without replacing the zone source.
            for id in ["evacup-zones-fill", "evacup-zones-line"] {
                if let layer = style.layer(withIdentifier: id), layer.isVisible != dangerZoneShown {
                    layer.isVisible = dangerZoneShown
                }
            }
            for (id, data) in overlays where !installed.contains(id) {
                guard let source = style.source(withIdentifier: id) as? MLNShapeSource else {
                    print("EvacUp missing style source \(id)")
                    continue
                }
                do {
                    source.shape = try MLNShape(data: data, encoding: String.Encoding.utf8.rawValue)
                    installed.insert(id)
                } catch {
                    print("EvacUp could not load \(id): \(error)")
                }
            }
        }

        func mapView(_ mapView: MLNMapView, didFinishLoading style: MLNStyle) {
            installed.removeAll()
            applyOverlays(to: style)
            print("EvacUp loaded \(style.layers.count) layers and \(installed.count) overlay sources")
        }

        func mapViewDidFinishLoadingMap(_ mapView: MLNMapView) {
            print("EvacUp map finished loading")
        }

        func mapViewDidFailLoadingMap(_ mapView: MLNMapView, withError error: Error) {
            print("EvacUp map load failed: \(error)")
        }

        func mapView(_ mapView: MLNMapView, annotationCanShowCallout annotation: MLNAnnotation) -> Bool {
            true
        }
    }
}
