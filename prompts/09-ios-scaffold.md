---
description: Phase 7 — scaffold the HomeClimate iOS app (XcodeGen, HomeKit capability, service layer)
---
# Prompt 09 — iOS app scaffold

## Read first

- `docs/FAMILY-APP.md` (all) and `docs/PLAN.md` §7

Ask me for: the bundle id prefix, my Apple team ID (kept in `.env` or an uncommitted xcconfig) and the minimum iOS version (default 18.0).

## Do

A. **`ios/HomeClimate/project.yml`** (XcodeGen): app, unit-test and UI-test targets; the HomeKit entitlement; `Info.plist` with `NSHomeKitUsageDescription` set to "HomeClimate uses Apple Home to show and change your heating."; Swift 6 strict concurrency.

B. **Core types:** `ClimateState`, `Preset`, `RoomReading`, `Zone`, `Health`, and the `ClimateService` protocol (async API plus an `AsyncStream` of state).

C. **`MockClimateService`** with scenarios selectable by launch argument: healthy heating, evap-only, bridge offline, stale relay, member without editing rights.

D. **`HomeKitClimateService` skeleton**
   - `HMHomeManager` setup and authorisation-status handling.
   - Home selection: the home containing Manufacturer "Bonaire Bridge" accessories.
   - `AccessoryMap` reading SerialNumber from the Accessory Information service.
   - Characteristic reads; notifications enabled while in the foreground; writes through a `CommandCoalescer` (1.5 s debounce).
   - Clear TODOs wherever real-device testing is needed.

E. **App shell:** a TabView (Now, Rooms, Schedule, Settings) with placeholder views wired to `AppModel`, and SwiftUI previews for each scenario.

## Acceptance criteria

- `xcodegen generate` and `xcodebuild test` on a simulator pass using the mock.
- The app makes no HomeKit calls before the user reaches its first screen, so the HomeKit permission prompt appears once, with the usage string.
