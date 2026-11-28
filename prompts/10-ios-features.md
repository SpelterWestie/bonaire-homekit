---
description: Phase 7 — build the HomeClimate screens and complete the HomeKit wiring
---
# Prompt 10 — iOS features

## Read first

- `docs/FAMILY-APP.md` §4–§6

Build one screen per step, and run the previews and tests after each.

## Do

A. **Now** (`FAMILY-APP.md` §4.1): the comfort reading, status line, +/− with optimistic UI and reconciliation, installed modes only, presets, zones with the last-zone guard, and the health banner. VoiceOver labels and Dynamic Type throughout.

B. **Rooms:** sensors with freshness, the Navigator reading, and choosing the comfort source.

C. **Schedule:** list `Climate · ` automations, toggle each one's enabled state, pause and resume them all, and handle permission errors gracefully.

D. **Settings:** home picker, preset editor, comfort range, diagnostics (from custom characteristics if present), and a report-a-problem share sheet.

E. **HomeKit wiring:** finish `HomeKitClimateService`, and write `ios/HomeClimate/TESTING.md`, a checklist for testing against the "Climate Dev" home with the bridge on the simulator.

## Acceptance criteria

- `AppModel` unit tests (presets, clamps, coalescing, error mapping) are green.
- A UI test smoke flow on the mock: open the app, raise the target, apply a preset, toggle a zone.
- I can run the app on my phone against "Climate Dev" and complete `TESTING.md`.
