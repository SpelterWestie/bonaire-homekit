import Foundation

/// Web pages the app links to.
enum AppLinks {
    /// `PRIVACY.md` on GitHub: the same URL as the privacy policy in App Store Connect
    /// (docs/RELEASING.md, "App Store release"). App Review Guideline 5.1.1(i) asks for both.
    static let privacyPolicy = URL(string: "https://github.com/SpelterWestie/bonaire-homekit/blob/main/PRIVACY.md")!
}
