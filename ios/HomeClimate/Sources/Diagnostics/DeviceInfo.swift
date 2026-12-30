import Foundation
import UIKit

/// What a report says about the device and the app. Nothing here identifies a person.
@MainActor
enum DeviceInfo {
    /// "iPhone18,3": Apple gives apps no friendlier name.
    static let model: String = {
        if let simulated = ProcessInfo.processInfo.environment["SIMULATOR_MODEL_IDENTIFIER"] {
            return "\(simulated) simulator"
        }
        var info = utsname()
        uname(&info)
        return withUnsafeBytes(of: &info.machine) { bytes in
            String(decoding: bytes.prefix { $0 != 0 }, as: UTF8.self)
        }
    }()

    static var system: String { "\(UIDevice.current.systemName) \(UIDevice.current.systemVersion)" }

    /// "1.1.0 (20261230.1015)"
    static var app: String {
        let info = Bundle.main.infoDictionary
        let version = info?["CFBundleShortVersionString"] as? String ?? "?"
        let build = info?["CFBundleVersion"] as? String ?? "?"
        return "\(version) (\(build))"
    }

    /// Random, made once per install: tells one phone's reports from another's.
    static func phoneID(in defaults: UserDefaults) -> String {
        let key = "HomeClimate.phoneID"
        if let id = defaults.string(forKey: key) { return id }
        let id = String(format: "%08x", UInt32.random(in: .min ... .max))
        defaults.set(id, forKey: key)
        return id
    }
}
