import Foundation
import Testing
@testable import HomeClimate

/// Settings links to the privacy policy that App Store Connect points at: `PRIVACY.md` on main
/// (docs/RELEASING.md, "App Store release").
struct AppLinksTests {
    private static let repository = "https://github.com/SpelterWestie/bonaire-homekit/blob/main/"

    @Test func privacyPolicyIsAFileOnMain() {
        let link = AppLinks.privacyPolicy.absoluteString
        #expect(link.hasPrefix(Self.repository))
        #expect(link.hasSuffix("/PRIVACY.md"))
    }

    #if targetEnvironment(simulator)
    /// The simulator can read this checkout, so moving or renaming the file fails here first.
    @Test func privacyPolicyFileIsInThisRepository() {
        let relative = String(AppLinks.privacyPolicy.absoluteString.dropFirst(Self.repository.count))
        let root = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent() // Tests
            .deletingLastPathComponent() // HomeClimate
            .deletingLastPathComponent() // ios
            .deletingLastPathComponent() // the repository
        let file = root.appendingPathComponent(relative).path
        #expect(FileManager.default.fileExists(atPath: file), "No \(relative) at \(file)")
    }
    #endif
}
