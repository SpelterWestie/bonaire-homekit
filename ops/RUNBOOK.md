# Runbook

## What the health sensors mean

| Sensor | Closed (normal) | Open |
|---|---|---|
| **Bonaire Link** | The bridge has a working session with the module | No usable session for 5+ minutes. Heating accessories show "No Response" on purpose |
| **Sensor Relay** | Every configured room has a HomePod reading from the last 20 minutes | The relay has stopped. Comfort control has fallen back to the Navigator's own sensor |

Turn on Home app notifications for both, on your phone only.

## Quick checks

```bash
curl -s http://<bridge>:8587/healthz                                      # {"ok":true}
relay/test-relay.sh --state-only                                          # link, rooms, comfort
curl -s -H "Authorization: Bearer $RELAY_TOKEN" http://<bridge>:8587/api/v1/state | jq .
```

On the always-on Mac, `ops/bridge-status.mjs` covers all of these in one go.

The Homebridge UI → Logs (Pi) or `~/Library/Logs/climate-bridge.log` (Mac) shows the plugin's
`[Bonaire]` lines. The `comfort (…)` lines say why the setpoint is what it is.

## After a restart of the always-on Mac

Nothing to do if the bridge was installed with `ops/install-bridge.sh`:

- **The bridge** starts by itself: at boot as a LaunchDaemon, or at login as a LaunchAgent.
  `ops/bridge-status.mjs` says which. It first waits for the Mac to join the home network, so it
  can take a minute after a power cut that also restarted the router.
- **The relay** starts at login. Until the bridge answers, it logs one line in
  `~/Library/Logs/climate-relay.log` and doesn't run the Shortcut, so there are no pop-ups.
- **With FileVault on**, a power cut leaves the Mac at the password screen and nothing runs until
  someone logs in. Meanwhile the heater runs on the Navigator as usual, and HomeKit shows
  "No Response".
- **The ping log** (`ops/ping-module.sh`), if one is running for a soak, doesn't come back by
  itself: start it again in Terminal. The soak report treats the time it was stopped as a hole.

To check, a few minutes after logging in: `ops/bridge-status.mjs`.

## Common situations

