# HomeClimate: family app spec

Working name: **HomeClimate**. A one-screen iPhone app that answers "is it warm, and how do I change it?" for everyone in the house.

## 1. Principles

- **One glance, one tap.** Presets first, details second. Fewer choices than the Home app.
- **No new accounts.** Membership of the Apple Home is the access control.
- **Never lies.** If the bridge or the module is down, say so plainly instead of showing stale numbers.
- **Explains itself.** When something goes wrong, the app has a record of it, so nobody has to describe an error from memory (ADR-022).
- **Kind to kids and grandparents.** Big targets, plain words, a sensible temperature range.

## 2. Platform decisions

| Decision | Choice | Why |
|---|---|---|
| UI | SwiftUI, iOS 18.0+ | Covers older family devices; looks native on current iOS |
| Data | HomeKit framework (`HMHomeManager`) | Remote access through the home hub; Apple handles identity and permissions; no backend |
| State | Swift 6, strict concurrency, `@Observable` | Modern and testable |
| Project | XcodeGen `project.yml` | Agent-friendly: no `.pbxproj` merge pain |
| Dependencies | None | Small attack surface; nothing to update |
| Distribution | Apple Developer Program; TestFlight, then the App Store | Family installs without cables; App Store versions don't expire |
| CI | GitHub Actions for tests and a Release build check; `ops/ios-release.sh` on a Mac for uploads. Xcode Cloud (25 compute hours a month with membership) is an alternative | Keeps a fresh build ahead of TestFlight's 90-day expiry |
| Background work | None | HomeKit is for foreground apps [1]; HomeKit calls from widget extensions fail since iOS 18.4 [2] |

Quick actions outside the app come free from Apple: the bridged Heating accessory works in Control Centre, Home widgets and Siri.

## 3. Constraints to design around

- **HomePod readings aren't visible to apps** [3]. Show the bridge's republished sensors ("Lounge HomePod"), which are ordinary HomeKit temperature sensors.
- **Foreground only.** Refresh when the scene becomes active, and enable characteristic notifications while it's visible. HomeKit turns them off for an accessory it can't reach, so turn them on again, and read the values again, when the bridge is back.
- **HomeKit answers late, or not at all.** The list of homes arrives a moment after the app may see it, so nothing is "not found" until then. With Home access off, HomeKit never calls the delegate: read `authorizationStatus` as well.
- **HomeKit doesn't say why it can't reach the bridge.** A phone with no network looks the same to the app as a bridge that's off, so ask `NWPathMonitor` too, and say "You're offline" when it's the phone (ADR-022). HomeKit has the last word: if it still reaches the bridge, the app works as usual.
- **Identify accessories by serial number, never by name.** Every bridge accessory has Manufacturer "Bonaire Bridge" and a SerialNumber like `BB-ZONE-2`, read from its Accessory Information service. People rename things in the Home app.
- **Permissions come from Home sharing.** Members without editing rights can still control accessories, but enabling or disabling automations may fail for them. Show a friendly message.
- **Multiple homes.** Pick the home that contains "Bonaire Bridge" accessories. If there are several (for example "Climate Dev" and the real home), let the user choose.

## 4. Screens

### 4.1 Now (default tab)

```
┌─────────────────────────────────────┐
│  Lounge · 19.5°   (2 min ago)       │  reading, named after its HomePod (ADR-020)
│  Heating to 21° · zones: Living     │  status line in plain words
│                                     │
│         [ – ]     21°     [ + ]     │  target, 1° steps, comfort range
│                                     │
│   ( Off )  ( Heat )  ( Evap )       │  installed modes only
│                                     │
│  [ Comfy 21° ] [ Eco 18° ] [Boost 1h]│  presets, heating or cooling (ADR-019)
│                                     │
│  Zones  [Living ✓] [Bedrooms ✓] [Study]│
│                                     │
│  ⚠ Heater not responding — retrying │  only when unhealthy
└─────────────────────────────────────┘
```

Behaviour:

- **Title** "AirCon", since the screen covers heating and cooling.
- **The reading at the top** is named after the HomePod it comes from, both names when the bridge averages two, or "Heater's sensor" (ADR-020).
- **+/−** update the screen at once (optimistic), write after 1.5 s without further taps, and reconcile when the characteristic update arrives. If the write fails, revert and say why.
- **Mode buttons** map to the Thermostat's TargetHeatingCoolingState and the Evap Fanv2 `Active`.
- **Presets** are app-defined bundles of writes, editable in Settings. Comfy and Eco follow heating or cooling (ADR-019): the heating target while the system heats, the cooling target while it cools, and when it's off, cooling if it's at least the bottom of the cooling comfort range inside and heating otherwise. Defaults: Comfy = 21 °C heating, 24 °C cooling; Eco = 18 °C heating, 26 °C cooling; Boost = Heat Boost switch on (the bridge turns it off after 60 minutes), shown only while heating; Off = heating or cooling off, and Evap off.
- **Zone chips** toggle zone switches. The last active zone can't be turned off: tapping it explains why ("At least one zone has to stay on."), and a note under the chips says so. The bridge refuses it too.
- **Comfort range:** one for heating (17–23 °C by default) and one for cooling (23–26 °C), changed in Settings. +/− use the one the presets would. It's a convenience, not security; the bridge enforces the real limits.

