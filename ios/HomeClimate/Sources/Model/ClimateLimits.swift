import Foundation

/// Absolute limits on setpoints the app may send to HomeKit. The bridge enforces its own limits
/// too (docs/PLAN.md); this is the app's own floor so a bad value never leaves the device.
enum ClimateLimits {
    static let heatRange: ClosedRange<Double> = 10...28
    static let coolRange: ClosedRange<Double> = 18...30

    /// The range a setpoint may take in a given mode. Off uses the heat range.
    static func range(for mode: ThermostatMode) -> ClosedRange<Double> {
        mode == .cool ? coolRange : heatRange
    }

    /// The value clamped into the mode's range, or nil when the input is not a finite number.
    static func clampTarget(_ value: Double, mode: ThermostatMode) -> Double? {
        guard value.isFinite else { return nil }
        let range = range(for: mode)
        return min(range.upperBound, max(range.lowerBound, value))
    }
}
