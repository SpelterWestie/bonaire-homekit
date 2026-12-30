# HomeClimate on-phone checklist

Run before each TestFlight build, on a real iPhone, against the **"Climate Dev"** home with the dev
bridge on the simulator (`pnpm dev:bridge`; set-up steps in
`packages/homebridge-bonaire-local/TESTING.md`). Keep the terminal visible: it prints every command
the simulated module receives.

Automated first: `xcodebuild test -scheme HomeClimate -destination 'platform=iOS Simulator,name=<an iPhone>'`
must be green. Most rows below can also be run in the iOS Simulator against the dev bridge (README,
"In the iOS Simulator"), if it's signed in to an Apple Account; rows 1–3, 19, 23, 26 and 31 need
real devices.

## First launch

| # | Do this | Expect |
|---|---|---|
| 1 | Delete the app, install, open | The HomeKit permission prompt appears once, on the first screen, with "HomeClimate uses Apple Home to show and change your heating." |
| 2 | Tap Don't Allow, then close the app and open it again | "HomeClimate needs Apple Home" with an Open Settings button, both times; allowing it there and returning shows the heating |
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
| 20 | `pkill -f myclimate-sim` on the Mac, then change the target within 5 minutes | No error and no banner; the target you chose stays on screen |
| 21 | Restart the simulator (the line the terminal printed) within 5 minutes of row 20 | The simulator gets that target as soon as the link is up |
| 22 | Stop the simulator again and leave it for 5 minutes | Amber "Heater not responding — retrying" banner; controls disabled. Restarting it clears the banner |
| 23 | Away from home (mobile data, home hub present) | Reading and target changes still work, more slowly |
| 24 | Quit Homebridge entirely (Ctrl-C), then start it again, with the app open throughout | "Can't reach the heating. Check the bridge computer is on.", then the values come back by themselves |
| 25 | After row 24, still without closing the app, change the target in the Home app | The app follows within a second or two: live updates are back on |
| 26 | Turn on Airplane Mode (and Wi-Fi off) with the app open. After 10 seconds turn it off again, without closing the app | "Checking the heating…", then "You're offline. Check Wi-Fi or mobile data." Once the network is back, the values come back by themselves, no report is sent, and row 25 still works |

## Problem reports

| # | Do this | Expect |
|---|---|---|
| 27 | On a fresh install, do row 24, and wait 10 seconds before starting Homebridge again | "Send problem reports?" soon after the warning. Tap Send Reports: once the bridge is back, the terminal prints "problem report from …" within half a minute, and Settings says when it was last sent |
| 28 | Open the newest `.md` in `.dev-homebridge/storage/bonaire-local/app-reports` | What the app saw and what the bridge logged, on one timeline, with the times matching |
| 29 | Settings › What the app has logged | Newest first; no names of homes, rooms or people |
| 30 | Switch Send problem reports off, then do row 24 again | Nothing sent, and no question |
| 31 | Row 27 on mobile data, against the real home | The report arrives through the home hub |

## Accessibility

| # | Do this | Expect |
|---|---|---|
| 32 | VoiceOver on the target | "Target temperature, 21 degrees, adjustable"; swipe up/down changes it |
| 33 | Largest Dynamic Type size | Everything readable; nothing clipped; chips wrap |
| 34 | Settings → Report a problem | Share sheet with one text file: a summary and the log, with no addresses or tokens |

| Date | Build | Device / iOS | Who | Result |
|---|---|---|---|---|
| | | | | |