| Symptom | Do this |
|---|---|
| Someone saw an error in the app | Look at its problem report: the GitHub issue, or the newest `.md` file in the folder `ops/bridge-status.mjs` names under "Reports". See [Reading a problem report](#reading-a-problem-report). No report? The phone may have said no to sending them, or can't reach the bridge: in the app, Settings › Report a problem shares the same log. |
| `ops/bridge-status.mjs` says reports are "NOT going to GitHub" | It says why. A token that has expired, or doesn't cover the repository, is the usual reason: `ops/README.md`, "Problem reports from the app". They're on the bridge meanwhile. |
| A "Climate Relay: could not connect to server" pop-up every 2 minutes | The bridge isn't running, and the relay is an older install that doesn't check for it. Run `relay/install.sh` again (it then waits quietly), then `ops/bridge-status.mjs`. If the bridge isn't installed as a service yet, run `ops/install-bridge.sh` (`ops/README.md` §2b). |
| `ops/bridge-status.mjs` says "waiting for the network" | The Mac has no address on the module's network yet. Check its Wi-Fi. The bridge starts as soon as it joins. |
| `ping <module IP>` says "Host is down" | The module is off the network. On Tim's unit (Dec 2026) the cause was a weak Wi-Fi signal where the module sits: improve coverage there, then check the router still shows it at its reserved address. |
| The link drops and comes back every few minutes, and the Counters line shows many "failed at the first step" | Turn on the debug log for an hour (`ops/install-bridge.sh --debug on`), then read the handshake lines: `grep -E "discovery response\|asking again\|answered after\|handshake" ~/Library/Logs/climate-bridge.log \| tail -40`. Each reconnect is a chance to fail, so don't reconnect more often than the default 18 minutes (ADR-014). Turn debug off afterwards. |
| The link drops for a few minutes about every 20 minutes, for hours | Tim's module has spells of ending sessions every 20 minutes or so and then ignoring the bridge for 1–3 minutes (`docs/PROTOCOL.md` §4, question 16). The bridge rides them out: HomeKit changes wait for the link, and "No Response" only shows after 5 minutes (ADR-017). On Tim's system each cut-off is the module dropping off Wi-Fi for 30–96 s (a ping log showed it, `docs/PROTOCOL.md` §4). To reduce them, improve the module's Wi-Fi: check its signal and which mesh node it uses in the router's app, move a node closer to the roof space, or keep the module on one node. Reserve its address (192.168.1.142) in the router. |
| The thermostat's temperature jumps when someone switches a zone | Expected when HomePods are linked to zones (ADR-015): it shows the HomePod in the zone that is on, or the average with both on. `ops/bridge-status.mjs` marks the HomePods "in use". |
| `ops/bridge-status.mjs` shows a HomePod with "zone … not found on the module" | The zone name doesn't match the module's. Use the names in the Heater line (or the zone numbers): `ops/install-bridge.sh --zones "kitchen=downstairs,upstairs=upstairs"`. |
| A HomePod shows "no reading yet" although the shortcut runs without errors | The bridge turned the request away, and Shortcuts doesn't count that as an error. The last lines of `ops/bridge-status.mjs` say why (`relay: refused …`), with a hint, for example to set the step's method to POST. |
| A scene that swaps floors leaves both zones on | Update the bridge: since ADR-016 it applies a scene's zone switches together. |
| Two HomePods always show the same temperature | The Shortcut's steps for the second room were copied and still post the first room's reading. Re-insert the value in that room's "Get contents of URL" step (`relay/SHORTCUT.md`, "Adding another HomePod"). |
| Bonaire Link open | 1. Is the Bonaire app open on someone's phone? Close it (one client at a time). 2. Is the module on Wi-Fi? Check the router's client list. 3. Restart the bridge: the plugin's child bridge from the Homebridge UI (Pi), or `launchctl kickstart -k gui/$(id -u)/home.climate.bridge` (Mac; `sudo launchctl kickstart -k system/home.climate.bridge` for a LaunchDaemon). 4. On the Mac, check System Settings → Privacy & Security → Local Network: `node` must be on. 5. Last resort: power-cycle the module at its power point. Don't factory-reset it. |
| Bonaire Link opens for 5–10 minutes at a time, then recovers | Known module behaviour on busy Wi-Fi. Pin the 2.4 GHz network to a fixed, uncrowded channel (forum users fixed it this way). On UniFi or mesh systems, check broadcast/multicast filtering and keep `discoveryMode` on unicast with the module's fixed IP. |
| Accessories "No Response" but the link is closed | Restart the bridge; check mDNS (on Homebridge 2, try the other mDNS advertiser in Homebridge settings). On the Mac, `node` must be on under System Settings → Privacy & Security → Local Network, because HomeKit finds the bridge over Bonjour. |
| Sensor Relay open | On the Mac: is it awake and logged in? Run `launchctl print gui/$(id -u)/home.climate.relay`, then `shortcuts run "Climate Relay"` by hand, and read `~/Library/Logs/climate-relay.log`. |
| Heating fights the Navigator | Someone changed it at the Navigator: comfort control pauses for `overrideHours` (default 2) and adopts their setpoint as the target. A target change in Home ends the pause. |
| Comfort room never reaches target | If `/api/v1/state` shows the setpoint pinned at target + 3 (`capped`), the rooms differ by more than the cap. Use zones, or keep the RF Navigator nearer that room. |
| A command "not applied (mismatch)" | The module acknowledged but reports something else, perhaps because it ignores that change in its current state. Capture it with `myclimate watch` and update docs/PROTOCOL.md. |
| After an Apple update | Run the checklist in docs/HOMEKIT-AUTOMATIONS.md §6. |

## Reading a problem report

It lists what went wrong, then everything the app and the bridge logged around it on one timeline.
Read the bridge's lines just before the problem:

| The app says | The bridge says at the time | So it was |
|---|---|---|
| "The bridge couldn't reach the heater" | "session with the module ended", then "Bonaire link is down" | The module dropping off Wi-Fi |
| "Couldn't reach the bridge" | Nothing unusual | Between the phone and the bridge: a network that leads nowhere, or the home hub when it was on mobile data. The app's "network" and "home hub" lines say which. A phone with no network at all doesn't report this: its log says "network: none", then "screen: offline" |
| "Couldn't reach the bridge" | Nothing at all, and "running since" is just after | The bridge or its Mac had stopped or restarted |
| A change "failed", with a HomeKit error | "refused a change from HomeKit" | The module had been gone for 5 minutes or more |
| A change "failed", with a HomeKit error | The change, then "done" | It worked, and only the answer got lost on the way back to the phone |
| A change "failed", with a HomeKit error | Nothing about it | It never arrived: the phone's network, or the home hub |
| "Took too long to find the heating" | Nothing unusual | Apple Home on that phone. The lines after "opened" show which step took the time |

"This phone lately" gives the usual and the longest times for the past week, to tell a bad moment
from a phone that's always slow.

## Re-pairing

Only if the pairing is lost: in the Homebridge UI, reset the child bridge's pairing, remove the
bridge from the Home app, then add it again with the QR code. Automations that used the old
accessories need fixing, which is why the nightly backup matters.

## Rolling back

Install the previous plugin tarball from `ops/out/` with `hb-service add`, or stop Homebridge and
restore last night's backup (`ops/README.md` §4).
