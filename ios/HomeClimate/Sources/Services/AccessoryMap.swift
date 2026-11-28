import Foundation

/// What a bridge accessory is, from its serial number (docs/PLAN.md §7, docs/FAMILY-APP.md §5).
/// Names can be changed by anyone in the Home app; serial numbers can't.
enum AccessoryRole: Hashable, Sendable {
    case thermostat
    case evap
    case zone(String)
    case heatBoost
    case heatEco
    case source(String)
    case room(String)
    case navigator
    case healthLink
    case healthRelay
    case tick
    case unknown(String)

    static let manufacturer = "Bonaire Bridge"

    init(serial: String) {
        func suffix(after prefix: String) -> String? {
            serial.hasPrefix(prefix) ? String(serial.dropFirst(prefix.count)) : nil
        }
        switch serial {
        case "BB-THERMO-1": self = .thermostat
        case "BB-EVAP-1": self = .evap
        case "BB-HEATMODE-boost": self = .heatBoost
        case "BB-HEATMODE-econ": self = .heatEco
        case "BB-SENSOR-nav": self = .navigator
        case "BB-HEALTH-link": self = .healthLink
        case "BB-HEALTH-relay": self = .healthRelay
        case "BB-TICK-1": self = .tick
        default:
            if let id = suffix(after: "BB-ZONE-") { self = .zone(id) }
            else if let id = suffix(after: "BB-SRC-") { self = .source(id) }
            else if let id = suffix(after: "BB-SENSOR-") { self = .room(id) }
            else { self = .unknown(serial) }
        }
    }

    var isHidden: Bool {
        switch self {
        case .tick, .unknown: return true
        default: return false
        }
    }
}