### 4.2 Rooms

- Each republished sensor with temperature, humidity and freshness ("2 min ago", or "No recent reading").
- The Navigator's reading, labelled "Heater's own sensor".
- Tap a room to make it the comfort source (writes the Comfort switches). When the HomePods are linked to zones there are no Comfort switches (ADR-015): the readings follow the zones that are on, and rooms aren't tappable (`canUseAsComfortSource` is false for every room).

### 4.3 Schedule

- Lists HomeKit automations whose names start with `Climate · `: name, a trigger summary, and an enabled toggle (`HMTrigger.enable(_:completionHandler:)`).
- **Pause schedule** turns them all off and shows a banner until resumed.
- Editing stays in the Home app; say so on screen.

### 4.4 Settings

- Home picker, preset values (heating and cooling), comfort ranges.
- Diagnostics: HomeKit reachability, bridge link, relay freshness, access level, app version. (Effective setpoint and Δ need custom characteristics on the bridge; backlog.)
- Problem reports (ADR-022): a switch for sending them to the bridge, a name for this device in them, the app's log, and "Report a problem", which opens a share sheet with a summary and the log. The switch and the name are there only when the bridge takes reports. The app asks once, the first time something goes wrong. "Report a problem" is also on the screens that show when the heating can't be found, where Settings can't be reached.
- About: a link to the privacy policy (`PRIVACY.md` on GitHub, the same URL as in App Store Connect) [9].

## 5. Architecture

```
HomeClimateApp
 ├─ AppModel (@Observable)         view state and user intents; presets, clamps, last-zone guard
 ├─ ClimateService (protocol)      async API + onChange callback with the new ClimateState
 │   ├─ HomeKitClimateService      HMHomeManager, accessory map, reads, writes, notifications
 │   └─ MockClimateService         previews and tests; scenario-driven
 ├─ NetworkWatcher                 whether the phone has a network, so the bridge isn't blamed when it hasn't
 ├─ EventLog                       a week of what the app did and what went wrong, on the phone
 ├─ ProblemReporter                what counts as a problem, asking once, passing reports to the bridge
 ├─ AccessoryMap                   serial number → accessory role
 ├─ CommandCoalescer               debounce (1.5 s), last tap wins, per key
 └─ Features/
     ├─ Now/   Rooms/   Schedule/   Settings/   Shared/
```

- `ClimateState` is an immutable struct: appliances available, mode, target, comfort reading, rooms, zones, presets, health and permissions.
- `ClimateService` API: `state` plus an `onChange` callback (main actor), `setTarget(_:)`, `setMode(_:)`, `setZone(_:on:)`, `setBoost(_:)`, `setEco(_:)`, `setEvap(on:)`, `setEvapSpeed(_:)`, `setComfortSource(_:)`, `climateAutomations()` and `setAutomation(_:enabled:)`. Presets are bundles of these calls in `AppModel.apply(_:)` (ADR-008).
- Errors map to plain messages, such as "Can't reach the heating right now. Try again in a few minutes." HomeKit's own text and error codes go in the log, never on screen.
- Reads and notification requests go out all at once: one at a time, each through a home hub, they add up away from home.
- Accessibility: Dynamic Type throughout, VoiceOver labels ("Target temperature, 21 degrees, adjustable"), hit targets of at least 44 pt, and colour never the only signal.
- Locale: en-AU, °C.

### Serial-number scheme (matches `PLAN.md` §7)

| Serial | Service | Used for |
|---|---|---|
| `BB-THERMO-1` | Thermostat | Mode, target, current temperature |
| `BB-EVAP-1` | Fanv2 | Evap on/off and speed |
| `BB-ZONE-<n>` | Switch | Zones |
| `BB-HEATMODE-boost`, `BB-HEATMODE-econ` | Switch | Boost and Eco |
| `BB-SRC-lounge`, `BB-SRC-bedrooms`, `BB-SRC-average` | Switch | Comfort source (absent when the HomePods follow the zones) |
| `BB-SENSOR-<room>`, `BB-SENSOR-nav` | Temperature (+ humidity) sensor | Rooms screen |
| `BB-HEALTH-link`, `BB-HEALTH-relay` | Contact sensor | Health banner, diagnostics. `BB-HEALTH-link` also has the custom service that takes problem reports (ADR-022) |
| `BB-TICK-1` | Switch | Hidden; never shown |

