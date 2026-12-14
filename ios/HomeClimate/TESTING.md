# HomeClimate on-phone checklist

Run before each TestFlight build, on a real iPhone, against the **"Climate Dev"** home with the dev
bridge on the simulator (`pnpm dev:bridge`; set-up steps in
`packages/homebridge-bonaire-local/TESTING.md`). Keep the terminal visible: it prints every command
the simulated module receives.

Automated first: `xcodebuild test -scheme HomeClimate -destination 'platform=iOS Simulator,name=<an iPhone>'`
must be green. Most rows below can also be run in the iOS Simulator against the dev bridge (README,
"In the iOS Simulator"); rows 1–3, 19 and 23 need real devices.

## First launch

| # | Do this | Expect |
|---|---|---|
| 1 | Delete the app, install, open | The HomeKit permission prompt appears once, on the first screen, with "HomeClimate uses Apple Home to show and change your heating." |
| 2 | Tap Don't Allow | "HomeClimate needs Apple Home" with an Open Settings button; allowing it there and returning shows the heating |
| 3 | With two homes (your real home without the bridge, and Climate Dev) | Climate Dev is picked automatically; Settings shows a Home picker |

## Now

| # | Do this | Expect |
|---|---|---|
| 4 | Look at the top | The title "AirCon"; a "Lounge 19.5°"-style reading (after a relay post) named after the HomePod in use, both names when two zones' HomePods are averaged; and a plain status line ("Heating to 21° · Living, Bedrooms…") |
| 5 | Tap + three times quickly | The number changes at once (greyed while waiting); one `setPoint` command about 1.5 s later |
| 6 | Tap + until it stops, heating and then cooling | It stops at the top of the comfort range: 23 by default while heating, 26 while cooling |
| 7 | Change the target in the Home app | The app follows within a second or two, without reopening |
| 8 | Tap Off, then Heat | `system off`, then `system on` with type heat; the selected chip shows a checkmark |
| 9 | Tap Eco, then Comfy, heating and then cooling | Heating: `setPoint 18`, then `setPoint 21`. Cooling: `setPoint 26`, then `setPoint 24`, and Boost 1h is hidden. From Off they switch on cooling at 23° or more inside, heating below |
| 10 | Tap Boost 1h | Heat Boost on in the Home app; status line says "· boost" |
| 11 | Turn zones off until one is left; tap the last | It stays on; the message "At least one zone has to stay on." appears |
| 12 | With the evap-only scenario (`pnpm dev:bridge --scenario evap-only`) | Off and Evap (and Heat, which this installation also has); fan speed stepper 1–8 |

## Rooms

| # | Do this | Expect |
|---|---|---|
| 13 | Open Rooms after posting readings | Each HomePod room with temperature, humidity and "Up to date"; "Heater's own sensor" listed last |
| 14 | Tap Main bedroom (Comfort Bedrooms configured) | Comfort Bedrooms switch turns on in the Home app; the Now screen header changes |
| 15 | Stop posting readings for 20 minutes | Rooms show "No recent reading"; the Now screen shows the amber "Room readings are out of date" banner and "Heater's sensor" |

## Schedule

| # | Do this | Expect |
|---|---|---|
| 16 | In the Home app, create an automation named "Climate · Test" (any time trigger, set Heating to 20) | It appears in Schedule with a summary |
| 17 | Toggle it off and on | The Home app shows the change |
| 18 | Pause schedule, then Resume | All "Climate · " automations off with a banner, then the same ones back on |
| 19 | Sign in as a family member without editing rights | Toggles are disabled with a note; Pause is hidden |

## Health and errors

| # | Do this | Expect |
|---|---|---|
| 20 | `pkill -f myclimate-sim` on the Mac | Within 2 minutes: amber "Heater not responding — retrying" banner; controls disabled |
| 21 | Restart the simulator (the line the terminal printed) | Banner clears; controls work again |
| 22 | Quit Homebridge entirely (Ctrl-C) | "Can't reach the heating. Check the bridge computer is on." |
| 23 | Away from home (mobile data, home hub present) | Reading and target changes still work, more slowly |

## Accessibility

| # | Do this | Expect |
|---|---|---|
| 24 | VoiceOver on the target | "Target temperature, 21 degrees, adjustable"; swipe up/down changes it |
| 25 | Largest Dynamic Type size | Everything readable; nothing clipped; chips wrap |
| 26 | Settings → Report a problem | Share sheet with a diagnostics summary and no addresses or tokens |

| Date | Build | Device / iOS | Who | Result |
|---|---|---|---|---|
| | | | | |
