# Manual test checklist: the bridge on your phone

Run this with the **simulator**, in a separate Apple Home called "Climate Dev", before pointing the
plugin at the real module. Nothing here talks to the real Bonaire.

## Set up (once)

1. On the Mac: `pnpm install && pnpm bundle && pnpm dev:bridge`
   (add `--scenario <name>` for another simulator scenario; `pnpm sim --list` shows them).
   The checklist below uses the default `healthy` scenario. To see your own system instead (heat
   and refrigerated cool, zones Downstairs and Upstairs, a slow-starting module), use
   `pnpm dev:bridge --scenario home`.
2. On your iPhone, Home app → **+** → **Add Home** → "Climate Dev". Switch to it.
3. **+** → **Add Accessory** → **More options…** → "Climate Dev Bridge" → code **031-45-154**.
   Accept "Uncertified Accessory". Put the accessories in rooms when asked.
4. Leave `pnpm dev:bridge` running in a terminal. Its output shows every command the simulated
   module receives (`command {...}`), which is how you check each step below.

Pairing state lives in `.dev-homebridge/`. If you remove the bridge from the home, delete that
folder before pairing again.

## Checklist

| # | Do this | Expect |
|---|---|---|
| 1 | Open Climate Dev in the Home app | 16 accessories with the healthy scenario: Heating, Evaporative Cooler, 4 zones, Heat Boost, Heat Eco, Comfort Lounge, Comfort Bedrooms, 3 HomePod sensors, Navigator, Bonaire Link, Sensor Relay |
| 2 | Long-press Heating | Mode Heat, a target of 21°, current temperature shown; modes offered: Off, Heat and Cool (the healthy scenario has a cooling appliance) |
| 3 | Drag the target up 3 steps quickly | One `command {"setPoint":24}` in the terminal about 1.5 s after you stop, not three |
| 4 | Try to drag the target above 28 | It stops at 28 (the clamp) |
| 5 | Set Heating to Off, then Heat | `system off`, then `system on` with type heat |
| 6 | Turn off zones until one is left, then try to turn off the last one | The last switch flips back on by itself; no command with an empty zone list |
| 7 | Turn on Heat Boost | Boost command sent; the switch turns itself off after `boostMinutes` (default 60; restart Homebridge in the middle to check the timer survives) |
| 8 | Turn on Comfort Bedrooms | Comfort Lounge turns off (radio group) |
| 9 | Post a cold lounge reading: see the `curl` line printed by `pnpm dev:bridge`, with `{"temperature":16.5}` and Comfort Lounge on | Lounge HomePod shows 16.5°; within a minute a `setPoint` a little above your target, never more than target + 3 |
| 10 | Wait 20 minutes without posting readings | Sensor Relay opens; the HomePod sensors show "Not responding"-style stale state (StatusActive false); comfort control falls back to the Navigator |
| 11 | "Hey Siri, set the heating to 21" (from a device in Climate Dev) | Target 21; one `setPoint` command |
| 12 | Stop the simulator only: in another terminal `pkill -f myclimate-sim` | Homebridge keeps running; within 2 minutes Bonaire Link opens and the heating accessories show **No Response** |
| 13 | Start the simulator again with the `pnpm sim …` line the terminal printed | Link closes again; accessories respond |
| 14 | Ctrl-C, then `pnpm dev:bridge --scenario evap-only` | The zone switches disappear (this installation has no heating zones); the Evaporative Cooler shows on at speed 5; fan speed moves in 8 steps; no duplicate accessories |
| 15 | Ctrl-C, then `pnpm dev:bridge --scenario flaky` for 10 minutes | Brief link drops recover by themselves; no crash; the terminal shows reconnects, not a crash loop |
| 16 | Check the Homebridge log for the relay token | It never appears in the log |

When everything passes, note the date and the plugin version here, then follow `ops/README.md` for
the real install (and ask before switching the config from the simulator to the real module).

| Date | Plugin version | Who | Result |
|---|---|---|---|
| | | | |
