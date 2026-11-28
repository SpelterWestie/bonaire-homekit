---
description: Phase 7 — ship HomeClimate to the family through TestFlight
---
# Prompt 11 — TestFlight

## Read first

- `docs/FAMILY-APP.md` §7

## Do

A. **App Store Connect checklist:** the app record, HomeKit capability, icons, privacy details (no data collected), and export compliance (no non-exempt encryption). Check each item against Apple's current docs and flag anything that has changed.

B. **Release pipeline:** an Xcode Cloud workflow, or a local `ops/ios-release.sh` using `xcodebuild archive` plus upload, that builds `main`, runs the tests and uploads to TestFlight. Schedule it at least monthly so builds never reach the 90-day expiry.

C. **Family onboarding sheet:** one page in plain English. Install TestFlight, accept the invite, open HomeClimate, allow Home access. Note that each person must already be a member of our Apple Home.

## Acceptance criteria

- A build reaches TestFlight.
- The onboarding sheet is ready to print or send.
