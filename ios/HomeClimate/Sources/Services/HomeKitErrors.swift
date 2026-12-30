import Foundation
import HomeKit

/// HomeKit's errors: in plain words for the screen, and exactly for the log.
enum HomeKitErrors {
    /// What to tell the person who made the change. HomeKit's own text ("The operation couldn't be
    /// completed…") is no help to them, and the log has the code.
    static func plain(_ error: Error) -> ClimateError {
        let e = error as NSError
        if e.domain == HMErrorDomain {
            if unreachable.contains(e.code) { return .notReachable }
            if refused.contains(e.code) { return .notAllowed }
            if signedOut.contains(e.code) {
                return .homeKit("Apple Home needs this device to be signed in to iCloud, with iCloud Keychain on.")
            }
            if e.code == 105 {
                return .homeKit("Apple Home has an update to finish. Open the Home app, then try again.")
            }
        }
        return .homeKit("Apple Home couldn't do that. Try again in a few minutes.")
    }

    /// "HomeKit error 54 (communicationFailure)", with what caused it when HomeKit says. Never the
    /// error's own text, which can name an accessory.
    static func describe(_ error: Error) -> String {
        var parts: [String] = []
        var next: NSError? = error as NSError
        while let e = next, parts.count < 3 {
            if e.domain == HMErrorDomain {
                parts.append("HomeKit error \(e.code)" + (names[e.code].map { " (\($0))" } ?? ""))
            } else {
                parts.append("\(e.domain) \(e.code)")
            }
            next = e.userInfo[NSUnderlyingErrorKey] as? NSError
        }
        return parts.joined(separator: ", from ")
    }

    /// The bridge, the home hub or the network didn't answer.
    private static let unreachable: Set<Int> = [4, 8, 9, 14, 54, 74, 78, 88, 91, 92, 100, 101, 103, 104]
    private static let refused: Set<Int> = [10, 17, 47]
    private static let signedOut: Set<Int> = [75, 76]

    /// From HMError.h, for the errors an app like this one can meet.
    private static let names: [Int: String] = [
        -1: "unexpectedError", 2: "notFound", 3: "invalidParameter", 4: "accessoryNotReachable",
        5: "readOnlyCharacteristic", 6: "writeOnlyCharacteristic", 7: "notificationNotSupported",
        8: "operationTimedOut", 9: "accessoryPoweredOff", 10: "accessDenied", 14: "accessoryIsBusy",
        15: "operationInProgress", 16: "accessoryOutOfResources", 17: "insufficientPrivileges",
        23: "operationCancelled", 43: "invalidValueType", 44: "valueLowerThanMinimum",
        45: "valueHigherThanMaximum", 47: "homeAccessNotAuthorized", 48: "operationNotSupported",
        50: "accessorySentInvalidResponse", 52: "genericError", 53: "securityFailure",
        54: "communicationFailure", 55: "messageAuthenticationFailed", 56: "invalidMessageSize",
        58: "clientRequestError", 59: "accessoryResponseError", 61: "accessoryIsBlocked",
        66: "accessoryOutOfCompliance", 68: "notificationAlreadyEnabled", 73: "readWritePartialSuccess",
        74: "readWriteFailure", 75: "notSignedIntoiCloud", 76: "keychainSyncNotEnabled",
        77: "cloudDataSyncInProgress", 78: "networkUnavailable", 80: "missingEntitlement",
        82: "deviceLocked", 88: "bridgedAccessoryNotReachable", 90: "incompatibleNetwork",
        91: "noHomeHub", 92: "noCompatibleHomeHub", 100: "timedOutWaitingForAccessory",
        101: "accessoryCommunicationFailure", 102: "failedToJoinNetwork", 103: "accessoryIsSuspended",
        104: "partialCommunicationFailure", 105: "homeUpgradeRequired",
    ]
}