## 6. Testing

- **Unit tests** for AppModel against MockClimateService scenarios: healthy heating, evap-only, bridge offline, a phone with no network, stale relay, member without editing rights, a bridge that refuses changes. The report format is tested on both sides: the bridge's tests read a report made by the app's own code.
- **Previews** of each screen in each scenario.
- **Integration**: the bridge runs on the simulator and is paired into a separate "Climate Dev" home; the app runs against that home on a real phone.
- **UI tests**: an XCUITest smoke flow on the mock, selected by launch argument, including the question about problem reports. `AppStoreScreenshots` takes the App Store screenshots when `ops/ios-screenshots.sh` runs it, and skips otherwise.
- **Release checklist** on real devices before each TestFlight build (`ios/HomeClimate/TESTING.md`, written in prompt 10).

## 7. Distribution

TestFlight internal testing, set up as in `docs/RELEASING.md` ("The family app"), then the App Store ("App Store release"). `ops/ios-release.sh` builds, checks and uploads each build.

1. Enrol in the Apple Developer Program (US$99 a year, in local currency). The App ID has the HomeKit capability. `Info.plist` has `NSHomeKitUsageDescription` ("HomeClimate uses Apple Home to show and change your heating.") and `ITSAppUsesNonExemptEncryption` set to NO, so no build waits on an export-compliance question.
2. App Store Connect needs an app record, uploads built with Xcode 26 or later [5], an icon without transparency, and a privacy manifest that declares the required-reason APIs the app uses: UserDefaults, reason CA92.1 [6]. `ios/HomeClimate/check-release.py` checks these in CI and before each upload.
3. TestFlight: **internal testers** are App Store Connect users with the Admin, App Manager, Developer or Marketing role (up to 100, no review, no test information) [7]. **External testers** are invited by email or public link (up to 10,000; the first build of each version goes through Beta App Review). A build can be tested for 90 days, so upload a fresh one at least every two months. Testers must be 13 or older [8].
4. Each family member installs the app from the App Store (testers use TestFlight) and must be a member of the Apple Home (`ios/HomeClimate/FAMILY-GUIDE.md`).
5. App Store: a tested build goes through App Review as a new version. App Store Connect needs a privacy policy URL, which must also be linked in the app [9] (`PRIVACY.md`, linked from Settings); screenshots for each display the app runs on, including the 13-inch iPad because the app runs on iPad and, from April 2027, both displays of the iPhone Duo [10] (`ops/ios-screenshots.sh`, also run in CI; the Duo's inner display needs a simulator unfolded by hand); and, because the app needs hardware the reviewer doesn't have, a filmed video of it working with the system [11]. The listing has to present it as the companion app for the open-source plugin: App Review turns away apps it judges to be for one organisation (Guideline 3.2).

A free Personal Team may be enough for prototyping on your own phone, with 7-day signing, if Xcode offers the HomeKit capability for it. HomeKit always requires the entitlement [4]. It isn't viable for family distribution.

## 8. Backlog (after the MVP)

- Apple Watch app (HomeKit is available on watchOS).
- A Boost countdown as a Live Activity, updated by the app while it's open.
- Siri and Shortcuts intents running in the app process (`ForegroundContinuableIntent` is reported to work where widget-process calls fail [2]); Apple's own Home intents already cover most needs.
- History graphs, which would need a history endpoint on the bridge (LAN-only, or reached over Tailscale).

---

## Sources

1. Apple Developer Forums, HomeKit data in the background: https://developer.apple.com/forums/thread/651553
2. Apple Developer Forums, HomeKit from widget App Intents (iOS 18.4+): https://developer.apple.com/forums/thread/779354
3. Apple Developer Forums, HomePod sensor not in HomeKit APIs: https://developer.apple.com/forums/thread/724118
4. Apple Developer Forums, HomeKit entitlement checked by homed (Oct 2026): https://developer.apple.com/forums/thread/849288
5. Apple Developer, SDK minimum requirements (Xcode 26 since 28 April 2026): https://developer.apple.com/news/upcoming-requirements/
6. Apple Developer Documentation, Describing use of required reason API: https://developer.apple.com/documentation/bundleresources/describing-use-of-required-reason-api
7. Apple Developer, internal testers: https://developer.apple.com/help/glossary/internal-testers/
8. Apple, TestFlight terms of service: https://www.apple.com/legal/internet-services/itunes/testflight/
9. Apple, App Review Guidelines, 5.1.1(i) Privacy Policies: https://developer.apple.com/app-store/review/guidelines/
10. App Store Connect Help, Screenshot specifications: https://developer.apple.com/help/app-store-connect/reference/app-information/screenshot-specifications
11. App Review Help, Complete review (required hardware): https://developer.apple.com/help/app-review/before-submitting-for-review/complete-review
