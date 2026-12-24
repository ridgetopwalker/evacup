// Copyright 2026 RidgetopWalker LLC. Licensed under the Apache License, Version 2.0.
//
// Strict input validation helpers used across geometry, CAP alert parsing,
// and offline pack loading. Evacuation software fails closed: malformed
// coordinates, broken rings, or impossible timestamps are rejected immediately
// rather than silently coerced into misleading results.

import Foundation

public enum Validation {
    /// True when the coordinate is a finite WGS84 longitude (-180...180) and latitude (-90...90).
    public static func isLngLat(_ point: LngLat?) -> Bool {
        guard let point else { return false }
        return point.lng.isFinite && point.lat.isFinite
            && point.lng >= -180 && point.lng <= 180
            && point.lat >= -90 && point.lat <= 90
    }

    /// True when all four bounds are valid WGS84 coordinates with west <= east and south <= north.
    public static func isBounds(_ box: BBox) -> Bool {
        isLngLat(LngLat(box.west, box.south))
            && isLngLat(LngLat(box.east, box.north))
            && box.west <= box.east
            && box.south <= box.north
    }

    /// A GeoJSON linear ring needs at least 4 positions (3 distinct corners + closing vertex)
    /// where the first and last positions are identical.
    public static func isLinearRing(_ ring: LinearRing) -> Bool {
        guard ring.count >= 4, ring.allSatisfy({ isLngLat($0) }) else { return false }
        guard let first = ring.first, let last = ring.last else { return false }
        return first.lng == last.lng && first.lat == last.lat
    }

    /// True when every ring of a Polygon or MultiPolygon is a valid closed linear ring.
    public static func isAreaGeometry(_ geometry: AreaGeometry) -> Bool {
        let polys = geometry.polygons
        guard !polys.isEmpty else { return false }
        return polys.allSatisfy { rings in
            !rings.isEmpty && rings.allSatisfy(isLinearRing)
        }
    }

    /// True when every LineString has at least 2 valid WGS84 positions.
    public static func isLineGeometry(_ geometry: LineGeometry) -> Bool {
        let lines = geometry.lines
        guard !lines.isEmpty else { return false }
        return lines.allSatisfy { line in
            line.count >= 2 && line.allSatisfy { isLngLat($0) }
        }
    }

    /// Strict ISO 8601 date-time with an explicit offset ("Z" or "+hh:mm" / "-hh:mm").
    /// Why the explicit calendar check: Foundation's ISO8601DateFormatter and JS Date.parse
    /// can quietly roll invalid dates like 2026-02-30 forward into March. We reject them
    /// so malformed alert expiry or pack build timestamps fail closed.
    public static func parseTimestamp(_ value: String) -> Date? {
        // Matches YYYY-MM-DDThh:mm:ss(.fff...)?(Z|[+-]hh:mm)
        let pattern = #"^(\d{4})-(\d{2})-(\d{2})T([01]\d|2[0-3]):([0-5]\d):([0-5]\d)(?:\.(\d+))?(Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$"#
        guard let regex = try? NSRegularExpression(pattern: pattern),
              let match = regex.firstMatch(in: value, range: NSRange(value.startIndex..., in: value)),
              let yearRange = Range(match.range(at: 1), in: value),
              let monthRange = Range(match.range(at: 2), in: value),
              let dayRange = Range(match.range(at: 3), in: value),
              let hourRange = Range(match.range(at: 4), in: value),
              let minuteRange = Range(match.range(at: 5), in: value),
              let secondRange = Range(match.range(at: 6), in: value),
              let tzRange = Range(match.range(at: 8), in: value),
              let year = Int(value[yearRange]),
              let month = Int(value[monthRange]),
              let day = Int(value[dayRange]),
              let hour = Int(value[hourRange]),
              let minute = Int(value[minuteRange]),
              let second = Int(value[secondRange])
        else {
            return nil
        }

        // Verify the calendar date actually exists (rejects e.g. month 13, Feb 30, Apr 31).
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(secondsFromGMT: 0)!
        var dateCheck = DateComponents()
        dateCheck.year = year
        dateCheck.month = month
        dateCheck.day = day
        dateCheck.hour = hour
        dateCheck.minute = minute
        dateCheck.second = second
        guard let utcDate = calendar.date(from: dateCheck) else { return nil }
        let roundTrip = calendar.dateComponents([.year, .month, .day], from: utcDate)
        guard roundTrip.year == year && roundTrip.month == month && roundTrip.day == day else {
            return nil
        }

        // Parse fractional seconds if present.
        var fracSeconds = 0.0
        if match.range(at: 7).location != NSNotFound,
           let fracRange = Range(match.range(at: 7), in: value) {
            let fracStr = "0." + value[fracRange]
            fracSeconds = Double(fracStr) ?? 0.0
        }

        // Apply timezone offset.
        let tzStr = String(value[tzRange])
        var offsetSeconds = 0
        if tzStr != "Z" {
            let sign = tzStr.hasPrefix("-") ? -1 : 1
            let parts = tzStr.dropFirst().split(separator: ":")
            guard parts.count == 2,
                  let tzHour = Int(parts[0]),
                  let tzMin = Int(parts[1]) else { return nil }
            offsetSeconds = sign * (tzHour * 3600 + tzMin * 60)
        }

        return Date(timeIntervalSince1970: utcDate.timeIntervalSince1970 + fracSeconds - Double(offsetSeconds))
    }

    public static func isTimestamp(_ value: String) -> Bool {
        parseTimestamp(value) != nil
    }

    /// True when the string has at least one non-whitespace character.
    public static func isNonEmpty(_ value: String?) -> Bool {
        guard let value else { return false }
        return !value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }
}
